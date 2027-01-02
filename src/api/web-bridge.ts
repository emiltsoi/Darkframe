import type { DirectoryLoadResult, ExifMetadata, TagIndex } from '../types'

// Web bridge (design doc §4.2): the browser transport that lets the existing
// Darkframe React UI run against the headless Node server (server/) with zero
// Electron. Installed by src/main.tsx ONLY when window.pictureBrowserAPI is
// undefined — never overriding Electron's preload or Vitest test mocks.
//
// Every request is same-origin with credentials: 'same-origin' so the HttpOnly
// df_session cookie rides on fetch(), <img>, and EventSource alike (§6). All
// POSTs carry X-Darkframe-Client: 1 for the server's CSRF guard (§3.3).

const CSRF_HEADER = 'X-Darkframe-Client'

type BaseApi = NonNullable<typeof window.pictureBrowserAPI>

// The bridge implements the shared API minus the desktop-only file pickers,
// plus two web-only methods the Folder Browser and the web-mode UI read.
// pickImageFile is optional here (the bridge omits it; the Electron preload
// provides it), so one type describes both runtimes for App's optional chains.
export type WebBridgeApi = Omit<BaseApi, 'pickImageFile'> & {
  pickImageFile?: (defaultPath?: string) => Promise<string | null>
  listSubdirectories?: (directoryPath: string) => Promise<DirectoryListing>
  getServerConfig?: () => Promise<ServerConfig>
}

export type ServerCapabilities = {
  browseSubdirs: boolean
  tags: boolean
  rename: boolean
  trash: boolean
  reveal: boolean
  dragOut: boolean
  autoUpdate: boolean
  download: boolean
}

export type ServerConfig = {
  version: string
  rootLabel: string
  readOnly: boolean
  capabilities: ServerCapabilities
}

export type AuthStatus = { authRequired: boolean; authenticated: boolean }

export type SubdirectoryEntry = { name: string; path: string; hasSubdirs?: boolean }

export type DirectoryListing = {
  path: string
  parent: string | null
  dirs: SubdirectoryEntry[]
}

// --- Low-level fetch helper ------------------------------------------------

// Hung-connection guard: a NAS that accepts the socket but never answers would
// otherwise wedge the UI forever. The 30s budget covers the whole exchange —
// headers AND body — so apiFetch hands the caller a release() that clears the
// timer once the body has been fully consumed; a timeout during the body read
// aborts it and surfaces as a clear error. The AbortController signal is
// best-effort — a mocked fetch that ignores it simply never aborts, so
// existing tests and happy-dom stay green.
const REQUEST_TIMEOUT_MS = 30_000
const TIMEOUT_MESSAGE = 'Request timed out after 30 seconds.'

async function apiFetch(
  url: string,
  init: RequestInit = {},
): Promise<{ response: Response; release: () => void }> {
  const headers = new Headers(init.headers)
  if (init.method && init.method.toUpperCase() === 'POST') {
    headers.set(CSRF_HEADER, '1')
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  // A caller-supplied signal still wins: chain its abort into ours.
  const callerSignal = init.signal
  const onCallerAbort = () => controller.abort()
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort()
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  const release = (): void => {
    clearTimeout(timeout)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
  try {
    const response = await fetch(url, {
      ...init,
      headers,
      credentials: 'same-origin',
      signal: controller.signal,
    })
    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`.trim()
      try {
        const body = (await response.json()) as { message?: string; error?: string }
        if (body.message) message = body.message
        else if (body.error) message = body.error
      } catch {
        // Non-JSON error body: keep the status line.
      }
      throw new Error(message)
    }
    return { response, release }
  } catch (error) {
    release()
    throw error
  }
}

// A body read rejected by the guard's own abort (the timer fires while the
// caller consumes the stream): surface the 30s budget as a clear message
// instead of a bare AbortError. No bridge caller passes init.signal, so an
// AbortError here can only be the timeout.
function bodyReadError(error: unknown): unknown {
  if (error instanceof Error && error.name === 'AbortError') {
    return new Error(TIMEOUT_MESSAGE)
  }
  return error
}

async function apiGetJson<T>(url: string): Promise<T> {
  const { response, release } = await apiFetch(url)
  try {
    return (await response.json()) as T
  } catch (error) {
    throw bodyReadError(error)
  } finally {
    release()
  }
}

async function apiPostJson<T>(url: string, body: unknown): Promise<T> {
  const { response, release } = await apiFetch(url, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  try {
    return (await response.json()) as T
  } catch (error) {
    throw bodyReadError(error)
  } finally {
    release()
  }
}

// --- Server config cache ----------------------------------------------------

let cachedConfig: ServerConfig | null = null
let configPromise: Promise<ServerConfig> | null = null

async function loadServerConfig(): Promise<ServerConfig> {
  if (cachedConfig) {
    return cachedConfig
  }
  if (!configPromise) {
    configPromise = apiGetJson<ServerConfig>('/api/config')
      .then((config) => {
        cachedConfig = config
        return config
      })
      .catch((error) => {
        // A failed config fetch must not wedge the bridge: clear the promise so
        // the next getServerConfig() retries, and surface the error.
        configPromise = null
        throw error
      })
  }
  return configPromise
}

// --- Auth (used by WebAuthGate; kept out of the window API surface) ---------

export async function fetchAuthStatus(): Promise<AuthStatus> {
  return apiGetJson<AuthStatus>('/api/auth/status')
}

export async function submitLogin(token: string): Promise<boolean> {
  try {
    await apiPostJson<unknown>('/api/auth/login', { token })
    return true
  } catch {
    return false
  }
}

export async function submitLogout(): Promise<void> {
  try {
    await apiPostJson<unknown>('/api/auth/logout', {})
  } catch {
    // Best-effort: the server clears the cookie regardless.
  }
}

// --- SSE directory watcher --------------------------------------------------

// Monotonic load counter: only the most recent loadDirectory() completion may
// re-point the SSE watcher, so a slow Folder A finishing after Folder B
// started never steals the stream back.
let loadSeq = 0
let activeDirectory: string | null = null
let eventSource: EventSource | null = null
// The folder the live EventSource is pointed at: a same-folder ensure must
// reuse the stream, while a permanently CLOSED one must be revived.
let eventSourceDir: string | null = null
const directoryChangedCallbacks = new Set<() => void>()

function ensureEventSource(): void {
  // No subscriber and no active folder: never open a stream nobody listens to.
  if (activeDirectory === null || directoryChangedCallbacks.size === 0) {
    return
  }
  // A live stream already pointed at the active folder is reused as-is; only
  // a folder change, a missing stream, or a permanently CLOSED one reconnects.
  if (eventSource && eventSourceDir === activeDirectory && eventSource.readyState !== EventSource.CLOSED) {
    return
  }
  if (eventSource) {
    eventSource.close()
    eventSource = null
    eventSourceDir = null
  }
  // EventSource reconnects on its own after a dropped connection; a folder
  // change re-points the stream by closing and reopening (§4.2). The server
  // emits a NAMED 'change' event, so onmessage (unnamed only) never fires.
  const source = new EventSource(`/api/events?dir=${encodeURIComponent(activeDirectory)}`)
  source.addEventListener('change', () => {
    for (const callback of directoryChangedCallbacks) {
      callback()
    }
  })
  eventSource = source
  eventSourceDir = activeDirectory
}

function trackActiveDirectory(directory: string): void {
  // Always re-point and re-check: reloading the same folder must revive an
  // EventSource that went permanently CLOSED (a closed stream never
  // reconnects on its own), and this call is the only chance to do it.
  activeDirectory = directory
  ensureEventSource()
}

// --- Fullscreen -------------------------------------------------------------

function canUseFullscreen(): boolean {
  return typeof document !== 'undefined' && typeof document.documentElement.requestFullscreen === 'function'
}

// --- The bridge -------------------------------------------------------------

export function installWebBridge(): WebBridgeApi {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.runtime = 'web'
  }

  const canCopyImage =
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof navigator.clipboard?.write === 'function'

  const api: WebBridgeApi = {
    pickDirectory: async () => null,

    loadDirectory: async (directoryPath: string): Promise<DirectoryLoadResult> => {
      const seq = ++loadSeq
      try {
        const result = await apiGetJson<DirectoryLoadResult>(
          `/api/directory?path=${encodeURIComponent(directoryPath)}`,
        )
        // Only a successful load re-points the SSE watcher: a failed attempt
        // must not kill the stream that is still serving the previously
        // loaded folder.
        // The sequence check keeps out-of-order completions from overriding a
        // newer folder's watcher (slow Folder A vs. Folder B).
        if (result.ok && seq === loadSeq) {
          trackActiveDirectory(directoryPath)
        }
        return result
      } catch (error) {
        return {
          ok: false,
          code: 'http-error',
          message: error instanceof Error ? error.message : 'Failed to load the directory.',
        }
      }
    },

    loadMetadata: async (paths: string[]) =>
      apiPostJson<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>(
        '/api/metadata',
        { paths },
      ),

    loadDimensions: async (paths: string[]) =>
      apiPostJson<Array<{ path: string; width: number | null; height: number | null }>>('/api/dimensions', { paths }),

    warmPreviews: async (items: Array<{ path: string; mtime: number; size: number }>) => {
      await apiPostJson<unknown>('/api/previews/warm', { items })
    },

    toggleFullscreen: async (): Promise<boolean> => {
      if (typeof document === 'undefined') {
        return false
      }
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen()
          return false
        }
        if (canUseFullscreen()) {
          await document.documentElement.requestFullscreen()
          return true
        }
        return false
      } catch {
        return false
      }
    },

    isFullscreen: async (): Promise<boolean> =>
      typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,

    getInitialFilePath: async () => null,

    getVersion: async (): Promise<string> => {
      try {
        const config = await loadServerConfig()
        return config.version
      } catch {
        return 'unknown'
      }
    },

    getPathForFile: () => '',

    readTagIndex: async (directoryPath: string): Promise<TagIndex | null> =>
      apiGetJson<TagIndex | null>(`/api/tags?dir=${encodeURIComponent(directoryPath)}`),

    updateTags: async (
      directoryPath: string,
      payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean },
    ) => {
      try {
        const config = await loadServerConfig()
        if (config.readOnly) {
          return { ok: false as const, message: 'Server is in read-only mode' }
        }
      } catch {
        // Config unreadable: attempt the write and let the server decide.
      }
      try {
        return await apiPostJson<{ ok: true; index: TagIndex } | { ok: false; message: string }>(
          '/api/tags/update',
          { dir: directoryPath, ...payload },
        )
      } catch (error) {
        // Match the Electron IPC contract: a transport failure resolves to
        // { ok: false } instead of rejecting into App.tsx's unhandled chain.
        return {
          ok: false as const,
          message: error instanceof Error ? error.message : 'Failed to update tags.',
        }
      }
    },

    readExif: async (filePath: string): Promise<ExifMetadata | null> =>
      apiGetJson<ExifMetadata | null>(`/api/exif?path=${encodeURIComponent(filePath)}`),

    onFileOpenedFromAssociation: () => () => {},

    onDirectoryChanged: (callback: () => void) => {
      directoryChangedCallbacks.add(callback)
      ensureEventSource()
      return () => {
        directoryChangedCallbacks.delete(callback)
        if (directoryChangedCallbacks.size === 0 && eventSource) {
          eventSource.close()
          eventSource = null
          eventSourceDir = null
        }
      }
    },

    onMenuAction: () => () => {},

    // Web-only optional methods (design doc §4.2).
    listSubdirectories: async (directoryPath: string): Promise<DirectoryListing> =>
      apiGetJson<DirectoryListing>(`/api/dirs?path=${encodeURIComponent(directoryPath)}`),

    getServerConfig: async (): Promise<ServerConfig> => loadServerConfig(),
  }

  if (canCopyImage) {
    api.copyImageToClipboard = async (filePath: string): Promise<boolean> => {
      try {
        const { response, release } = await apiFetch(`/media/original?path=${encodeURIComponent(filePath)}`)
        try {
          let blob = await response.blob()
          // Browsers' ClipboardItem rejects image/jpeg and image/webp; only
          // image/png is universally accepted, so convert anything else.
          if (blob.type !== 'image/png') {
            const bitmap = await createImageBitmap(blob)
            const canvas = document.createElement('canvas')
            canvas.width = bitmap.width
            canvas.height = bitmap.height
            canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
            bitmap.close()
            const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
            if (!converted) {
              return false
            }
            blob = converted
          }
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
          return true
        } finally {
          release()
        }
      } catch {
        return false
      }
    }
  }

  // Desktop-only optional methods are deliberately omitted (§4.2): trashFile,
  // renameFile, revealInExplorer, copyFilePath, startFileDrag, setTitleBarTheme,
  // checkForUpdates, installUpdateNow, openExternalUrl, setAutoCheckUpdates,
  // onUpdateStatus, onAutoCheckChanged, setRecentFolders, onOpenRecentFolder,
  // pickImageFile, addTags.

  window.pictureBrowserAPI = api as BaseApi

  // No eager config fetch: on a --token server it would 401 before the unlock
  // screen can react. App.tsx loads the config once auth is ready.

  return api
}
