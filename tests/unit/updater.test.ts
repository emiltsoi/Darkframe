import { describe, it, expect, vi } from 'vitest'
import {
  compareSemver,
  getUpdateCapability,
  createAppUpdater,
  UNSUPPORTED_UPDATE_MESSAGE,
  STARTUP_CHECK_DELAY_MS,
  type AppUpdaterDeps,
  type AutoUpdaterLike,
  type TimerLike,
  type UpdateStatus,
} from '../../electron/updater.js'

// --- Mocks -----------------------------------------------------------------

interface MockAutoUpdater {
  instance: AutoUpdaterLike
  emit: (event: string, info?: unknown) => void
  checkForUpdates: ReturnType<typeof vi.fn>
  quitAndInstall: ReturnType<typeof vi.fn>
}

function makeMockAutoUpdater(): MockAutoUpdater {
  const listeners = new Map<string, Array<(info?: unknown) => void>>()
  const checkForUpdates = vi.fn(async () => {})
  const quitAndInstall = vi.fn()
  const instance: AutoUpdaterLike = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates,
    quitAndInstall,
    on: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
  }
  const emit = (event: string, info?: unknown) => {
    for (const listener of listeners.get(event) ?? []) {
      listener(info)
    }
  }
  return { instance, emit, checkForUpdates, quitAndInstall }
}

interface MockTimer {
  callback: () => void
  delayMs: number
  unrefed: boolean
  unref: () => void
}

function makeTimerHarness() {
  const scheduled: MockTimer[] = []
  const setTimeout = vi.fn((callback: () => void, delayMs: number): TimerLike => {
    const timer: MockTimer = {
      callback,
      delayMs,
      unrefed: false,
      unref: () => {
        timer.unrefed = true
      },
    }
    scheduled.push(timer)
    return timer
  })
  const clearTimeout = vi.fn()
  const fireAll = () => {
    for (const timer of [...scheduled]) {
      timer.callback()
    }
  }
  return { setTimeout, clearTimeout, scheduled, fireAll }
}

function makeFetchMock(response: {
  ok?: boolean
  status?: number
  payload?: unknown
  reject?: Error
}) {
  return vi.fn(async () => {
    if (response.reject) {
      throw response.reject
    }
    return {
      ok: response.ok ?? true,
      status: response.status ?? 200,
      json: async () => response.payload ?? {},
    }
  }) as unknown as AppUpdaterDeps['fetch']
}

const RELEASE_PAYLOAD = {
  tag_name: 'v2.2.0',
  html_url: 'https://github.com/emiltsoi/Darkframe/releases/tag/v2.2.0',
}

function makeUpdater(overrides: {
  capability?: 'auto' | 'notify-only' | 'unsupported'
  currentVersion?: string
  autoCheckEnabled?: boolean
  deps?: AppUpdaterDeps
}) {
  const statuses: UpdateStatus[] = []
  const timers = makeTimerHarness()
  const warns: Array<[string, unknown]> = []
  const mock = makeMockAutoUpdater()
  const deps: AppUpdaterDeps = {
    loadAutoUpdater: vi.fn(async () => mock.instance),
    fetch: makeFetchMock({ payload: RELEASE_PAYLOAD }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    warn: (message, error) => warns.push([message, error]),
    ...overrides.deps,
  }
  const updater = createAppUpdater({
    capability: overrides.capability ?? 'auto',
    currentVersion: overrides.currentVersion ?? '2.1.0',
    autoCheckEnabled: overrides.autoCheckEnabled,
    emitStatus: (status) => statuses.push(status),
    deps,
  })
  return { updater, statuses, timers, warns, mock, deps }
}

// --- compareSemver ----------------------------------------------------------

describe('compareSemver', () => {
  it('treats the v prefix and bare versions as equal', () => {
    expect(compareSemver('v2.2.0', '2.2.0')).toBe(0)
    expect(compareSemver('2.2.0', 'v2.2.0')).toBe(0)
  })

  it('compares multi-digit parts numerically, not lexically', () => {
    expect(compareSemver('2.10.0', '2.2.0')).toBeGreaterThan(0)
    expect(compareSemver('2.2.0', '2.10.0')).toBeLessThan(0)
    expect(compareSemver('10.0.0', '9.9.9')).toBeGreaterThan(0)
  })

  it('returns zero for equal versions and orders patch/minor correctly', () => {
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.1', '1.0.0')).toBeGreaterThan(0)
    expect(compareSemver('1.1.0', '1.0.9')).toBeGreaterThan(0)
  })

  it('ignores prerelease tags unless exact', () => {
    expect(compareSemver('2.2.0-beta', '2.2.0')).toBe(0)
    expect(compareSemver('2.2.0-beta', '2.2.0-beta')).toBe(0)
  })

  it('is malformed-safe: unparseable sides compare equal instead of throwing', () => {
    expect(compareSemver('not-a-version', '1.0.0')).toBe(0)
    expect(compareSemver('', '1.0.0')).toBe(0)
    expect(compareSemver('1.0', '1.0.0')).toBe(0)
    expect(compareSemver('v', 'v')).toBe(0)
  })
})

// --- getUpdateCapability -----------------------------------------------------

describe('getUpdateCapability', () => {
  it('maps dev/unpackaged runs to unsupported regardless of platform', () => {
    expect(getUpdateCapability({ isPackaged: false, platform: 'win32', envVars: {} })).toBe('unsupported')
    expect(getUpdateCapability({ isPackaged: false, platform: 'linux', envVars: { APPIMAGE: '/x.AppImage' } })).toBe('unsupported')
    expect(getUpdateCapability({ isPackaged: false, platform: 'darwin', envVars: {} })).toBe('unsupported')
  })

  it('maps packaged win32 to auto', () => {
    expect(getUpdateCapability({ isPackaged: true, platform: 'win32', envVars: {} })).toBe('auto')
  })

  it('maps packaged linux with APPIMAGE to auto and without it to notify-only', () => {
    expect(getUpdateCapability({ isPackaged: true, platform: 'linux', envVars: { APPIMAGE: '/opt/Darkframe.AppImage' } })).toBe('auto')
    expect(getUpdateCapability({ isPackaged: true, platform: 'linux', envVars: {} })).toBe('notify-only')
    expect(getUpdateCapability({ isPackaged: true, platform: 'linux', envVars: { APPIMAGE: '' } })).toBe('notify-only')
  })

  it('maps packaged darwin to notify-only', () => {
    expect(getUpdateCapability({ isPackaged: true, platform: 'darwin', envVars: {} })).toBe('notify-only')
  })
})

// --- createAppUpdater --------------------------------------------------------

describe('createAppUpdater — deferred startup check', () => {
  it('schedules one unrefed 8s check after start and only runs it when the timer fires', async () => {
    const { updater, timers, mock, deps } = makeUpdater({})
    updater.start()
    updater.start() // second call must not schedule a second timer
    expect(timers.scheduled).toHaveLength(1)
    expect(timers.scheduled[0].delayMs).toBe(STARTUP_CHECK_DELAY_MS)
    expect(timers.scheduled[0].unrefed).toBe(true)
    // Nothing has run yet: no lazy import, no check.
    expect(deps.loadAutoUpdater).not.toHaveBeenCalled()
    expect(mock.checkForUpdates).not.toHaveBeenCalled()

    timers.fireAll()
    await vi.waitFor(() => expect(mock.checkForUpdates).toHaveBeenCalled())
    // Auto mode flips the silent-update contract on the instance.
    expect(mock.instance.autoDownload).toBe(true)
    expect(mock.instance.autoInstallOnAppQuit).toBe(true)
    // The background check reports checking(manual: false) first.
    expect(updater.getStatus().state).toBe('checking')
  })

  it('respects autoCheckEnabled = false: the deferred check never runs', async () => {
    const { updater, timers, mock, deps } = makeUpdater({ autoCheckEnabled: false })
    updater.start()
    timers.fireAll()
    await Promise.resolve()
    expect(deps.loadAutoUpdater).not.toHaveBeenCalled()
    expect(mock.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getStatus()).toEqual({ state: 'idle' })
  })

  it('is a complete no-op in unsupported mode', () => {
    const { updater, timers, deps } = makeUpdater({ capability: 'unsupported' })
    updater.start()
    expect(timers.scheduled).toHaveLength(0)
    expect(deps.loadAutoUpdater).not.toHaveBeenCalled()
  })

  it('dispose cancels a pending startup timer', () => {
    const { updater, timers } = makeUpdater({})
    updater.start()
    updater.dispose()
    expect(timers.clearTimeout).toHaveBeenCalledTimes(1)
    timers.fireAll() // even if fired anyway, the gate holds
    expect(updater.getStatus()).toEqual({ state: 'idle' })
  })
})

describe('createAppUpdater — auto mode', () => {
  it('emits available → downloading → downloaded and installs with quitAndInstall(true, true)', async () => {
    const { updater, mock } = makeUpdater({})
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'checking', manual: true })

    mock.emit('update-available', { version: '2.2.0' })
    expect(updater.getStatus()).toEqual({ state: 'available', version: '2.2.0', mode: 'auto' })

    mock.emit('download-progress', { percent: 42.5 })
    expect(updater.getStatus()).toEqual({ state: 'downloading', version: '2.2.0', percent: 42.5 })

    mock.emit('update-downloaded', { version: '2.2.0' })
    expect(updater.getStatus()).toEqual({ state: 'downloaded', version: '2.2.0' })

    updater.installNow()
    expect(mock.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('clears the load memo on rejection so a later check retries the import', async () => {
    const injected = makeMockAutoUpdater()
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(injected.instance)
    const { updater } = makeUpdater({ deps: { loadAutoUpdater: load } })
    // The first check fails on the import and reports the error.
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'boom', manual: true })
    // The memo was cleared: the second check retries and succeeds.
    await updater.checkForUpdates()
    expect(load).toHaveBeenCalledTimes(2)
    injected.emit('update-available', { version: '2.2.0' })
    expect(updater.getStatus()).toEqual({ state: 'available', version: '2.2.0', mode: 'auto' })
  })

  it('reports up-to-date on update-not-available for manual checks', async () => {
    const { updater, mock } = makeUpdater({})
    await updater.checkForUpdates()
    mock.emit('update-not-available')
    expect(updater.getStatus()).toEqual({ state: 'up-to-date', manual: true })
  })

  it('surfaces errors on manual checks and warns instead on background ones', async () => {
    const { updater, timers, warns, mock } = makeUpdater({})
    // Background: the instance rejects its check.
    mock.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    updater.start()
    timers.fireAll()
    await vi.waitFor(() => expect(warns).toHaveLength(1))
    expect(warns[0][0]).toContain('offline')
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'offline', manual: false })

    // Manual: the same failure is reported to the renderer.
    mock.checkForUpdates.mockRejectedValueOnce(new Error('rate limited'))
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'rate limited', manual: true })
  })
})

describe('createAppUpdater — notify-only mode', () => {
  it('emits available with the release URL when GitHub has a newer tag', async () => {
    const { updater } = makeUpdater({ capability: 'notify-only', currentVersion: '2.1.0' })
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({
      state: 'available',
      version: '2.2.0',
      releaseUrl: 'https://github.com/emiltsoi/Darkframe/releases/tag/v2.2.0',
      mode: 'notify-only',
    })
  })

  it('emits up-to-date when the current version is not older', async () => {
    const { updater } = makeUpdater({ capability: 'notify-only', currentVersion: '2.2.0' })
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'up-to-date', manual: true })

    const newer = makeUpdater({ capability: 'notify-only', currentVersion: '3.0.0' })
    await newer.updater.checkForUpdates()
    expect(newer.updater.getStatus()).toEqual({ state: 'up-to-date', manual: true })
  })

  it('suppresses background fetch errors and surfaces manual ones', async () => {
    const { updater, timers, warns } = makeUpdater({
      capability: 'notify-only',
      deps: { fetch: makeFetchMock({ reject: new Error('network down') }) },
    })
    updater.start()
    timers.fireAll()
    await vi.waitFor(() => expect(warns).toHaveLength(1))
    expect(warns[0][0]).toContain('network down')
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'network down', manual: false })

    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'network down', manual: true })
  })

  it('reports a non-OK GitHub response as an error', async () => {
    const { updater } = makeUpdater({
      capability: 'notify-only',
      deps: { fetch: makeFetchMock({ ok: false, status: 403 }) },
    })
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({ state: 'error', message: 'GitHub API responded with 403', manual: true })
  })
})

describe('createAppUpdater — unsupported mode', () => {
  it('reports the installed-builds message on manual checks', async () => {
    const { updater } = makeUpdater({ capability: 'unsupported' })
    await updater.checkForUpdates()
    expect(updater.getStatus()).toEqual({
      state: 'error',
      message: UNSUPPORTED_UPDATE_MESSAGE,
      manual: true,
    })
    // installNow is a no-op outside auto mode.
    expect(() => updater.installNow()).not.toThrow()
  })
})