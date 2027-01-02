import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  getMetadataCachePath,
  getCachedDimensions,
  setCachedDimensions,
  flushMetadataCache,
  hasPendingMetadataFlush,
  initMetadataCache,
  resetMetadataCacheForTests,
} from '../../electron/metadata-cache.js'
import { configureCacheRuntime, resetCacheRuntimeForTests } from '../../electron/cache-runtime.js'
import { normaliseCachePath } from '../../electron/utils.js'

// The shared cache core has zero Electron runtime dependency: the cache root
// is injected through configureCacheRuntime instead of mocking 'electron'.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const promises = {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    mkdir: vi.fn(),
    rename: vi.fn(),
  }
  return {
    ...actual,
    promises,
    default: { ...actual, promises },
  }
})

const mockFs = vi.mocked(fs)
const mockGetCacheRootDir = vi.fn(() => '/mock/userdata')

describe('metadata cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetMetadataCacheForTests()
    resetCacheRuntimeForTests()
    configureCacheRuntime({ getCacheRootDir: mockGetCacheRootDir })
    mockGetCacheRootDir.mockReturnValue('/mock/userdata')
    // No on-disk snapshot by default.
    mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
    mockFs.mkdir.mockResolvedValue(undefined)
    mockFs.writeFile.mockResolvedValue(undefined)
    mockFs.rename.mockResolvedValue(undefined)
  })

  describe('getCachedDimensions', () => {
    it('returns null for an unknown path', () => {
      expect(getCachedDimensions('/img/a.jpg', 100, 1000)).toBeNull()
    })

    it('returns dimensions when size and mtime match', () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      expect(getCachedDimensions('/img/a.jpg', 100, 1000)).toEqual({ width: 1920, height: 1080 })
    })

    it('returns null when the file size changed', () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      expect(getCachedDimensions('/img/a.jpg', 101, 1000)).toBeNull()
    })

    it('returns null when the mtime changed', () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      expect(getCachedDimensions('/img/a.jpg', 100, 1001)).toBeNull()
    })

    it('overwrites an existing entry for the same path', () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)
      setCachedDimensions('/img/a.jpg', 200, 2000, 800, 600)

      expect(getCachedDimensions('/img/a.jpg', 100, 1000)).toBeNull()
      expect(getCachedDimensions('/img/a.jpg', 200, 2000)).toEqual({ width: 800, height: 600 })
    })
  })

  describe('flushMetadataCache', () => {
    it('writes the snapshot through a temp file then renames it', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      await flushMetadataCache()

      const cachePath = getMetadataCachePath()
      expect(mockFs.mkdir).toHaveBeenCalledWith(path.dirname(cachePath), { recursive: true })
      const tmpPath = mockFs.writeFile.mock.calls[0][0] as string
      expect(tmpPath).toMatch(/metadata-cache-v2\.json\.tmp-[0-9a-f]{12}$/)
      expect(mockFs.rename).toHaveBeenCalledWith(tmpPath, cachePath)

      const written = JSON.parse(mockFs.writeFile.mock.calls[0][1] as string)
      // Snapshot keys are normalised cache paths, not the raw caller path.
      expect(written[normaliseCachePath('/img/a.jpg')]).toEqual([100, 1000, 1920, 1080])
    })

    it('writes nothing when the cache is clean', async () => {
      await flushMetadataCache()

      expect(mockFs.writeFile).not.toHaveBeenCalled()
    })

    it('stays dirty when the write fails so a later flush retries the data', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)
      mockFs.writeFile.mockRejectedValueOnce(new Error('disk full'))
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await flushMetadataCache()
      expect(hasPendingMetadataFlush()).toBe(true)

      // The next flush — triggered by a later set() or the quit handler —
      // still carries the entry that the failed write lost.
      await flushMetadataCache()
      const written = JSON.parse(mockFs.writeFile.mock.calls[1][1] as string)
      expect(written[normaliseCachePath('/img/a.jpg')]).toEqual([100, 1000, 1920, 1080])
      expect(hasPendingMetadataFlush()).toBe(false)

      consoleSpy.mockRestore()
    })

    it('reports pending state only while unflushed entries exist', async () => {
      expect(hasPendingMetadataFlush()).toBe(false)
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)
      expect(hasPendingMetadataFlush()).toBe(true)
      await flushMetadataCache()
      expect(hasPendingMetadataFlush()).toBe(false)
    })

    it('serialises overlapping flushes so a newer snapshot is never clobbered', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      // Gate the first flush's write so it stays in flight.
      let resolveWrite!: () => void
      const writeGate = new Promise<void>((resolve) => {
        resolveWrite = resolve
      })
      mockFs.writeFile.mockImplementationOnce(() => writeGate)

      const first = flushMetadataCache()
      // Newer data arrives while the first flush is in flight.
      setCachedDimensions('/img/b.jpg', 200, 2000, 800, 600)
      const second = flushMetadataCache()

      resolveWrite()
      await first
      await second

      // Two writes: the first snapshot (a only), then the trailing flush
      // carrying both entries — never an older snapshot landing after newer.
      expect(mockFs.writeFile).toHaveBeenCalledTimes(2)
      const firstSnapshot = JSON.parse(mockFs.writeFile.mock.calls[0][1] as string)
      expect(firstSnapshot[normaliseCachePath('/img/a.jpg')]).toEqual([100, 1000, 1920, 1080])
      expect(firstSnapshot[normaliseCachePath('/img/b.jpg')]).toBeUndefined()
      const secondSnapshot = JSON.parse(mockFs.writeFile.mock.calls[1][1] as string)
      expect(secondSnapshot[normaliseCachePath('/img/a.jpg')]).toEqual([100, 1000, 1920, 1080])
      expect(secondSnapshot[normaliseCachePath('/img/b.jpg')]).toEqual([200, 2000, 800, 600])
      expect(hasPendingMetadataFlush()).toBe(false)
    })

    it('collapses a concurrent flush with no new data into the in-flight one', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      const first = flushMetadataCache()
      const second = flushMetadataCache()
      await first
      await second

      expect(mockFs.writeFile).toHaveBeenCalledTimes(1)
      expect(hasPendingMetadataFlush()).toBe(false)
    })

    it('reports pending while a write is in flight and clears once it finishes', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      // Gate the write so it stays in flight: the quit handler must see the
      // flush as pending and wait for it instead of exiting mid-write.
      let resolveWrite!: () => void
      const writeGate = new Promise<void>((resolve) => {
        resolveWrite = resolve
      })
      mockFs.writeFile.mockImplementationOnce(() => writeGate)

      const flush = flushMetadataCache()
      expect(hasPendingMetadataFlush()).toBe(true)

      resolveWrite()
      await flush
      expect(hasPendingMetadataFlush()).toBe(false)
    })

    it('does not re-run a failed write for a waiter when no new mutation occurred', async () => {
      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)

      let rejectWrite!: (error: Error) => void
      const writeGate = new Promise<void>((_resolve, reject) => {
        rejectWrite = reject
      })
      mockFs.writeFile.mockImplementationOnce(() => writeGate)
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      const first = flushMetadataCache()
      // A concurrent waiter queues behind the in-flight write.
      const second = flushMetadataCache()

      rejectWrite(new Error('disk full'))
      await first
      await second

      // The failed flush restored dirty, but the waiter woke with no newer
      // mutation: retrying would just re-run the same failing write.
      expect(mockFs.writeFile).toHaveBeenCalledTimes(1)
      expect(hasPendingMetadataFlush()).toBe(true)

      // A newer mutation picks the data up again on the next flush.
      setCachedDimensions('/img/b.jpg', 200, 2000, 800, 600)
      await flushMetadataCache()
      expect(mockFs.writeFile).toHaveBeenCalledTimes(2)
      expect(hasPendingMetadataFlush()).toBe(false)

      consoleSpy.mockRestore()
    })
  })

  describe('initMetadataCache', () => {
    it('loads entries from disk so lookups hit without re-reading headers', async () => {
      mockFs.readFile.mockResolvedValue(JSON.stringify({
        '/img/from-disk.jpg': [100, 1000, 4000, 3000],
      }))

      await initMetadataCache()

      expect(getCachedDimensions('/img/from-disk.jpg', 100, 1000)).toEqual({ width: 4000, height: 3000 })
    })

    it('starts empty when the snapshot is corrupt', async () => {
      mockFs.readFile.mockResolvedValue('not json {{{')

      await initMetadataCache()

      expect(getCachedDimensions('/img/anything.jpg', 100, 1000)).toBeNull()
    })
  })

  describe('eviction', () => {
    it('evicts the oldest entries beyond the cap', () => {
      // Insertion order is age order; overflowing entries drop the oldest.
      for (let i = 0; i < 50001; i++) {
        setCachedDimensions(`/img/${i}.jpg`, 100, 1000, 1920, 1080)
      }

      expect(getCachedDimensions('/img/0.jpg', 100, 1000)).toBeNull()
      expect(getCachedDimensions('/img/50000.jpg', 100, 1000)).toEqual({ width: 1920, height: 1080 })
    })

    it('promotes entries on cache hit so LRU eviction keeps hot items', () => {
      for (let i = 0; i < 50000; i++) {
        setCachedDimensions(`/img/${i}.jpg`, 100, 1000, 1920, 1080)
      }
      // Accessing 0 promotes it ahead of 1.
      expect(getCachedDimensions('/img/0.jpg', 100, 1000)).toEqual({ width: 1920, height: 1080 })

      setCachedDimensions('/img/50000.jpg', 100, 1000, 1920, 1080)

      expect(getCachedDimensions('/img/0.jpg', 100, 1000)).toEqual({ width: 1920, height: 1080 })
      expect(getCachedDimensions('/img/1.jpg', 100, 1000)).toBeNull()
    })
  })

  describe('flush debounce', () => {
    it('uses trailing debounce so burst writes flush once after settling', async () => {
      vi.useFakeTimers()
      try {
        setCachedDimensions('/img/1.jpg', 100, 1000, 1920, 1080)
        await vi.advanceTimersByTimeAsync(1500)
        expect(mockFs.writeFile).not.toHaveBeenCalled()

        setCachedDimensions('/img/2.jpg', 100, 1000, 1920, 1080)
        await vi.advanceTimersByTimeAsync(1500)
        // Reset by the second write — still hasn't flushed.
        expect(mockFs.writeFile).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(500)
        expect(mockFs.writeFile).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('load merge', () => {
    it('never overwrites session-fresh entries with disk data when load finishes late', async () => {
      // The disk snapshot holds a STALE identity for the same path (size 90
      // vs the file's current 100). The session writes the correct entry
      // while the async load is still in flight.
      let resolveRead: (value: string) => void = () => {}
      mockFs.readFile.mockReturnValue(new Promise((resolve) => { resolveRead = resolve }) as never)
      const loadPromise = initMetadataCache()

      setCachedDimensions('/img/a.jpg', 100, 1000, 1920, 1080)
      resolveRead(JSON.stringify({ '/img/a.jpg': [90, 900, 640, 480] }))
      await loadPromise

      // Without the non-destructive merge, the stale disk entry would have
      // overwritten the fresh one — the correct dimensions lost until the
      // next scan re-read the header.
      expect(getCachedDimensions('/img/a.jpg', 100, 1000)).toEqual({ width: 1920, height: 1080 })
    })

    it('still loads disk entries for paths the session has not written', async () => {
      let resolveRead: (value: string) => void = () => {}
      mockFs.readFile.mockReturnValue(new Promise((resolve) => { resolveRead = resolve }) as never)
      const loadPromise = initMetadataCache()

      setCachedDimensions('/img/session.jpg', 100, 1000, 1920, 1080)
      resolveRead(JSON.stringify({ '/img/disk-only.jpg': [50, 500, 800, 600] }))
      await loadPromise

      expect(getCachedDimensions('/img/disk-only.jpg', 50, 500)).toEqual({ width: 800, height: 600 })
    })
  })
})
