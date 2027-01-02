import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import path from 'node:path'
import sharp from 'sharp'
import {
  getThumbnailCacheDir,
  getThumbnailCacheKey,
  getSharp,
  hasThumbnailByIdentity,
  readCachedThumbnail,
  writeCachedThumbnail,
  cleanupThumbnailCache,
  getThumbnailJpeg,
  THUMBNAIL_CANONICAL_WIDTH,
  THUMBNAIL_CANONICAL_HEIGHT,
} from '../../electron/thumbnail-cache.js'
import { configureCacheRuntime, resetCacheRuntimeForTests } from '../../electron/cache-runtime.js'
import { normaliseCachePath } from '../../electron/utils.js'

// The shared cache core has zero Electron runtime dependency: the cache root
// and the nativeImage fallback decoder are injected through
// configureCacheRuntime instead of mocking 'electron'.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const promises = {
    stat: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    rename: vi.fn(),
    mkdir: vi.fn(),
    readdir: vi.fn(),
    unlink: vi.fn(),
    access: vi.fn(),
  }
  return {
    ...actual,
    promises,
    default: { ...actual, promises },
  }
})

const mockFs = vi.mocked(fs)
const mockGetCacheRootDir = vi.fn(() => '/mock/userdata')
const mockFallbackThumbnail = vi.fn(async (): Promise<Buffer | null> => null)

describe('Thumbnail Cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCacheRuntimeForTests()
    configureCacheRuntime({
      getCacheRootDir: mockGetCacheRootDir,
      fallbackThumbnail: mockFallbackThumbnail,
    })
    mockGetCacheRootDir.mockReturnValue('/mock/userdata')
    mockFallbackThumbnail.mockResolvedValue(null)
  })

  // Ordered first on purpose: the getSharp-level tests below must run before
  // any real sharp load populates the module-level cache.
  describe('lazy sharp loading', () => {
    it('rejects cleanly when the dynamic import fails and does not cache the failure', async () => {
      const error = new Error('libvips DLL missing')
      await expect(getSharp(() => Promise.reject(error))).rejects.toBe(error)

      // The failure was not memoised — the next call loads for real.
      const sharpFactory = await getSharp()
      expect(typeof sharpFactory).toBe('function')
    })

    it('caches the loaded module and shares one instance between callers', async () => {
      const first = await getSharp()
      const second = await getSharp()
      expect(first).toBe(second)
    })
  })

  describe('getThumbnailCacheDir', () => {
    it('returns the thumbs directory under the configured cache root', () => {
      expect(getThumbnailCacheDir()).toBe(path.join('/mock/userdata', 'thumbs'))
      expect(mockGetCacheRootDir).toHaveBeenCalled()
    })
  })

  describe('getThumbnailCacheKey', () => {
    it('generates consistent cache keys for same inputs', () => {
      const key1 = getThumbnailCacheKey('/path/to/image.jpg', 1234567890, 1024)
      const key2 = getThumbnailCacheKey('/path/to/image.jpg', 1234567890, 1024)
      expect(key1).toBe(key2)
    })

    it('generates a 64-character hex digest', () => {
      const key = getThumbnailCacheKey('/path/to/image.jpg', 1234567890, 1024)
      expect(key).toMatch(/^[0-9a-f]{64}$/)
    })

    it('generates different cache keys for different content identity', () => {
      const base = getThumbnailCacheKey('/path/to/image.jpg', 1234567890, 1024)
      expect(getThumbnailCacheKey('/path/to/other.jpg', 1234567890, 1024)).not.toBe(base)
      expect(getThumbnailCacheKey('/path/to/image.jpg', 999, 1024)).not.toBe(base)
      expect(getThumbnailCacheKey('/path/to/image.jpg', 1234567890, 2048)).not.toBe(base)
    })
  })

  describe('canonical thumbnail size', () => {
    it('is 320x240 — sharp enough for the 260px grid tile on HiDPI displays', () => {
      expect(THUMBNAIL_CANONICAL_WIDTH).toBe(320)
      expect(THUMBNAIL_CANONICAL_HEIGHT).toBe(240)
    })

    it('keys thumbnails under the v3 namespace so the size bump regenerates them', () => {
      const filePath = '/path/to/image.jpg'
      const v3 = crypto
        .createHash('sha256')
        .update(`v3|${normaliseCachePath(filePath)}|1234567890|1024`)
        .digest('hex')
      const v2 = crypto
        .createHash('sha256')
        .update(`v2|${normaliseCachePath(filePath)}|1234567890|1024`)
        .digest('hex')
      expect(getThumbnailCacheKey(filePath, 1234567890, 1024)).toBe(v3)
      // Distinct from the preview namespace: the 4 GB v2 preview cache is
      // never invalidated by the thumbnail size change.
      expect(v3).not.toBe(v2)
    })
  })

  describe('readCachedThumbnail', () => {
    it('returns the JPEG buffer when the cache file exists', async () => {
      const jpeg = Buffer.from('fake-image-data')
      mockFs.readFile.mockResolvedValue(jpeg)

      const result = await readCachedThumbnail('abc123')

      expect(result).toBe(jpeg)
      expect(mockFs.readFile).toHaveBeenCalledWith(
        path.join(getThumbnailCacheDir(), 'abc123.jpg')
      )
    })

    it('returns null when the cache file does not exist', async () => {
      mockFs.readFile.mockRejectedValue(new Error('File not found'))

      const result = await readCachedThumbnail('nonexistent')

      expect(result).toBeNull()
    })

    it('treats a zero-length cache entry as a miss and clears it', async () => {
      mockFs.readFile.mockResolvedValue(Buffer.alloc(0))
      mockFs.unlink.mockResolvedValue(undefined)

      const result = await readCachedThumbnail('corrupt-entry')

      expect(result).toBeNull()
      expect(mockFs.unlink).toHaveBeenCalledWith(
        path.join(getThumbnailCacheDir(), 'corrupt-entry.jpg')
      )
    })
  })

  describe('writeCachedThumbnail', () => {
    it('writes the JPEG buffer atomically: temp file then rename into place', async () => {
      const jpeg = Buffer.from('fake-image-data')
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)

      await writeCachedThumbnail('abc123', jpeg)

      const finalPath = path.join(getThumbnailCacheDir(), 'abc123.jpg')
      expect(mockFs.mkdir).toHaveBeenCalledWith(getThumbnailCacheDir(), { recursive: true })
      const tmpPath = vi.mocked(mockFs.writeFile).mock.calls[0][0] as string
      expect(tmpPath).toMatch(/abc123\.jpg\.tmp-[0-9a-f]{12}$/)
      expect(mockFs.writeFile).toHaveBeenCalledWith(tmpPath, jpeg)
      expect(mockFs.rename).toHaveBeenCalledWith(tmpPath, finalPath)
    })

    it('never writes a zero-length payload', async () => {
      await writeCachedThumbnail('abc123', Buffer.alloc(0))

      expect(mockFs.writeFile).not.toHaveBeenCalled()
      expect(mockFs.rename).not.toHaveBeenCalled()
    })

    it('handles write errors gracefully and retries mkdir after failure', async () => {
      mockGetCacheRootDir.mockReturnValue('/mock/userdata-fail')
      mockFs.mkdir.mockRejectedValueOnce(new Error('Permission denied'))
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await expect(writeCachedThumbnail('abc123', Buffer.from('x'))).resolves.toBeUndefined()
      expect(mockFs.writeFile).not.toHaveBeenCalled()

      // Failed mkdir must not be memoized — next write retries and succeeds.
      mockFs.mkdir.mockResolvedValueOnce(undefined)
      await writeCachedThumbnail('abc123', Buffer.from('x'))
      expect(mockFs.mkdir).toHaveBeenCalledTimes(2)
      expect(mockFs.writeFile).toHaveBeenCalledTimes(1)

      consoleSpy.mockRestore()
    })
  })

  describe('getThumbnailJpeg', () => {
    it('returns the cached JPEG buffer without generating a thumbnail on cache hit', async () => {
      const jpeg = Buffer.from('cached-jpeg')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockResolvedValue(jpeg)

      const result = await getThumbnailJpeg('/img/photo.jpg')

      expect(result).toBe(jpeg)
      expect(mockFallbackThumbnail).not.toHaveBeenCalled()
      expect(mockFs.writeFile).not.toHaveBeenCalled()
    })

    it('generates at canonical size, caches and returns the JPEG buffer on cache miss', async () => {
      const jpeg = Buffer.from('fresh-jpeg')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackThumbnail.mockResolvedValue(jpeg)
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)

      const result = await getThumbnailJpeg('/img/photo.jpg')

      expect(result).toBe(jpeg)
      // The injected decoder receives the canonical thumbnail box; the JPEG
      // encoding itself lives in the shell's nativeImage wrapper.
      expect(mockFallbackThumbnail).toHaveBeenCalledWith('/img/photo.jpg', THUMBNAIL_CANONICAL_WIDTH, THUMBNAIL_CANONICAL_HEIGHT)

      const expectedKey = getThumbnailCacheKey('/img/photo.jpg', 1234567890, 1024)
      const finalPath = path.join(getThumbnailCacheDir(), `${expectedKey}.jpg`)
      // The cache write is fire-and-forget inside getThumbnailJpeg — wait for
      // it to reach the rename before asserting.
      await vi.waitFor(() => expect(mockFs.rename).toHaveBeenCalled())
      const tmpPath = vi.mocked(mockFs.writeFile).mock.calls[0][0] as string
      expect(tmpPath).toContain(`${expectedKey}.jpg.tmp-`)
      expect(mockFs.rename).toHaveBeenCalledWith(tmpPath, finalPath)
    })

    it('throws rather than caching when the thumbnail decodes empty', async () => {
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackThumbnail.mockResolvedValue(null)

      await expect(getThumbnailJpeg('/img/broken.jpg')).rejects.toThrow(
        'Could not decode thumbnail for /img/broken.jpg',
      )
      expect(mockFs.writeFile).not.toHaveBeenCalled()
    })

    it('deduplicates concurrent requests for the same thumbnail', async () => {
      const jpeg = Buffer.from('dedup-jpeg')
      let resolveDecode!: (value: Buffer | null) => void
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)
      mockFallbackThumbnail.mockReturnValue(
        new Promise<Buffer | null>((resolve) => {
          resolveDecode = resolve
        }),
      )

      const first = getThumbnailJpeg('/img/Dedup.jpg')
      const second = getThumbnailJpeg(process.platform === 'win32' ? '/img/dedup.jpg' : '/img/Dedup.jpg')
      await vi.waitFor(() => expect(mockFallbackThumbnail).toHaveBeenCalledTimes(1))

      resolveDecode(jpeg)
      const [r1, r2] = await Promise.all([first, second])

      expect(r1).toBe(jpeg)
      expect(r2).toBe(jpeg)
      expect(mockFallbackThumbnail).toHaveBeenCalledTimes(1)
    })

    it('rotates EXIF orientation 6 via sharp without upscaling and preserves ICC profile', async () => {
      const { promises: realFs } = await vi.importActual<typeof import('node:fs')>('node:fs')
      const tempDir = await realFs.mkdtemp(path.join(os.tmpdir(), 'pb-thumb-sharp-'))
      const filePath = path.join(tempDir, 'orient6-p3.jpg')
      try {
        await sharp({
          create: { width: 400, height: 200, channels: 3, background: { r: 30, g: 180, b: 90 } },
        })
          .jpeg()
          .withMetadata({ orientation: 6, icc: 'p3' })
          .toFile(filePath)

        const fileStat = await realFs.stat(filePath)
        mockFs.stat.mockResolvedValue(fileStat as never)
        mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
        mockFs.mkdir.mockResolvedValue(undefined)
        mockFs.writeFile.mockResolvedValue(undefined)
        mockFs.rename.mockResolvedValue(undefined)

        const result = await getThumbnailJpeg(filePath)

        expect(mockFallbackThumbnail).not.toHaveBeenCalled()
        expect(result.includes(Buffer.from('ICC_PROFILE'))).toBe(true)

        const meta = await sharp(result).metadata()
        expect(meta.width!).toBeLessThan(meta.height!)
        expect(meta.width!).toBeLessThanOrEqual(THUMBNAIL_CANONICAL_WIDTH)
        expect(meta.height!).toBeLessThanOrEqual(THUMBNAIL_CANONICAL_HEIGHT)
        expect(meta.orientation).toBeUndefined()
      } finally {
        await realFs.rm(tempDir, { recursive: true, force: true })
      }
    })

    it('computes the cache key from the supplied identity without stat-ing the original', async () => {
      const jpeg = Buffer.from('identity-jpeg')
      mockFs.readFile.mockResolvedValue(jpeg)

      const result = await getThumbnailJpeg('/img/photo.jpg', getSharp, { mtimeMs: 1234567890, size: 1024 })

      expect(result).toBe(jpeg)
      // Valid identity in the URL: zero filesystem roundtrips on the original.
      expect(mockFs.stat).not.toHaveBeenCalled()
      const expectedKey = getThumbnailCacheKey('/img/photo.jpg', 1234567890, 1024)
      expect(mockFs.readFile).toHaveBeenCalledWith(path.join(getThumbnailCacheDir(), `${expectedKey}.jpg`))
    })

    it('falls back to stat when the supplied identity is a sentinel', async () => {
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockResolvedValue(Buffer.from('x'))

      await getThumbnailJpeg('/img/photo.jpg', getSharp, { mtimeMs: 0, size: 0 })

      expect(mockFs.stat).toHaveBeenCalledWith('/img/photo.jpg')
    })
  })

  describe('hasThumbnailByIdentity', () => {
    it('reports true when the identity-keyed cache file exists', async () => {
      mockFs.access.mockResolvedValue(undefined)

      await expect(hasThumbnailByIdentity('/img/a.jpg', 1000, 2048)).resolves.toBe(true)
      expect(mockFs.access).toHaveBeenCalledWith(
        path.join(getThumbnailCacheDir(), `${getThumbnailCacheKey('/img/a.jpg', 1000, 2048)}.jpg`)
      )
    })

    it('reports false when the identity-keyed cache file is missing', async () => {
      mockFs.access.mockRejectedValue(new Error('ENOENT'))

      await expect(hasThumbnailByIdentity('/img/a.jpg', 1000, 2048)).resolves.toBe(false)
    })
  })

  describe('cleanupThumbnailCache', () => {
    it('deletes cache files older than max age', async () => {
      const now = Date.now()
      const oldFile = 'old-cache.jpg'
      const newFile = 'new-cache.jpg'

      mockFs.readdir.mockResolvedValue([oldFile, newFile] as never)
      mockFs.stat
        .mockResolvedValueOnce({ mtimeMs: now - (31 * 24 * 60 * 60 * 1000) } as never) // 31 days old
        .mockResolvedValueOnce({ mtimeMs: now - (1 * 24 * 60 * 60 * 1000) } as never)  // 1 day old
      mockFs.unlink.mockResolvedValue(undefined)

      await cleanupThumbnailCache(30)

      expect(mockFs.unlink).toHaveBeenCalledTimes(1)
      expect(mockFs.unlink).toHaveBeenCalledWith(path.join(getThumbnailCacheDir(), oldFile))
    })

    it('keeps files within max age', async () => {
      mockFs.readdir.mockResolvedValue(['recent.jpg'] as never)
      mockFs.stat.mockResolvedValue({ mtimeMs: Date.now() } as never)

      await cleanupThumbnailCache(30)

      expect(mockFs.unlink).not.toHaveBeenCalled()
    })

    it('handles missing cache directory gracefully', async () => {
      mockFs.readdir.mockRejectedValue(new Error('Directory not found'))

      await expect(cleanupThumbnailCache()).resolves.toBeUndefined()
      expect(mockFs.unlink).not.toHaveBeenCalled()
    })

    it('survives entries that vanish between readdir and stat or unlink', async () => {
      const now = Date.now()
      mockFs.readdir.mockResolvedValue(['ghost.jpg', 'stale.jpg', 'fresh.jpg'] as never)
      mockFs.stat.mockImplementation((entryPath: unknown) => {
        const name = String(entryPath).split(/[\\/]/).pop()
        if (name === 'ghost.jpg') {
          return Promise.reject(new Error('ENOENT'))
        }
        if (name === 'stale.jpg') {
          return Promise.resolve({ mtimeMs: now - 40 * 24 * 60 * 60 * 1000, size: 10 } as never)
        }
        return Promise.resolve({ mtimeMs: now, size: 10 } as never)
      })
      // stale.jpg's unlink also fails — it vanished before the pass reached it.
      mockFs.unlink.mockRejectedValue(new Error('ENOENT'))

      // One missing file must never abort the whole eviction pass.
      await expect(cleanupThumbnailCache(30)).resolves.toBeUndefined()
      expect(mockFs.unlink).toHaveBeenCalledTimes(1)
      expect(String(mockFs.unlink.mock.calls[0][0])).toContain('stale.jpg')
    })

    it('evicts oldest entries when the cache exceeds the byte cap', async () => {
      const now = Date.now()
      mockFs.readdir.mockResolvedValue(['a.jpg', 'b.jpg', 'c.jpg'] as never)
      mockFs.stat.mockImplementation((entryPath: unknown) => {
        const name = String(entryPath).split(/[\\/]/).pop()
        if (name === 'a.jpg') {
          return Promise.resolve({ mtimeMs: now - 3000, size: 60 } as never)
        }
        if (name === 'b.jpg') {
          return Promise.resolve({ mtimeMs: now - 2000, size: 60 } as never)
        }
        return Promise.resolve({ mtimeMs: now - 1000, size: 60 } as never)
      })
      mockFs.unlink.mockResolvedValue(undefined)

      // All entries are young by age; total 180 > cap 120 → the oldest goes.
      await cleanupThumbnailCache(30, 120)

      const unlinked = mockFs.unlink.mock.calls.map((call) => String(call[0]))
      expect(unlinked).toHaveLength(1)
      expect(unlinked[0]).toContain('a.jpg')
    })
  })

  // Runs last on purpose: the fallback path fire-and-forgets a cache write,
  // and disk-cache memoises the first successful mkdir per directory — any
  // earlier write would hide the mkdir call the atomic-write test asserts.
  describe('lazy sharp fallback', () => {
    it('falls back to the injected decoder when the lazy sharp load rejects', async () => {
      const jpeg = Buffer.from('fallback-jpeg')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1234567890, size: 1024 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackThumbnail.mockResolvedValue(jpeg)
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const result = await getThumbnailJpeg('/img/photo.jpg', () => Promise.reject(new Error('load exploded')))

      expect(result).toBe(jpeg)
      expect(mockFallbackThumbnail).toHaveBeenCalledWith('/img/photo.jpg', THUMBNAIL_CANONICAL_WIDTH, THUMBNAIL_CANONICAL_HEIGHT)
      warnSpy.mockRestore()
    })
  })
})
