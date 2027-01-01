// Multi-platform in-app update state machine (design doc Part 3).
//
// Pure helpers (compareSemver, getUpdateCapability) plus a
// dependency-injected updater factory so the whole state machine is
// unit-testable without real network or electron-updater calls. The
// electron-updater module itself is imported lazily — and only inside
// 'auto' capability mode — so dev runs, notify-only platforms, and the
// startup benchmark never pay its import cost.
//
// Main-process wiring (electron/main.ts, owned by the integration lead):
//   const updater = createAppUpdater({
//     capability: getUpdateCapability({
//       isPackaged: app.isPackaged,
//       platform: process.platform,
//       envVars: process.env,
//     }),
//     currentVersion: app.getVersion(),
//     emitStatus: (status) => mainWindow?.webContents.send('update:status', status),
//   })
//   updater.start()                       // once, after ready-to-show
//   ipcMain.handle('update:check', () => updater.checkForUpdates())
//   ipcMain.handle('update:install', () => updater.installNow())
//   ipcMain.handle('update:set-auto-check', (_e, enabled) =>
//     updater.setAutoCheckEnabled(Boolean(enabled)))
//   installApplicationMenu(getWindow, recentFolders, {
//     isAutoCheckEnabled: () => autoCheckPref,
//     onCheckForUpdates: () => void updater.checkForUpdates(),
//     onToggleAutoCheck: (enabled) => { autoCheckPref = enabled; updater.setAutoCheckEnabled(enabled) },
//   })

export type UpdateCapability = 'auto' | 'notify-only' | 'unsupported'

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking'; manual: boolean }
  | { state: 'available'; version: string; releaseUrl?: string; mode: 'auto' | 'notify-only' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'up-to-date'; manual: boolean }
  | { state: 'error'; message: string; manual: boolean }

// The manual-check report for an environment electron-updater cannot drive
// (dev / unpackaged). The renderer toasts this string verbatim instead of
// wrapping it in "Update check failed: …".
export const UNSUPPORTED_UPDATE_MESSAGE = 'Updates are only checked in installed builds'

// Notify-only platforms compare against the GitHub latest release.
export const GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/emiltsoi/Darkframe/releases/latest'

// The startup check waits this long after ready-to-show so cold start and
// the first image never compete with the network.
export const STARTUP_CHECK_DELAY_MS = 8000

/**
 * Compares two version strings of the form "v2.2.0" / "2.2.0" (the leading
 * "v" and any prerelease suffix are ignored). Returns >0 when a > b, <0 when
 * a < b, 0 when equal. Malformed input never throws: an unparseable side is
 * treated as equal so a garbage tag can never wedge the state machine.
 */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (left === null || right === null) {
    return 0
  }
  for (let index = 0; index < 3; index += 1) {
    const diff = left[index] - right[index]
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

function parseSemver(input: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(input.trim())
  if (match === null) {
    return null
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * The capability matrix (design doc 3.1): electron-updater drives win32 NSIS
 * and Linux AppImage; unsigned macOS and Linux .deb/unpacked get the
 * lightweight GitHub notify-only flow; dev and unpackaged runs are a no-op.
 */
export function getUpdateCapability(env: {
  isPackaged: boolean
  platform: NodeJS.Platform
  envVars: NodeJS.ProcessEnv
}): UpdateCapability {
  if (!env.isPackaged) {
    return 'unsupported'
  }
  if (env.platform === 'win32') {
    return 'auto'
  }
  if (env.platform === 'linux') {
    return env.envVars.APPIMAGE ? 'auto' : 'notify-only'
  }
  // darwin (unsigned .dmg/.app) and anything else: notify-only.
  return 'notify-only'
}

/** The slice of electron-updater's AutoUpdater this module touches. */
export interface AutoUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  checkForUpdates(): Promise<void>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: string, listener: (info?: unknown) => void): void
}

export interface TimerLike {
  unref?: () => void
}

export type SetTimeoutLike = (callback: () => void, delayMs: number) => TimerLike

export interface AppUpdaterDeps {
  /** Loads the electron-updater AutoUpdater singleton. Defaults to the lazy
   *  dynamic import; tests inject a mock. Only ever called in 'auto' mode. */
  loadAutoUpdater?: () => Promise<AutoUpdaterLike>
  /** Notify-only release probe. Defaults to global fetch. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  setTimeout?: SetTimeoutLike
  clearTimeout?: (timer: TimerLike) => void
  /** Background-error log sink. Defaults to console.warn. */
  warn?: (message: string, error?: unknown) => void
}

export interface AppUpdaterOptions {
  capability: UpdateCapability
  currentVersion: string
  /** Default true; the menu checkbox and the renderer preference drive it. */
  autoCheckEnabled?: boolean
  /** Every status the updater reaches is pushed here (main broadcasts it). */
  emitStatus: (status: UpdateStatus) => void
  deps?: AppUpdaterDeps
}

export interface AppUpdater {
  /** Schedule the one deferred startup check (call after ready-to-show). */
  start(): void
  /** Manual check (Help menu / IPC): reports every state to the renderer. */
  checkForUpdates(): Promise<void>
  setAutoCheckEnabled(enabled: boolean): void
  /** 'auto' mode only: quitAndInstall(true, true). */
  installNow(): void
  getStatus(): UpdateStatus
  dispose(): void
}

function defaultSetTimeout(callback: () => void, delayMs: number): TimerLike {
  const handle = globalThis.setTimeout(callback, delayMs)
  const unref = (handle as { unref?: () => void }).unref
  if (typeof unref === 'function') {
    unref.call(handle)
  }
  return handle as unknown as TimerLike
}

function defaultClearTimeout(timer: TimerLike): void {
  globalThis.clearTimeout(timer as unknown as ReturnType<typeof globalThis.setTimeout>)
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  return String(error)
}

function readVersion(info: unknown): string | null {
  if (info !== null && typeof info === 'object') {
    const version = (info as { version?: unknown }).version
    if (typeof version === 'string' && version.length > 0) {
      return version
    }
  }
  return null
}

function readPercent(info: unknown): number {
  if (info !== null && typeof info === 'object') {
    const percent = (info as { percent?: unknown }).percent
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      return percent
    }
  }
  return 0
}

export function createAppUpdater(options: AppUpdaterOptions): AppUpdater {
  const { capability, currentVersion, emitStatus, deps = {} } = options
  const setTimeoutFn = deps.setTimeout ?? defaultSetTimeout
  const clearTimeoutFn = deps.clearTimeout ?? defaultClearTimeout
  const warn = deps.warn ?? ((message: string, error?: unknown) => console.warn(message, error))

  let autoCheckEnabled = options.autoCheckEnabled ?? true
  let status: UpdateStatus = { state: 'idle' }
  let startupTimer: TimerLike | null = null
  let startupCheckScheduled = false
  let disposed = false
  // Which check is in flight decides how errors and results are reported.
  let currentCheckManual = false
  // The version the auto flow is downloading, so download-progress and
  // update-downloaded can carry it even when the events omit it.
  let downloadingVersion = ''
  let autoUpdater: AutoUpdaterLike | null = null
  let autoUpdaterLoad: Promise<AutoUpdaterLike> | null = null

  function emit(next: UpdateStatus): void {
    status = next
    emitStatus(next)
  }

  function reportError(error: unknown, manual: boolean): void {
    if (manual) {
      emit({ state: 'error', message: messageOf(error), manual: true })
      return
    }
    // Background checks never interrupt photo browsing: log and move on.
    warn(`[updater] background update check failed: ${messageOf(error)}`, error)
    emit({ state: 'error', message: messageOf(error), manual: false })
  }

  function ensureAutoUpdater(): Promise<AutoUpdaterLike> {
    if (autoUpdater !== null) {
      return Promise.resolve(autoUpdater)
    }
    if (autoUpdaterLoad === null) {
      const load = deps.loadAutoUpdater ?? (() => import('electron-updater').then((mod) => mod.autoUpdater as unknown as AutoUpdaterLike))
      autoUpdaterLoad = load()
        .then((instance) => {
          // Silent auto-update contract: grab the delta in the background and
          // stage it for the next quit.
          instance.autoDownload = true
          instance.autoInstallOnAppQuit = true
          wireAutoUpdater(instance)
          autoUpdater = instance
          return instance
        })
        .catch((error: unknown) => {
          // A transient load failure must not poison later checks: clear the
          // memo so the next check retries the import.
          autoUpdaterLoad = null
          throw error
        })
    }
    return autoUpdaterLoad
  }

  function wireAutoUpdater(instance: AutoUpdaterLike): void {
    instance.on('update-available', (info) => {
      const version = readVersion(info)
      if (version !== null) {
        downloadingVersion = version
        emit({ state: 'available', version, mode: 'auto' })
      }
    })
    instance.on('update-not-available', () => {
      emit({ state: 'up-to-date', manual: currentCheckManual })
    })
    instance.on('download-progress', (info) => {
      emit({ state: 'downloading', version: downloadingVersion, percent: readPercent(info) })
    })
    instance.on('update-downloaded', (info) => {
      const version = readVersion(info) ?? downloadingVersion
      emit({ state: 'downloaded', version })
    })
    instance.on('error', (error) => {
      reportError(error, currentCheckManual)
    })
  }

  async function runAutoCheck(manual: boolean): Promise<void> {
    currentCheckManual = manual
    downloadingVersion = ''
    emit({ state: 'checking', manual })
    try {
      const instance = await ensureAutoUpdater()
      await instance.checkForUpdates()
    } catch (error) {
      reportError(error, manual)
    }
  }

  async function runNotifyOnlyCheck(manual: boolean): Promise<void> {
    currentCheckManual = manual
    emit({ state: 'checking', manual })
    const fetchFn = deps.fetch ?? ((url: string, init?: RequestInit) => globalThis.fetch(url, init))
    try {
      const response = await fetchFn(GITHUB_LATEST_RELEASE_URL, {
        headers: { accept: 'application/vnd.github+json' },
      })
      if (!response.ok) {
        throw new Error(`GitHub API responded with ${response.status}`)
      }
      const payload = (await response.json()) as { tag_name?: unknown; html_url?: unknown }
      const tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : ''
      const version = tag.replace(/^v/, '')
      if (version.length === 0) {
        throw new Error('GitHub API returned no usable tag_name')
      }
      if (compareSemver(version, currentVersion) > 0) {
        emit({
          state: 'available',
          version,
          releaseUrl: typeof payload.html_url === 'string' ? payload.html_url : undefined,
          mode: 'notify-only',
        })
      } else {
        emit({ state: 'up-to-date', manual })
      }
    } catch (error) {
      reportError(error, manual)
    }
  }

  function runCheck(manual: boolean): Promise<void> {
    if (capability === 'auto') {
      return runAutoCheck(manual)
    }
    if (capability === 'notify-only') {
      return runNotifyOnlyCheck(manual)
    }
    // unsupported: the manual report is the whole story.
    emit({ state: 'error', message: UNSUPPORTED_UPDATE_MESSAGE, manual })
    return Promise.resolve()
  }

  return {
    start() {
      if (capability === 'unsupported' || startupCheckScheduled || disposed) {
        return
      }
      startupCheckScheduled = true
      const timer = setTimeoutFn(() => {
        startupTimer = null
        if (disposed || !autoCheckEnabled) {
          return
        }
        void runCheck(false)
      }, STARTUP_CHECK_DELAY_MS)
      timer.unref?.()
      startupTimer = timer
    },

    checkForUpdates() {
      return runCheck(true)
    },

    setAutoCheckEnabled(enabled: boolean) {
      autoCheckEnabled = enabled
    },

    installNow() {
      if (capability !== 'auto') {
        return
      }
      if (autoUpdater !== null) {
        autoUpdater.quitAndInstall(true, true)
        return
      }
      warn('[updater] installNow called before the auto-updater finished loading')
    },

    getStatus() {
      return status
    },

    dispose() {
      disposed = true
      if (startupTimer !== null) {
        clearTimeoutFn(startupTimer)
        startupTimer = null
      }
    },
  }
}
