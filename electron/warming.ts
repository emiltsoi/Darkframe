import { TIER_BACKGROUND, type SchedulerTier } from './scheduler.js'
import { mapWithConcurrency, normaliseCachePath } from './utils.js'

// Main-process preview warming. The renderer sends the distance-ordered
// candidate list once per position change; this module then walks it in
// bounded chunks, generating whatever is not yet cached at background
// scheduler priority.
//
// Why this lives in the main process rather than as renderer fetch traffic
// (the previous design): the renderer's requests were paced by
// requestIdleCallback, which Chromium only fires while frames are produced —
// in a static viewer that meant one generation per several seconds instead of
// one per ~130ms of decode work. Warming was an order of magnitude slower than
// the hardware allowed, and every response also shipped ~800KB of cache bytes
// into the renderer only to be discarded. Neither cost exists here: the loop
// is generation-bound and touches nothing but the cache and the originals.
//
// Cancellation is generational: each new warm() call supersedes the previous
// walk. Stale walks stop mattering because the expensive per-item step checks
// the generation counter first — directory changes never waste network I/O
// generating previews for folders the user has already left.
//
// Throughput: the walk submits generations to the scheduler in bounded batches
// instead of awaiting each item serially, so the scheduler's background lanes
// are actually used. Existence checks run as one bounded-concurrency pass per
// chunk and are memoised per content identity — positives only — so a re-walk
// after a navigation costs nothing beyond the memo lookup.
const MAX_IN_FLIGHT = 4
const MEMO_LIMIT = 5000
// Existence checks are batched in chunks of this size: one mapWithConcurrency
// pass per chunk instead of a serial await per item, with the generation
// re-checked between chunks so a superseded walk stops before spending more
// work on a folder the user has already left.
const EXISTS_CHUNK_SIZE = 32

export interface WarmItem {
  path: string
  mtime: number
  size: number
}

export interface WarmerDeps {
  // Cheap existence check keyed by scan-observed identity — no original-file
  // access, no payload read.
  hasPreviewByIdentity: (filePath: string, mtime: number, size: number) => Promise<boolean>
  scheduleDecode: <T>(tier: SchedulerTier, run: () => Promise<T>) => Promise<T>
  getPreviewJpeg: (filePath: string) => Promise<Buffer | null>
}

export interface PreviewWarmer {
  warm: (items: WarmItem[]) => void
}

export function createPreviewWarmer(deps: WarmerDeps): PreviewWarmer {
  let generation = 0
  // Content-identity memo of existence checks: key is the normalised path plus
  // the (mtime, size) pair, so a changed file can never hit a stale memo.
  const memo = new Map<string, boolean>()
  // Semaphore keeping the walk at most MAX_IN_FLIGHT generations in flight.
  let inFlight = 0
  const waiters: Array<() => void> = []

  function release() {
    inFlight--
    const waiter = waiters.shift()
    if (waiter) {
      waiter()
    }
  }

  async function acquire() {
    while (inFlight >= MAX_IN_FLIGHT) {
      await new Promise<void>((resolve) => waiters.push(resolve))
    }
    inFlight++
  }

  function memoKey(item: WarmItem): string {
    return `${normaliseCachePath(item.path)}|${item.mtime}|${item.size}`
  }

  // In-flight existence checks, keyed by memoKey: rapid navigation re-walks
  // the same candidates before the first walk's checks land, and without this
  // each re-walk would blast another burst of fs.access onto the libuv pool.
  const inflightExists = new Map<string, Promise<boolean>>()

  function setMemo(key: string, value: boolean): void {
    if (memo.has(key)) {
      memo.delete(key)
    } else if (memo.size >= MEMO_LIMIT) {
      const oldest = memo.keys().next().value
      if (oldest !== undefined) {
        memo.delete(oldest)
      }
    }
    memo.set(key, value)
  }

  async function exists(item: WarmItem): Promise<boolean> {
    const key = memoKey(item)
    const memoised = memo.get(key)
    if (memoised !== undefined) {
      return memoised
    }
    const running = inflightExists.get(key)
    if (running) {
      return running
    }
    const check = (async () => {
      let result = false
      try {
        result = await deps.hasPreviewByIdentity(item.path, item.mtime, item.size)
      } catch {
        // Existence check itself failed — treat as missing and try to generate.
        result = false
      }
      // Memoise ONLY positive hits: a negative must never stick, or a preview
      // generated interactively after this walk would be treated as missing
      // forever and re-submitted on every re-walk.
      if (result) {
        setMemo(key, true)
      }
      return result
    })()
    inflightExists.set(key, check)
    void check.finally(() => {
      inflightExists.delete(key)
    })
    return check
  }

  async function walk(items: WarmItem[], myGeneration: number): Promise<void> {
    // Phase A sentinel entries have no content identity yet; skip them.
    // Strict validation: NaN/Infinity identities must not reach the cache.
    const candidates = items.filter(
      (item) => Number.isFinite(item.mtime) && item.mtime > 0 && Number.isFinite(item.size) && item.size > 0,
    )
    for (let start = 0; start < candidates.length; start += EXISTS_CHUNK_SIZE) {
      if (myGeneration !== generation) {
        return
      }
      const chunk = candidates.slice(start, start + EXISTS_CHUNK_SIZE)
      const existsResults = await mapWithConcurrency(chunk, EXISTS_CHUNK_SIZE, (item) => exists(item))
      for (let i = 0; i < chunk.length; i++) {
        if (existsResults[i]) {
          continue
        }
        if (myGeneration !== generation) {
          return
        }
        await acquire()
        if (myGeneration !== generation) {
          release()
          return
        }
        const item = chunk[i]
        deps
          .scheduleDecode(TIER_BACKGROUND, () => deps.getPreviewJpeg(item.path))
          .then(
            (result) => {
              // A completed generation means the preview now exists — without
              // this update the memo would never learn about files warming
              // itself produced, and every re-walk would re-submit them.
              if (result) {
                setMemo(memoKey(item), true)
              }
              release()
            },
            release,
          )
      }
    }
  }

  return {
    warm(items: WarmItem[]): void {
      generation++
      const myGeneration = generation
      // Fire and forget: the walk is independent of the IPC caller's lifetime.
      void walk(items, myGeneration)
    },
  }
}
