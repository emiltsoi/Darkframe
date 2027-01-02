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
// Exponential backoff for re-arming a dead fs.watch handle: the first retry
// after rearmMs, doubling up to REARM_MAX_MS. A permanently failing mount
// must not spin forever, so retries stop after MAX_REARM_ATTEMPTS.
const REARM_MS = 2000
const REARM_MAX_MS = 60_000
const MAX_REARM_ATTEMPTS = 6
// Errors that never heal by retrying: the path is gone, the filesystem does
// not support watching, or permission is denied for good.
const PERMANENT_REARM_CODES = new Set(['ENOENT', 'ENOTDIR', 'ENOSYS', 'EPERM'])

interface HubEntry {
  watcher: fs.FSWatcher | null
  refCount: number
  listeners: Set<WatcherHubListener>
  debounceTimer: NodeJS.Timeout | null
  suppressUntil: number
  keepaliveTimer: NodeJS.Timeout | null
  rearmTimer: ReturnType<typeof setTimeout> | null
  rearmAttempts: number
}

export function createWatcherHub(
  options: { debounceMs?: number; keepaliveMs?: number; rearmMs?: number } = {},
): WatcherHub {
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS
  const keepaliveMs = options.keepaliveMs ?? KEEPALIVE_MS
  const rearmMs = options.rearmMs ?? REARM_MS
  const entries = new Map<string, HubEntry>()
  // Set by closeAll(): a subscribe() arriving after shutdown must not arm a
  // watcher behind the server's back.
  let hubClosed = false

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
  // silently deaf while keepalives keep the stream alive: an exponentially
  // backing-off retry re-arms the watcher for as long as any subscriber
  // remains, up to the attempt cap.
  function scheduleRearm(key: string, entry: HubEntry): void {
    // At most one pending retry per entry: a flapping watcher never stacks.
    if (entry.rearmTimer !== null) {
      return
    }
    // The backoff budget is spent: stop retrying and leave subscribers
    // connected (the EventSource still keeps the SSE stream alive).
    if (entry.rearmAttempts >= MAX_REARM_ATTEMPTS) {
      return
    }
    const delay = Math.min(rearmMs * 2 ** entry.rearmAttempts, REARM_MAX_MS)
    entry.rearmTimer = setTimeout(() => {
      entry.rearmTimer = null
      const current = entries.get(key)
      if (!current || current !== entry || current.refCount <= 0 || current.watcher !== null) {
        return
      }
      current.rearmAttempts++
      armWatcher(key, current)
    }, delay)
    entry.rearmTimer.unref?.()
  }

  function armWatcher(key: string, entry: HubEntry): void {
    try {
      const watcher = fs.watch(key, () => {
        const current = entries.get(key)
        // A stale watcher's delayed event must never touch a newer handle.
        if (!current || current !== entry || current.watcher !== watcher) {
          return
        }
        // The watch works again: the backoff budget resets for the next failure.
        current.rearmAttempts = 0
        scheduleChange(key, current)
      })
      watcher.on('error', (error: unknown) => {
        // Network drops, unmounts, permission changes: the handle is dead.
        // Keep the entry (subscribers stay connected, EventSource reconnects
        // the stream) but drop the handle and schedule the single re-arm.
        // The stale-handle guard also stops a delayed error from the old
        // watcher closing the newly armed one.
        const current = entries.get(key)
        if (!current || current !== entry || current.watcher !== watcher) {
          return
        }
        current.watcher?.close()
        current.watcher = null
        const code = (error as NodeJS.ErrnoException).code
        if (code !== undefined && PERMANENT_REARM_CODES.has(code)) {
          return
        }
        scheduleRearm(key, current)
      })
      entry.watcher = watcher
    } catch (error) {
      // Filesystem doesn't support watching (or a transient spawn failure):
      // subscribers still connect; retry on the backoff schedule unless the
      // error is permanent (gone directory, no watch support, denied).
      entry.watcher = null
      const code = (error as NodeJS.ErrnoException).code
      if (code !== undefined && PERMANENT_REARM_CODES.has(code)) {
        return
      }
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
    // Shutdown already ran: never arm a watcher behind close()'s back.
    if (hubClosed) {
      return () => {}
    }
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
        rearmAttempts: 0,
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
    hubClosed = true
    for (const [key, entry] of [...entries]) {
      closeEntry(key, entry)
    }
  }

  return { subscribe, suppressFor, activeWatcherCount, closeAll }
}
