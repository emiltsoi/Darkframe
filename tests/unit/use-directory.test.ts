import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useDirectory } from '../../src/hooks/useDirectory'
import type { DirectoryLoadResult, ImageItem, TagIndex } from '../../src/types'

function makeImage(path: string, withDimensions = true): ImageItem {
  return {
    path,
    name: path.split(/[\\/]/).pop() ?? path,
    size: 1,
    modifiedTime: 0,
    width: withDimensions ? 1 : null,
    height: withDimensions ? 1 : null,
    resolution: withDimensions ? 1 : null,
    mimeType: 'image/jpeg',
    isAnimated: false,
  }
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

type ApiType = NonNullable<typeof window.pictureBrowserAPI>

// Discriminated load-result helpers: the main process now reports WHY a load
// failed, so mocks must speak the same shape.
const ok = (images: ImageItem[]) => ({ ok: true as const, images })
const fail = (message: string) => ({ ok: false as const, code: 'scan-failed', message })

// Typed as the FULL API surface: when the real API grows a member, the type
// error appears here at the factory rather than at every renderHook call —
// the drift this file had when menu actions and warming shipped.
function makeApi(overrides: Partial<ApiType> = {}): ApiType {
  return {
    pickDirectory: vi.fn(async () => null),
    pickImageFile: vi.fn(async () => null),
    loadDirectory: vi.fn(async () => ok([])),
    loadMetadata: vi.fn(async () => [] as Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>),
    loadDimensions: vi.fn(async (paths: string[]) =>
      paths.map((path) => ({ path, width: 1920, height: 1080 }))
    ),
    warmPreviews: vi.fn(async () => {}),
    toggleFullscreen: vi.fn(async () => false),
    isFullscreen: vi.fn(async () => false),
    getInitialFilePath: vi.fn(async () => null),
    getVersion: vi.fn(async () => '1.0.0-test'),
    getPathForFile: vi.fn(() => '/mock/file'),
    readTagIndex: vi.fn(async () => null),
    onFileOpenedFromAssociation: vi.fn(() => () => {}),
    onDirectoryChanged: vi.fn(() => () => {}),
    onMenuAction: vi.fn(() => () => {}),
    ...overrides,
  }
}

describe('useDirectory', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('cancelLoad supersedes an in-flight load without touching the session', async () => {
    const pending = deferred<DirectoryLoadResult>()
    const watcherReload = deferred<DirectoryLoadResult>()
    let loadCalls = 0
    let directoryChanged: (() => void) | null = null
    const api = makeApi({
      loadDirectory: vi.fn(() => {
        loadCalls += 1
        if (loadCalls === 1) return Promise.resolve(ok([makeImage('/a/1.jpg')]))
        return loadCalls === 2 ? pending.promise : watcherReload.promise
      }),
      onDirectoryChanged: vi.fn((callback: () => void) => {
        directoryChanged = callback
        return () => {}
      }),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    // First load succeeds and establishes the session.
    await act(async () => {
      void result.current.loadDirectory('/a')
    })
    expect(result.current.images).toHaveLength(1)

    // A refresh goes in flight, then is cancelled.
    act(() => {
      void result.current.loadDirectory('/a')
    })
    expect(result.current.isLoading).toBe(true)
    act(() => {
      result.current.cancelLoad()
    })
    expect(result.current.isLoading).toBe(false)
    expect(result.current.images).toHaveLength(1)

    // The watcher must see no in-flight load after the cancel: a file event
    // reloads immediately instead of being coalesced forever.
    act(() => {
      directoryChanged?.()
    })
    expect(result.current.isLoading).toBe(true)

    // The stale result must not land after the cancel.
    await act(async () => {
      pending.resolve(ok([makeImage('/a/2.jpg')]))
    })
    expect(result.current.images).toHaveLength(1)
    expect(result.current.loadedDirectoryPath).toBe('/a')
  })

  it('resets metadataStreaming when a folder switch is cancelled mid-metadata-stream', async () => {
    // Folder A's metadata stream is in flight when the user switches to B and
    // cancels: the cancelled load's fillMetadata finally is superseded and
    // never clears the flag, so cancelLoad itself must reset it or the
    // preview warmer stays disabled for the rest of the session.
    const aImages = [makeImage('/a/1.jpg', false), makeImage('/a/2.jpg', false)]
    const metaGate = deferred<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>()
    const bGate = deferred<DirectoryLoadResult>()
    const api = makeApi({
      loadDirectory: vi.fn()
        .mockImplementationOnce(async () => ok(aImages))
        .mockImplementationOnce(() => bGate.promise),
      loadMetadata: vi.fn(() => metaGate.promise),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    expect(result.current.metadataStreaming).toBe(true)

    // Switch to /b while A's stream is still in flight, then cancel.
    act(() => {
      void result.current.loadDirectory('/b')
    })
    act(() => {
      result.current.cancelLoad()
    })
    expect(result.current.metadataStreaming).toBe(false)

    // The superseded stream must not flip the flag back on.
    await act(async () => {
      metaGate.resolve([])
      bGate.resolve(ok([makeImage('/b/1.jpg')]))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.metadataStreaming).toBe(false)
  })

  it('resets metadataStreaming when a folder switch fails mid-metadata-stream', async () => {
    // Same edge case through the failure branch: a broken Folder B fails while
    // A's stream is in flight; the !load.ok path must clear the streaming flag
    // instead of leaving it stranded until another folder succeeds.
    const aImages = [makeImage('/a/1.jpg', false)]
    const metaGate = deferred<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>()
    const api = makeApi({
      loadDirectory: vi.fn()
        .mockImplementationOnce(async () => ok(aImages))
        .mockImplementationOnce(async () => fail('Permission denied.')),
      loadMetadata: vi.fn(() => metaGate.promise),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    expect(result.current.metadataStreaming).toBe(true)

    await act(async () => {
      await result.current.loadDirectory('/b')
    })
    expect(result.current.metadataStreaming).toBe(false)
    expect(result.current.error).toBe('Permission denied.')

    // The stale stream settles afterwards and must not resurrect the flag.
    await act(async () => {
      metaGate.resolve([])
      await Promise.resolve()
    })
    expect(result.current.metadataStreaming).toBe(false)
  })
  it('restores the last opened folder on startup when no file was passed', async () => {
    const images = [makeImage('/last/1.jpg')]
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    localStorage.setItem('pictureBrowser.lastFolder', '/last')

    renderHook(() => useDirectory({ api }))

    await vi.waitFor(() => {
      expect(api.loadDirectory).toHaveBeenCalledWith('/last')
    })
  })

  it('does not restore the last folder when launched with a file', async () => {
    const images = [makeImage('/initial/1.jpg')]
    const api = makeApi({
      loadDirectory: vi.fn(async () => ok(images)),
      getInitialFilePath: vi.fn(async () => '/initial/1.jpg'),
    })
    localStorage.setItem('pictureBrowser.lastFolder', '/last')

    renderHook(() => useDirectory({ api }))

    await vi.waitFor(() => {
      expect(api.loadDirectory).toHaveBeenCalledWith('/initial')
    })
    expect(api.loadDirectory).not.toHaveBeenCalledWith('/last')
  })

  it('loads the folder even when the tag index read fails', async () => {
    const images = [makeImage('/a/1.jpg')]
    const api = makeApi({
      loadDirectory: vi.fn(async () => ok(images)),
      readTagIndex: vi.fn(async () => {
        throw new Error('corrupt _tags.json')
      }),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    // The folder load succeeds — the tag index is auxiliary data.
    expect(result.current.images).toHaveLength(1)
    expect(result.current.error).toBe('')
    expect(result.current.tagIndex).toBeNull()
  })

  it('keeps an in-session setTagIndex edit when the pending readTagIndex resolves later', async () => {
    // The user edits tags while the folder's _tags.json read is still in
    // flight: the late apply must detect the version bump and leave the
    // edit on screen instead of clobbering it with the stale read result.
    const images = [makeImage('/a/1.jpg')]
    const tagGate = deferred<TagIndex | null>()
    const api = makeApi({
      loadDirectory: vi.fn(async () => ok(images)),
      readTagIndex: vi.fn(() => tagGate.promise),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    const edited: TagIndex = { version: 1, totalImages: 1, curatedTags: ['mine'], images: {} }
    act(() => {
      result.current.setTagIndex(edited)
    })
    expect(result.current.tagIndex).toBe(edited)

    // The earlier read lands after the edit: the version guard must drop it.
    const stale: TagIndex = { version: 1, totalImages: 1, curatedTags: ['stale-read'], images: {} }
    await act(async () => {
      tagGate.resolve(stale)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.tagIndex).toBe(edited)
  })

  it('loads the folder cleanly when readTagIndex rejects before the scan resolves', async () => {
    // A fast rejection — landing before loadDirectory resolves — must be
    // absorbed by the synchronous wrap around the read: the folder still
    // loads, tagIndex stays null, and nothing surfaces as an unhandled
    // rejection (vitest fails the run on one).
    const images = [makeImage('/a/1.jpg')]
    const loadGate = deferred<DirectoryLoadResult>()
    const api = makeApi({
      loadDirectory: vi.fn(() => loadGate.promise),
      readTagIndex: vi.fn(() => Promise.reject(new Error('corrupt _tags.json'))),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    let loadPromise: Promise<boolean> = Promise.resolve(true)
    act(() => {
      loadPromise = result.current.loadDirectory('/a')
    })
    // Let the rejection land while the scan is still in flight.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      loadGate.resolve(ok(images))
      await loadPromise
    })

    expect(result.current.images).toHaveLength(1)
    expect(result.current.error).toBe('')
    expect(result.current.tagIndex).toBeNull()
  })

  it('persists the folder path on successful loads', async () => {
    const images = [makeImage('/a/1.jpg')]
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    expect(localStorage.getItem('pictureBrowser.lastFolder')).toBe('/a')
  })

  it('loads images for the requested path', async () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')]
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    expect(result.current.images).toEqual(images)
    expect(result.current.directoryPath).toBe('/a')
    expect(result.current.isLoading).toBe(false)
    expect(result.current.error).toBe('')
  })

  it('drops a stale result when a newer load supersedes it', async () => {
    const oldImages = [makeImage('/old/1.jpg')]
    const newImages = [makeImage('/new/1.jpg'), makeImage('/new/2.jpg')]
    const oldRequest = deferred<DirectoryLoadResult>()
    const newRequest = deferred<DirectoryLoadResult>()
    const api = makeApi({
      loadDirectory: vi
        .fn()
        .mockImplementationOnce(() => oldRequest.promise)
        .mockImplementationOnce(() => newRequest.promise),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    let staleCall: Promise<boolean>
    let freshCall: Promise<boolean>
    act(() => {
      staleCall = result.current.loadDirectory('/old')
      freshCall = result.current.loadDirectory('/new')
    })

    // Resolve the newer request first, then the stale one — the stale result
    // must not overwrite the newer state.
    await act(async () => {
      newRequest.resolve(ok(newImages))
      await freshCall
    })
    await act(async () => {
      oldRequest.resolve(ok(oldImages))
      await staleCall
    })

    expect(result.current.images).toEqual(newImages)
    expect(result.current.directoryPath).toBe('/new')
  })

  it('sets an error when the directory does not exist', async () => {
    const api = makeApi({ loadDirectory: vi.fn(async () => fail('The selected path is not a directory.')) })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/missing')
    })

    expect(result.current.error).toBe('The selected path is not a directory.')
    expect(result.current.images).toEqual([])
  })

  it('surfaces the main process failure message verbatim', async () => {
    // The discriminated result exists so the banner can say WHY: a bare null
    // collapsed "not a directory", "permission denied" and "gone" together.
    const api = makeApi({ loadDirectory: vi.fn(async () => fail('Permission denied.')) })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/locked')
    })

    expect(result.current.error).toBe('Permission denied.')
  })

  it('preserves the current session when a load fails', async () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')]
    let failNext = false
    const api = makeApi({
      loadDirectory: vi.fn(async () => (failNext ? fail('The selected path is not a directory.') : ok(images))),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    expect(result.current.images).toHaveLength(2)

    // A typo or unplugged drive must not destroy what the user is browsing.
    failNext = true
    await act(async () => {
      await result.current.loadDirectory('/missing')
    })

    expect(result.current.error).toBe('The selected path is not a directory.')
    expect(result.current.images).toHaveLength(2)
  })

  it('notifies onLoaded with the path and load info', async () => {
    const images = [makeImage('/a/1.jpg')]
    const onLoaded = vi.fn()
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api, onLoaded }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    // First load of a folder: no preferred file triggered it, and it is not a
    // reload of an already-loaded folder.
    expect(onLoaded).toHaveBeenCalledWith('/a', { hasPreferredFile: false, isSameFolder: false })
  })

  it('reports hasPreferredFile when the load was triggered by opening a file', async () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')]
    const onLoaded = vi.fn()
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api, onLoaded }))

    await act(async () => {
      await result.current.loadDirectory('/a', '/a/2.jpg', true)
    })

    expect(onLoaded).toHaveBeenCalledWith('/a', { hasPreferredFile: true, isSameFolder: false })
  })

  it('reports isSameFolder on a reload of the already-loaded folder', async () => {
    const images = [makeImage('/a/1.jpg')]
    const onLoaded = vi.fn()
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api, onLoaded }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    await act(async () => {
      await result.current.loadDirectory('/a')
    })

    expect(onLoaded).toHaveBeenNthCalledWith(1, '/a', { hasPreferredFile: false, isSameFolder: false })
    expect(onLoaded).toHaveBeenNthCalledWith(2, '/a', { hasPreferredFile: false, isSameFolder: true })
  })

  it('keeps the selection on the preferred file when given', async () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')]
    const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a', '/a/3.jpg')
    })

    expect(result.current.selectedIndex).toBe(2)
  })

  it('requires a path when none is set', async () => {
    const api = makeApi()
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory()
    })

    expect(api.loadDirectory).not.toHaveBeenCalled()
    expect(result.current.error).toBe('Enter or choose a folder path.')
  })

  it('merges streamed metadata (stats and cached dims) into the skeleton scan', async () => {
    const images = [makeImage('/a/1.jpg', false), makeImage('/a/2.jpg', false)]
    const api = makeApi({
      loadDirectory: vi.fn(async () => ok(images)),
      loadMetadata: vi.fn(async (paths: string[]) =>
        paths.map((path) => ({
          path,
          size: 4096,
          modifiedTime: 1700000000000,
          width: 6000,
          height: 4000,
          mimeType: 'image/jpeg',
          isAnimated: false,
        }))
      ),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(api.loadMetadata).toHaveBeenCalledWith(['/a/1.jpg', '/a/2.jpg'])
    expect(result.current.images[0]).toMatchObject({
      size: 4096,
      modifiedTime: 1700000000000,
      width: 6000,
      height: 4000,
      resolution: 6000 * 4000,
      mimeType: 'image/jpeg',
      isAnimated: false,
    })
    // Cache hits mean no header reads at all.
    expect(api.loadDimensions).not.toHaveBeenCalled()
  })

  it('falls back to header reads only for files the metadata cache missed', async () => {
    const images = [makeImage('/a/1.jpg', false), makeImage('/a/2.jpg', false)]
    const api = makeApi({
      loadDirectory: vi.fn(async () => ok(images)),
      loadMetadata: vi.fn(async (paths: string[]) =>
        paths.map((path) => ({
          path,
          size: 4096,
          modifiedTime: 1700000000000,
          width: path.endsWith('1.jpg') ? 6000 : null,
          height: path.endsWith('1.jpg') ? 4000 : null,
          mimeType: 'image/jpeg',
          isAnimated: false,
        }))
      ),
    })
    const { result } = renderHook(() => useDirectory({ api }))

    await act(async () => {
      await result.current.loadDirectory('/a')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Only the cache miss goes through the slow header-read path.
    expect(api.loadDimensions).toHaveBeenCalledWith(['/a/2.jpg'])
    expect(result.current.images[1]).toMatchObject({ width: 1920, height: 1080, resolution: 1920 * 1080 })
  })

  describe('file watching', () => {
    function captureWatcherCallback(api: ApiType): { fire: () => void } {
      const registered = (api.onDirectoryChanged as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as (() => void) | undefined
      return { fire: () => registered?.() }
    }

    it('reloads the loaded folder when a change event arrives, preserving selection by path', async () => {
      const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')]
      const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
      const { result } = renderHook(() => useDirectory({ api }))

      // Settle the mount-effect chain (initial-path check + lastFolder
      // restore) before driving loads manually — otherwise the restore can
      // read the path this test's own first load persists and fire a
      // spurious one-arg reload, corrupting the call accounting.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      await act(async () => {
        await result.current.loadDirectory('/a')
      })
      act(() => {
        result.current.setSelectedIndex(1)
      })
      const callsBefore = (api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length

      await act(async () => {
        captureWatcherCallback(api).fire()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      const calls = (api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls
      expect(calls.length).toBe(callsBefore + 1)
      // Selection preservation is observable in the state, not the mock:
      // the preferred path is internal to the hook and never crosses IPC.
      // Without it the reload would reset the selection to index 0.
      expect(result.current.selectedIndex).toBe(1)
    })

    it('ignores change events before any folder has loaded', async () => {
      const api = makeApi()
      renderHook(() => useDirectory({ api }))
      await act(async () => {
        await Promise.resolve()
      })
      const callsBefore = (api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length

      await act(async () => {
        captureWatcherCallback(api).fire()
        await Promise.resolve()
      })

      expect((api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore)
    })

    it('coalesces events during an in-flight load into one trailing reload', async () => {
      const images = [makeImage('/a/1.jpg')]
      const gate = deferred<DirectoryLoadResult>()
      const loadMock = vi.fn()
      loadMock.mockImplementationOnce(async () => ok(images))
      loadMock.mockImplementationOnce(() => gate.promise)
      loadMock.mockImplementation(async () => ok(images))
      const api = makeApi({ loadDirectory: loadMock })
      const { result } = renderHook(() => useDirectory({ api }))

      // Settle the mount chain first — see the first watcher test.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      // First load completes, arming the state.
      await act(async () => {
        await result.current.loadDirectory('/a')
      })
      expect(loadMock.mock.calls.length).toBe(1)

      // Start a reload that hangs in flight.
      let inflight: Promise<boolean> = Promise.resolve(true)
      act(() => {
        inflight = result.current.loadDirectory('/a')
      })
      expect(loadMock.mock.calls.length).toBe(2)

      // Two events arrive mid-flight — they must coalesce.
      act(() => {
        captureWatcherCallback(api).fire()
        captureWatcherCallback(api).fire()
      })

      // Let the in-flight load finish.
      await act(async () => {
        gate.resolve(ok(images))
        await inflight
        await Promise.resolve()
        await Promise.resolve()
      })

      // Exactly ONE trailing reload, not two.
      expect(loadMock.mock.calls.length).toBe(3)
    })

    it('reloads for an event arriving just after a load completes — no stale in-flight window', async () => {
      // Regression: in-flight-ness was derived from render-synced state,
      // which lags actual load completion. An event in that window set the
      // coalescing flag for a load that no longer existed, and the change
      // never appeared on screen.
      const images = [makeImage('/a/1.jpg')]
      const api = makeApi({ loadDirectory: vi.fn(async () => ok(images)) })
      const { result } = renderHook(() => useDirectory({ api }))

      // Settle the mount chain first — see the first watcher test.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      await act(async () => {
        await result.current.loadDirectory('/a')
      })
      const callsBefore = (api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length

      // Fire immediately — before any render/effect pass could sync refs.
      await act(async () => {
        captureWatcherCallback(api).fire()
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })

      expect((api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore + 1)

      // And the coalescing flag must not be left set: a second event after
      // that reload settles must trigger its own reload, not be absorbed.
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      const settled = (api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length
      await act(async () => {
        captureWatcherCallback(api).fire()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect((api.loadDirectory as ReturnType<typeof vi.fn>).mock.calls.length).toBe(settled + 1)
    })

    it('coalesces an event arriving during a DIFFERENT folder load into a trailing reload of the newly loaded folder', async () => {
      // The in-flight load is for /b while /a is what is loaded on screen.
      // The event must not reload /b twice nor target the in-flight path:
      // once /b SUCCEEDS the user is on /b, so the trailing reload settles
      // on /b — kicking the user back to /a would strand them on a folder
      // they already left.
      const aImages = [makeImage('/a/1.jpg')]
      const bImages = [makeImage('/b/1.jpg')]
      const gate = deferred<DirectoryLoadResult>()
      const loadMock = vi.fn()
      loadMock.mockImplementationOnce(async () => ok(aImages))
      loadMock.mockImplementationOnce(() => gate.promise)
      loadMock.mockImplementation(async () => ok(bImages))
      const api = makeApi({ loadDirectory: loadMock })
      const { result } = renderHook(() => useDirectory({ api }))

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await act(async () => {
        await result.current.loadDirectory('/a')
      })

      let inflight: Promise<boolean> = Promise.resolve(true)
      act(() => {
        inflight = result.current.loadDirectory('/b')
      })
      act(() => {
        captureWatcherCallback(api).fire()
      })
      await act(async () => {
        gate.resolve(ok(bImages))
        await inflight
        await Promise.resolve()
        await Promise.resolve()
      })

      const calls = (loadMock as ReturnType<typeof vi.fn>).mock.calls
      expect(calls.length).toBe(3)
      // /b succeeded: the user is on /b, and the trailing reload follows them.
      expect(result.current.loadedDirectoryPath).toBe('/b')
      expect(calls[2][0]).toBe('/b')
    })

    it('keeps the trailing reload on the previous folder when the different-folder load fails', async () => {
      // The companion case: /b fails, so the loaded folder is still /a and
      // the coalesced event's trailing reload must stay on /a — the failed
      // load never became the user's folder.
      const aImages = [makeImage('/a/1.jpg')]
      const gate = deferred<DirectoryLoadResult>()
      const loadMock = vi.fn()
      loadMock.mockImplementationOnce(async () => ok(aImages))
      loadMock.mockImplementationOnce(() => gate.promise)
      loadMock.mockImplementation(async () => ok(aImages))
      const api = makeApi({ loadDirectory: loadMock })
      const { result } = renderHook(() => useDirectory({ api }))

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await act(async () => {
        await result.current.loadDirectory('/a')
      })

      let inflight: Promise<boolean> = Promise.resolve(true)
      act(() => {
        inflight = result.current.loadDirectory('/b')
      })
      act(() => {
        captureWatcherCallback(api).fire()
      })
      await act(async () => {
        gate.resolve(fail('Permission denied.'))
        await inflight
        await Promise.resolve()
        await Promise.resolve()
      })

      const calls = (loadMock as ReturnType<typeof vi.fn>).mock.calls
      expect(calls.length).toBe(3)
      expect(result.current.loadedDirectoryPath).toBe('/a')
      expect(calls[2][0]).toBe('/a')
    })

    it('cancelLoad clears a pending watcher reload', async () => {
      // A coalesced event belongs to the load it arrived during: cancelling
      // that load must drop the event, not fire a phantom trailing reload
      // when the superseded load settles.
      const images = [makeImage('/a/1.jpg')]
      const gate = deferred<DirectoryLoadResult>()
      const loadMock = vi.fn()
      loadMock.mockImplementationOnce(async () => ok(images))
      loadMock.mockImplementationOnce(() => gate.promise)
      loadMock.mockImplementation(async () => ok(images))
      const api = makeApi({ loadDirectory: loadMock })
      const { result } = renderHook(() => useDirectory({ api }))

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await act(async () => {
        await result.current.loadDirectory('/a')
      })
      expect(loadMock.mock.calls.length).toBe(1)

      // A reload goes in flight and a watcher event coalesces against it.
      act(() => {
        void result.current.loadDirectory('/a')
      })
      expect(loadMock.mock.calls.length).toBe(2)
      act(() => {
        captureWatcherCallback(api).fire()
      })

      // Cancel supersedes the in-flight load AND drops the coalesced event.
      act(() => {
        result.current.cancelLoad()
      })
      await act(async () => {
        gate.resolve(ok(images))
        await Promise.resolve()
        await Promise.resolve()
      })
      // The superseded load must not trigger a trailing reload.
      expect(loadMock.mock.calls.length).toBe(2)

      // A fresh event reloads immediately — the stale pending flag is gone.
      await act(async () => {
        captureWatcherCallback(api).fire()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(loadMock.mock.calls.length).toBe(3)
    })

    it('runs the trailing reload even when a superseded load is still settling', async () => {
      // The trailing reload must not wait for the in-flight set to empty: an
      // already-superseded load still settling would otherwise drop it, since
      // its own finally never consumes the coalescing flag.
      const images = [makeImage('/a/1.jpg')]
      const gateA = deferred<DirectoryLoadResult>()
      const gateB = deferred<DirectoryLoadResult>()
      const loadMock = vi.fn()
      loadMock.mockImplementationOnce(async () => ok(images)) // initial load
      loadMock.mockImplementationOnce(() => gateA.promise) // superseded reload
      loadMock.mockImplementationOnce(() => gateB.promise) // overlapping reload
      loadMock.mockImplementation(async () => ok(images)) // trailing reload
      const api = makeApi({ loadDirectory: loadMock })
      const { result } = renderHook(() => useDirectory({ api }))

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await act(async () => {
        await result.current.loadDirectory('/a')
      })
      expect(loadMock.mock.calls.length).toBe(1)

      // First reload goes in flight; an event coalesces against it.
      act(() => {
        void result.current.loadDirectory('/a')
      })
      act(() => {
        captureWatcherCallback(api).fire()
      })
      // A second reload supersedes the first (dropping its coalesced event)
      // and collects a fresh one of its own.
      act(() => {
        void result.current.loadDirectory('/a')
      })
      act(() => {
        captureWatcherCallback(api).fire()
      })

      // The overlapping load settles while the superseded one is still in
      // flight: the trailing reload must fire anyway.
      await act(async () => {
        gateB.resolve(ok(images))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(loadMock.mock.calls.length).toBe(4)
      expect(loadMock.mock.calls[3][0]).toBe('/a')

      // The superseded load settles afterwards without side effects.
      await act(async () => {
        gateA.resolve(ok(images))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(loadMock.mock.calls.length).toBe(4)
    })
  })
})
