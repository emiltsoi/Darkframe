import fs from 'node:fs'

// Ref-counted directory watcher hub for SSE subscribers. One fs.watch per
// real directory, shared by every browser tab watching that folder: it starts
// on the first subscriber and closes immediately when the last one disconnects
// (zero idle watchers, NAS drives sleep). Events are debounced on the trailing
// edge, self-writes are suppressed for a window around _tags.json saves, and
// a keepalive comment keeps idle proxies from dropping the SSE connection.

export interface WatcherHubEvent {
  type: 'change' | 'keepalive'
}

export type WatcherHubListener = (event: WatcherHubEvent) => void

export interface WatcherHub {
  /**
   * Attach a listener to a real directory. Returns the unsubscribe function;
   * calling it drops the reference and closes the watcher when it hits zero.
   */
  subscribe(realDir: string, listener: WatcherHubListener): () => void
  /** Arms a suppression window: watch events inside it are ignored. */
  suppressFor(realDir: string, durationMs?: number): void
  /** Number of directories with a live fs.watch handle (test seam). */
  activeWatcherCount(): number
  /** Closes every watcher (server shutdown). */
  closeAll(): void
}

const DEBOUNCE_MS = 250
const KEEPALIVE_MS = 25_000
const SUPPRESS_MS = 800
// One debounced retry after a dead fs.watch handle: long enough not to spin
// on a permanently failing mount, short enough that a transient drop (network
// share reconnection) heals before the next folder change.
const REARM_MS = 2000

interface HubEntry {
  watcher: fs.FSWatcher | null
  refCount: number
  listeners: Set<WatcherHubListener>
  debounceTimer: NodeJS.Timeout | null
  suppressUntil: number
  keepaliveTimer: NodeJS.Timeout | null
  rearmTimer: ReturnType<typeof setTimeout> | null
}

export function createWatcherHub(
  options: { debounceMs?: number; keepaliveMs?: number; rearmMs?: number } = {},
): WatcherHub {
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS
  const keepaliveMs = options.keepaliveMs ?? KEEPALIVE_MS
  const rearmMs = options.rearmMs ?? REARM_MS
  const entries = new Map<string, HubEntry>()

  function emit(entry: HubEntry, event: WatcherHubEvent): void {
    // Snapshot: a listener may unsubscribe itself during dispatch.
    for (const listener of [...entry.listeners]) {
      listener(event)
    }
  }

  function scheduleChange(key: string, entry: HubEntry): void {
    if (Date.now() < entry.suppressUntil) {
      return
    }
    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer)
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null
      if (entries.get(key) === entry) {
        emit(entry, { type: 'change' })
      }
    }, debounceMs)
    // A pending debounce must never hold the event loop open on shutdown.
    entry.debounceTimer.unref?.()
  }

  // A dead handle (error event or failed creation) must not leave SSE clients
  // silently deaf while keepalives keep the stream alive: one debounced retry
  // re-arms the watcher for as long as any subscriber remains.
  function scheduleRearm(key: string, entry: HubEntry): void {
    // At most one pending retry per entry: a flapping watcher never stacks.
    if (entry.rearmTimer !== null) {
      return
    }
    entry.rearmTimer = setTimeout(() => {
      entry.rearmTimer = null
      const current = entries.get(key)
      if (!current || current !== entry || current.refCount <= 0 || current.watcher !== null) {
        return
      }
      armWatcher(key, current)
    }, rearmMs)
    entry.rearmTimer.unref?.()
  }

  function armWatcher(key: string, entry: HubEntry): void {
    try {
      const watcher = fs.watch(key, () => {
        const current = entries.get(key)
        if (current) {
          scheduleChange(key, current)
        }
      })
      watcher.on('error', () => {
        // Network drops, unmounts, permission changes: the handle is dead.
        // Keep the entry (subscribers stay connected, EventSource reconnects
        // the stream) but drop the handle and schedule the single re-arm.
        const current = entries.get(key)
        if (!current || current !== entry) {
          return
        }
        current.watcher?.close()
        current.watcher = null
        scheduleRearm(key, current)
      })
      entry.watcher = watcher
    } catch {
      // Filesystem doesn't support watching (or a transient spawn failure):
      // subscribers still connect; retry once the debounce expires.
      entry.watcher = null
      if (entry.refCount > 0) {
        scheduleRearm(key, entry)
      }
    }
  }

  function closeEntry(key: string, entry: HubEntry): void {
    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    if (entry.keepaliveTimer !== null) {
      clearInterval(entry.keepaliveTimer)
      entry.keepaliveTimer = null
    }
    if (entry.rearmTimer !== null) {
      clearTimeout(entry.rearmTimer)
      entry.rearmTimer = null
    }
    entry.watcher?.close()
    entry.watcher = null
    if (entries.get(key) === entry) {
      entries.delete(key)
    }
  }

  function subscribe(realDir: string, listener: WatcherHubListener): () => void {
    let entry = entries.get(realDir)
    if (!entry) {
      entry = {
        watcher: null,
        refCount: 0,
        listeners: new Set(),
        debounceTimer: null,
        suppressUntil: 0,
        keepaliveTimer: null,
        rearmTimer: null,
      }
      entries.set(realDir, entry)
      const key = realDir
      entry.keepaliveTimer = setInterval(() => {
        const current = entries.get(key)
        if (current) {
          emit(current, { type: 'keepalive' })
        }
      }, keepaliveMs)
      entry.keepaliveTimer.unref?.()
    }
    const key = realDir
    entry.refCount++
    entry.listeners.add(listener)
    // First subscriber (or a resubscribe with no handle and no retry pending):
    // arm now that refCount > 0 makes a failed creation worth retrying.
    if (entry.watcher === null && entry.rearmTimer === null) {
      armWatcher(key, entry)
    }

    let closed = false
    return () => {
      if (closed) {
        return
      }
      closed = true
      const current = entries.get(key)
      if (!current || current !== entry) {
        return
      }
      entry.refCount--
      entry.listeners.delete(listener)
      // Last subscriber disconnects: close the watcher immediately.
      if (entry.refCount <= 0) {
        closeEntry(key, entry)
      }
    }
  }

  function suppressFor(realDir: string, durationMs = SUPPRESS_MS): void {
    const entry = entries.get(realDir)
    if (!entry) {
      return
    }
    entry.suppressUntil = Date.now() + durationMs
    // A pending debounce from before the write must not fire after it.
    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
  }

  function activeWatcherCount(): number {
    let count = 0
    for (const entry of entries.values()) {
      if (entry.watcher) {
        count++
      }
    }
    return count
  }

  function closeAll(): void {
    for (const [key, entry] of [...entries]) {
      closeEntry(key, entry)
    }
  }

  return { subscribe, suppressFor, activeWatcherCount, closeAll }
}
