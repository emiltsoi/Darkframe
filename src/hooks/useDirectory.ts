import { startTransition, useCallback, useEffect, useRef, useState } from 'react'
import type { ImageItem, TagIndex } from '../types'
import { getSelectedImageIndex } from '../utils/image'
import { getParentDirectory } from '../utils/path'

// The hook accepts either runtime's bridge: the Electron preload (pickImageFile
// present) or the web bridge (pickImageFile omitted, web-only methods added).
// pickImageFile is optional here so both fit and the web-mode guards below are
// type-honest.
type Api = Omit<NonNullable<typeof window.pictureBrowserAPI>, 'pickImageFile'> & {
  pickImageFile?: (defaultPath?: string) => Promise<string | null>
}

type IsCurrent = { current: number }

function computeResolution(width: number | null, height: number | null): number | null {
  return width && height ? width * height : null
}

// Applies streamed-in per-file results to the image list, leaving files the
// batch didn't cover untouched. Shared by the metadata and dimension fills.
function mergeByPath<T>(
  current: ImageItem[],
  byPath: Map<string, T>,
  apply: (item: ImageItem, result: T) => ImageItem,
): ImageItem[] {
  return current.map((item) => {
    const result = byPath.get(item.path)
    return result ? apply(item, result) : item
  })
}

// Phase B: stat data plus cache-validated dimensions stream in after the fast
// skeleton scan. Chunk sizes are large because the main process already
// concurrency-limits internally; few IPC roundtrips is the point.
async function fillMetadata(
  api: Api,
  images: ImageItem[],
  requestId: number,
  loadRequestIdRef: IsCurrent,
  setImages: React.Dispatch<React.SetStateAction<ImageItem[]>>,
) {
  const paths = images.map((image) => image.path)
  const missingDims: string[] = []

  for (let i = 0; i < paths.length; i += METADATA_BATCH) {
    // A newer directory load superseded this fill — stop quietly.
    if (requestId !== loadRequestIdRef.current) {
      return
    }

    const chunk = paths.slice(i, i + METADATA_BATCH)
    let results
    try {
      results = await api.loadMetadata(chunk)
    } catch (error) {
      // A dropped batch means stale metadata for those files, not a broken
      // folder — keep streaming, but leave a trace for debugging.
      console.warn('Metadata batch failed; some file info may be incomplete:', error)
      continue
    }

    if (requestId !== loadRequestIdRef.current) {
      return
    }

    const metaByPath = new Map(results.map((m) => [m.path, m]))
    for (const meta of results) {
      if (meta.width === null) {
        missingDims.push(meta.path)
      }
    }
    // Metadata fills are non-urgent: marking them as transitions keeps
    // navigation and input rendering ahead of the re-sort/re-render churn
    // each streaming batch would otherwise cause.
    startTransition(() => {
      setImages((current) =>
        mergeByPath(current, metaByPath, (item, meta) => ({
          ...item,
          size: meta.size,
          modifiedTime: meta.modifiedTime,
          width: meta.width,
          height: meta.height,
          resolution: computeResolution(meta.width, meta.height),
          mimeType: meta.mimeType,
          isAnimated: meta.isAnimated,
          metadataPending: false,
        })),
      )
    })
  }

  // Phase C: header reads for the (few) files the persistent cache missed.
  // On repeat visits this set is empty and costs nothing.
  await fillDimensions(api, missingDims, requestId, loadRequestIdRef, setImages)
}

async function fillDimensions(
  api: Api,
  pending: string[],
  requestId: number,
  loadRequestIdRef: IsCurrent,
  setImages: React.Dispatch<React.SetStateAction<ImageItem[]>>,
) {
  for (let i = 0; i < pending.length; i += DIMENSIONS_BATCH) {
    // A newer directory load superseded this fill — stop quietly.
    if (requestId !== loadRequestIdRef.current) {
      return
    }

    const chunk = pending.slice(i, i + DIMENSIONS_BATCH)
    let results
    try {
      results = await api.loadDimensions(chunk)
    } catch (error) {
      console.warn('Dimension batch failed; some resolutions may be missing:', error)
      continue
    }

    if (requestId !== loadRequestIdRef.current) {
      return
    }

    const dimsByPath = new Map(results.map((d) => [d.path, d]))
    startTransition(() => {
      setImages((current) =>
        mergeByPath(current, dimsByPath, (item, dims) => ({
          ...item,
          width: dims.width,
          height: dims.height,
          resolution: computeResolution(dims.width, dims.height),
        })),
      )
    })
  }
}

interface UseDirectoryOptions {
  api: Api | undefined
  // Auth gate (design doc §4.3): while false the hook stays inert — no initial
  // load, no "bridge unavailable" error — so a token-protected server never
  // flashes a 401 banner before the unlock screen is answered. Defaults true.
  ready?: boolean
  // Fired with the message whenever a load fails, so the caller can toast it
  // alongside the persistent error banner (web-mode ?dir fallback narration).
  onError?: (message: string) => void
  // Extra cleanup the caller wants when a directory (re)loads, e.g. clearing
  // tag selections. `info.hasPreferredFile` marks a load triggered by opening a
  // specific file (initial association, File → Open Image, dropped image);
  // `info.isSameFolder` marks a reload of the folder already on screen.
  onLoaded?: (loadedPath: string, info: { hasPreferredFile: boolean; isSameFolder: boolean }) => void
}

// Web mode is signalled by the bridge's dataset stamp (src/api/web-bridge.ts);
// read per decision rather than cached so tests can flip it between cases.
function isWebRuntime(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.runtime === 'web'
}

// Startup folder precedence in web mode (design doc §6): URL ?dir= →
// localStorage lastFolder (only when it is a valid virtual path starting with
// '/') → '/'. A stale Windows C:\... path is ignored, never loaded.
function readWebStartupFolder(): string | null {
  try {
    const dirParam = new URLSearchParams(window.location.search).get('dir')
    if (dirParam && dirParam.startsWith('/')) {
      return dirParam
    }
  } catch {
    // location.search unavailable: fall through to localStorage.
  }
  try {
    const lastFolder = localStorage.getItem('pictureBrowser.lastFolder')
    if (lastFolder && lastFolder.startsWith('/')) {
      return lastFolder
    }
  } catch {
    // Best-effort preference.
  }
  return null
}

// Deep-link sync: keep the browser URL pointing at the loaded folder so a
// refresh or a shared Tailscale link restores the exact folder (§4.4).
function syncWebUrl(folder: string): void {
  try {
    window.history.replaceState(null, '', `?dir=${encodeURIComponent(folder)}`)
  } catch {
    // history API unavailable: deep-linking is best-effort.
  }
}

// Metadata (stats + cached dims) streams in large chunks after the skeleton
// scan renders; header-read dimension fills stay smaller so individual slow
// files can't hold up a big batch.
const METADATA_BATCH = 500
const DIMENSIONS_BATCH = 200

export function useDirectory({ api, ready = true, onError, onLoaded }: UseDirectoryOptions) {
  const onLoadedRef = useRef(onLoaded)
  const onErrorRef = useRef(onError)

  const [directoryPath, setDirectoryPath] = useState('')
  const [images, setImages] = useState<ImageItem[]>([])
  // The path of the folder actually loaded — distinct from directoryPath,
  // which is input-box state the user can edit without loading anything.
  const [loadedDirectoryPath, setLoadedDirectoryPath] = useState('')
  // True while a load of a DIFFERENT folder is in flight — the content on
  // screen belongs elsewhere. False during same-folder reloads so refreshes
  // (manual or file-watcher) don't flash skeletons or reset scroll.
  const [contentStale, setContentStale] = useState(false)
  // True while the post-scan metadata stream (Phase B stats + Phase C dimension
  // fills) is in flight. The preview warmer gates on this rather than on a
  // pending-metadata count, so one file that fails stat can't disable warming
  // for the whole folder forever.
  const [metadataStreaming, setMetadataStreaming] = useState(false)
  const loadedDirectoryPathRef = useRef(loadedDirectoryPath)
  // The folder loaded by the PREVIOUS successful load, so onLoaded can report
  // whether this load is a same-folder reload (isSameFolder) or a new folder.
  const lastLoadedPathRef = useRef<string | null>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [tagIndex, setTagIndexState] = useState<TagIndex | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const loadRequestIdRef = useRef(0)
  // Read the latest path inside loadDirectory without making it a dependency —
  // a changing dep would re-subscribe the mount effect below on every load.
  const directoryPathRef = useRef(directoryPath)
  // Latest-value refs for the file-watcher callback, which must not
  // re-subscribe on every selection change.
  const imagesRef = useRef(images)
  const selectedIndexRef = useRef(selectedIndex)
  useEffect(() => {
    onLoadedRef.current = onLoaded
    onErrorRef.current = onError
    loadedDirectoryPathRef.current = loadedDirectoryPath
    directoryPathRef.current = directoryPath
    imagesRef.current = images
    selectedIndexRef.current = selectedIndex
  })
  // In-flight load count, maintained synchronously inside loadDirectory —
  // NOT derived from the isLoading state. A render-synced copy is stale for
  // a window after the load actually finishes; a watcher event landing in
  // that window would set the coalescing flag for a load that no longer
  // exists, and no completing load would ever consume it — the change
  // silently never appeared.
  // Active load request IDs, not a counter: cancelLoad clears the set while
  // the superseded IPC is still in flight, and a counter would be decremented
  // twice (once by cancel, once by the settling finally) and go negative.
  const activeLoadIdsRef = useRef<Set<number>>(new Set())
  // Coalescing: file events that arrive while a load is in flight don't
  // stack up — the in-flight scan is a snapshot that may miss them, so one
  // trailing reload runs after it completes.
  const watcherReloadPendingRef = useRef(false)

  // Every in-session tag write bumps this version. A load's pending _tags.json
  // apply captures the version at attach time and re-checks it when the read
  // lands, so a late-resolving read can never clobber tags/favorites the user
  // edited while the folder was loading.
  const tagWriteVersionRef = useRef(0)
  const setTagIndex = useCallback((next: TagIndex | null) => {
    tagWriteVersionRef.current += 1
    setTagIndexState(next)
  }, [])

  const loadDirectory = useCallback(async (
    nextPath?: string,
    preferredFilePath?: string,
    // True when this load was triggered by opening a specific file (initial
    // association, File → Open Image, dropped image) rather than by a folder
    // action or a same-folder reload. Feeds onLoaded's hasPreferredFile.
    fileTrigger = false,
  ): Promise<boolean> => {
    // Auth gate: inert until the unlock screen is answered (§4.3).
    if (ready === false) {
      return false
    }
    if (!api) {
      setError('Desktop bridge is unavailable.')
      return false
    }

    const pathToLoad = (nextPath ?? directoryPathRef.current).trim()

    if (!pathToLoad) {
      setError('Enter or choose a folder path.')
      return false
    }

    const requestId = ++loadRequestIdRef.current
    // A new load supersedes any older in-flight one: its scan is fresher than
    // events that coalesced against the older load, so a pending trailing
    // reload must not fire for it.
    if (activeLoadIdsRef.current.size > 0) {
      watcherReloadPendingRef.current = false
    }
    activeLoadIdsRef.current.add(requestId)
    setIsLoading(true)
    // Content is stale while a DIFFERENT folder is being loaded — the list
    // on screen belongs to somewhere else. Reloading the same folder (manual
    // refresh, file-watcher event) leaves content truthful, and the UI must
    // not flash skeletons or reset scroll over it.
    setContentStale(pathToLoad !== loadedDirectoryPathRef.current)
    setError('')

    // The tag index is auxiliary data and must never block the folder
    // display: it is fired in parallel with the scan and applied when it
    // lands. The read is wrapped SYNCHRONOUSLY at creation so a fast
    // rejection — landing before loadDirectory resolves — can never surface
    // as an unhandled promise error; the result carries its own ok/error
    // side instead of rejecting.
    const tagVersion = ++tagWriteVersionRef.current
    const tagsResultPromise = Promise.resolve(api.readTagIndex(pathToLoad)).then(
      (data) => ({ ok: true as const, data }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    try {
      const load = await api.loadDirectory(pathToLoad)

      // A newer load superseded this request — drop the stale result.
      if (requestId !== loadRequestIdRef.current) {
        return false
      }

      if (!load.ok) {
        // The folder can't be read — but destroying the user's current
        // session over a typo or an unplugged network drive is worse than
        // useless. Keep what they have; the banner says WHY it happened.
        // A superseded prior load's fillMetadata never cleared the streaming
        // flag, so reset it here or warming stays blocked for the session.
        setMetadataStreaming(false)
        setError(load.message)
        onErrorRef.current?.(load.message)
        return false
      }
      const loadedImages = load.images

      const nextSelectedIndex = preferredFilePath ? getSelectedImageIndex(loadedImages, preferredFilePath) : 0

      // Different folder: the tags on screen belong to the previous folder —
      // clear them now. A same-folder refresh keeps the current index until
      // the fresh read lands below.
      if (pathToLoad !== loadedDirectoryPathRef.current) {
        setTagIndexState(null)
      }

      // Mirror into the latest-value refs SYNCHRONOUSLY, alongside the state
      // writes below: when a watcher event coalesces into this load's
      // finally, the trailing reload reads these refs — without the
      // synchronous update it would reload the PREVIOUS folder's path over
      // the newly loaded images.
      loadedDirectoryPathRef.current = pathToLoad
      imagesRef.current = loadedImages
      selectedIndexRef.current = nextSelectedIndex

      setDirectoryPath(pathToLoad)
      setLoadedDirectoryPath(pathToLoad)
      setImages(loadedImages)
      // Remember where the user was — the next launch restores it.
      try {
        localStorage.setItem('pictureBrowser.lastFolder', pathToLoad)
      } catch {
        // Best-effort preference.
      }
      const isSameFolder = pathToLoad === lastLoadedPathRef.current
      onLoadedRef.current?.(pathToLoad, { hasPreferredFile: fileTrigger, isSameFolder })
      lastLoadedPathRef.current = pathToLoad
      setSelectedIndex(nextSelectedIndex)
      // Web deep-link sync (§4.4): the URL always points at the loaded folder.
      if (isWebRuntime()) {
        syncWebUrl(pathToLoad)
      }

      // Apply the tag index when it lands — a slow _tags.json read never
      // delays the folder above. The version captured when the read started
      // lets in-session tag/favorite edits at any point after the snapshot
      // was requested invalidate this late apply instead of being clobbered.
      void tagsResultPromise.then((result) => {
        if (result.ok) {
          if (requestId === loadRequestIdRef.current && tagVersion === tagWriteVersionRef.current) {
            setTagIndex(result.data)
          }
          return
        }
        console.warn('Tag index unreadable; continuing without tags:', result.error)
        if (requestId === loadRequestIdRef.current && tagVersion === tagWriteVersionRef.current) {
          setTagIndex(null)
        }
      })

      setMetadataStreaming(true)
      void fillMetadata(api, loadedImages, requestId, loadRequestIdRef, setImages).finally(() => {
        // Only the current request clears the flag; a superseded load leaves it
        // for the load that actually owns the stream.
        if (requestId === loadRequestIdRef.current) {
          setMetadataStreaming(false)
        }
      })
      return true
    } catch (loadError) {
      if (requestId !== loadRequestIdRef.current) {
        return false
      }
      // Same principle as the null-result path above: report, don't destroy.
      setMetadataStreaming(false)
      const message = loadError instanceof Error ? loadError.message : 'Failed to load the directory.'
      setError(message)
      onErrorRef.current?.(message)
      return false
    } finally {
      activeLoadIdsRef.current.delete(requestId)
      if (requestId === loadRequestIdRef.current) {
        setIsLoading(false)
        // Success or failure, the in-flight switch is over: what remains on
        // screen is the user's session, truthful for the folder it belongs to.
        setContentStale(false)
        // File events arrived mid-load: the scan that just finished was a
        // snapshot that may predate them, so one trailing reload settles it.
        // Consume the flag directly — do NOT wait for the in-flight set to
        // empty: an already-superseded load still settling would otherwise
        // block the trailing reload forever (its own finally never consumes
        // it).
        if (watcherReloadPendingRef.current) {
          watcherReloadPendingRef.current = false
          const path = loadedDirectoryPathRef.current
          if (path) {
            const selected = imagesRef.current[selectedIndexRef.current]
            void loadDirectory(path, selected?.path)
          }
        }
      }
    }
  }, [api, ready, setTagIndex])

  const browseDirectory = useCallback(async () => {
    if (ready === false) {
      return
    }
    if (!api?.pickDirectory) {
      // Web mode routes Browse through the Folder Browser modal instead.
      return
    }

    const pickedPath = await api.pickDirectory(directoryPathRef.current)
    if (pickedPath) {
      setDirectoryPath(pickedPath)
      await loadDirectory(pickedPath)
    }
  }, [api, ready, loadDirectory])

  // Supersede the in-flight load: every completion path checks the request
  // id, so bumping it here detaches the stale result without touching the
  // session currently on screen.
  const cancelLoad = useCallback(() => {
    loadRequestIdRef.current++
    activeLoadIdsRef.current.clear()
    setIsLoading(false)
    setContentStale(false)
    // A coalesced watcher event belonged to the cancelled load; dropping it
    // here keeps the superseded load's settling finally from firing a
    // phantom trailing reload.
    watcherReloadPendingRef.current = false
    // The cancelled load's fillMetadata finally is superseded and never clears
    // the flag; reset it so warming isn't blocked for the rest of the session.
    setMetadataStreaming(false)
  }, [])

  const openImageFile = useCallback(async () => {
    if (ready === false) {
      return
    }
    if (!api?.pickImageFile) {
      // Web mode has no native file picker.
      return
    }

    const pickedFile = await api.pickImageFile(directoryPathRef.current)
    if (!pickedFile) {
      return
    }

    const parentDirectory = getParentDirectory(pickedFile)
    setDirectoryPath(parentDirectory)
    await loadDirectory(parentDirectory, pickedFile, true)
  }, [api, ready, loadDirectory])

  // Initial file (launched via file association) + files opened while running.
  useEffect(() => {
    // Auth gate (§4.3): inert until the unlock screen is answered — no error
    // banner, no load — so a token-protected server never flashes a 401.
    if (ready === false) {
      return
    }
    if (!api) {
      setError('The desktop bridge failed to initialize. Try restarting the app.')
      return
    }

    void api.getInitialFilePath().then((initialPath) => {
      if (initialPath) {
        const parentDirectory = getParentDirectory(initialPath)
        void loadDirectory(parentDirectory, initialPath, true)
        return
      }
      if (isWebRuntime()) {
        // Web precedence (§6): ?dir= → localStorage lastFolder (only when it
        // starts with '/') → '/'. A failed startup load toasts and falls back
        // to the server root instead of stranding on the empty state.
        const startup = readWebStartupFolder()
        if (startup === null) {
          void loadDirectory('/')
          return
        }
        void loadDirectory(startup).then((ok) => {
          if (!ok && startup !== '/') {
            void loadDirectory('/')
          }
        })
        return
      }
      // No file opened via association: pick up where the user left off.
      try {
        const lastFolder = localStorage.getItem('pictureBrowser.lastFolder')
        if (lastFolder) {
          void loadDirectory(lastFolder)
        }
      } catch {
        // Best-effort preference.
      }
    })

    return api.onFileOpenedFromAssociation((filePath) => {
      const parentDirectory = getParentDirectory(filePath)
      void loadDirectory(parentDirectory, filePath, true)
    })
  }, [api, ready, loadDirectory])

  // File watching: the main process pushes one debounced event when the
  // loaded folder changes on disk. The reload preserves the session —
  // same-folder reloads don't flash or re-scroll, and the selection follows
  // its path. Events during an in-flight load coalesce into one trailing
  // reload instead of stacking.
  useEffect(() => {
    if (!api?.onDirectoryChanged) {
      return
    }
    return api.onDirectoryChanged(() => {
      if (activeLoadIdsRef.current.size > 0) {
        watcherReloadPendingRef.current = true
        return
      }
      const path = loadedDirectoryPathRef.current
      if (!path) {
        return
      }
      const selected = imagesRef.current[selectedIndexRef.current]
      void loadDirectory(path, selected?.path)
    })
  }, [api, loadDirectory])

  return {
    directoryPath,
    loadedDirectoryPath,
    contentStale,
    setDirectoryPath,
    images,
    selectedIndex,
    setSelectedIndex,
    tagIndex,
    // Direct in-memory tag updates from the tags:update IPC result: applying
    // the returned index here keeps caches, scroll, and selection untouched
    // (no loadDirectory rescan). Wrapped so every write bumps the tag version
    // and a late _tags.json read can never clobber it.
    setTagIndex,
    isLoading,
    metadataStreaming,
    error,
    setError,
    loadDirectory,
    browseDirectory,
    openImageFile,
    cancelLoad,
  }
}
