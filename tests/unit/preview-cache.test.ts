import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import {
  PREVIEW_LONG_EDGE,
  cleanupPreviewCache,
  getPreviewCacheDir,
  getPreviewCacheKey,
  getPreviewJpeg,
  readCachedPreview,
  writeCachedPreview,
} from '../../electron/preview-cache.js'
import { getThumbnailCacheKey } from '../../electron/thumbnail-cache.js'
import { configureCacheRuntime, resetCacheRuntimeForTests } from '../../electron/cache-runtime.js'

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
const mockFallbackPreview = vi.fn(async (): Promise<Buffer | null> => null)

describe('preview cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCacheRuntimeForTests()
    configureCacheRuntime({
      getCacheRootDir: mockGetCacheRootDir,
      fallbackPreview: mockFallbackPreview,
    })
    mockGetCacheRootDir.mockReturnValue('/mock/userdata')
    mockFallbackPreview.mockResolvedValue(null)
    // The joint thumbnail derivation checks for an existing thumbnail with
    // fs.access; the default miss lets the transcode run.
    mockFs.access.mockRejectedValue(new Error('ENOENT'))
  })

  describe('getPreviewCacheKey', () => {
    it('is stable for the same file identity', () => {
      expect(getPreviewCacheKey('/img/a.jpg', 1000, 2048)).toBe(getPreviewCacheKey('/img/a.jpg', 1000, 2048))
    })

    it('stays on the v2 namespace while thumbnails moved to v3', () => {
      // The thumbnail size bump must not invalidate the preview cache, so the
      // preview key keeps its 'v2' digest and differs from the thumbnail's.
      expect(getPreviewCacheKey('/img/a.jpg', 1000, 2048)).not.toBe(getThumbnailCacheKey('/img/a.jpg', 1000, 2048))
    })

    it('changes when content identity changes but ignores output dimensions', () => {
      const base = getPreviewCacheKey('/img/a.jpg', 1000, 2048)
      expect(getPreviewCacheKey('/img/a.jpg', 1001, 2048)).not.toBe(base)
      expect(getPreviewCacheKey('/img/a.jpg', 1000, 2049)).not.toBe(base)
      expect(getPreviewCacheKey('/img/b.jpg', 1000, 2048)).not.toBe(base)
    })
  })

  describe('readCachedPreview / writeCachedPreview', () => {
    it('round-trips jpeg bytes through the previews dir', async () => {
      const jpeg = Buffer.from('jpeg-bytes')
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)
      mockFs.readFile.mockResolvedValue(jpeg)

      await writeCachedPreview('key123', jpeg)
      const tmpPath = vi.mocked(mockFs.writeFile).mock.calls[0][0] as string
      expect(tmpPath).toContain('key123.jpg.tmp-')
      expect(mockFs.rename).toHaveBeenCalledWith(tmpPath, path.join(getPreviewCacheDir(), 'key123.jpg'))

      await expect(readCachedPreview('key123')).resolves.toBe(jpeg)
    })

    it('never writes a zero-length payload', async () => {
      await writeCachedPreview('key123', Buffer.alloc(0))

      expect(mockFs.writeFile).not.toHaveBeenCalled()
      expect(mockFs.rename).not.toHaveBeenCalled()
    })

    it('returns null for a missing cache entry', async () => {
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))

      await expect(readCachedPreview('nope')).resolves.toBeNull()
    })

    it('treats a zero-length cache entry as a miss and clears it', async () => {
      mockFs.readFile.mockResolvedValue(Buffer.alloc(0))
      mockFs.unlink.mockResolvedValue(undefined)

      await expect(readCachedPreview('corrupt')).resolves.toBeNull()
      expect(mockFs.unlink).toHaveBeenCalledWith(path.join(getPreviewCacheDir(), 'corrupt.jpg'))
    })
  })

  describe('getPreviewJpeg', () => {
    it('serves from cache without decoding when present', async () => {
      const jpeg = Buffer.from('cached')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockResolvedValue(jpeg)

      const result = await getPreviewJpeg('/img/a.jpg')

      expect(result).toBe(jpeg)
      expect(mockFallbackPreview).not.toHaveBeenCalled()
    })

    it('generates a box-scaled preview and caches it on miss', async () => {
      const jpeg = Buffer.from('fresh')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockResolvedValue(jpeg)
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)

      const result = await getPreviewJpeg('/img/a.jpg')

      expect(result).toBe(jpeg)
      // The injected decoder receives the canonical long edge; box scaling
      // and the JPEG encoding live in the shell's nativeImage wrapper.
      expect(mockFallbackPreview).toHaveBeenCalledWith('/img/a.jpg', PREVIEW_LONG_EDGE)
    })

    it('returns null when the file cannot be stat-ed', async () => {
      mockFs.stat.mockRejectedValue(new Error('ENOENT'))

      await expect(getPreviewJpeg('/img/gone.jpg')).resolves.toBeNull()
    })

    it('returns null when the image cannot be decoded', async () => {
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockRejectedValue(new Error('undecodable'))

      await expect(getPreviewJpeg('/img/broken.tif')).resolves.toBeNull()
    })

    it('returns null for an empty rasterization result', async () => {
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockResolvedValue(null)

      await expect(getPreviewJpeg('/img/empty.svg')).resolves.toBeNull()
    })

    it('falls back to the injected decoder when the lazy sharp load rejects', async () => {
      const jpeg = Buffer.from('fallback-preview')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockResolvedValue(jpeg)
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const result = await getPreviewJpeg('/img/a.jpg', () => Promise.reject(new Error('load exploded')))

      expect(result).toBe(jpeg)
      expect(mockFallbackPreview).toHaveBeenCalledWith('/img/a.jpg', PREVIEW_LONG_EDGE)
      warnSpy.mockRestore()
    })

    it('writes the decoded fallback bytes through to the preview cache under its own namespaced key', async () => {
      const jpeg = Buffer.from('preview-bytes')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockResolvedValue(jpeg)
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)

      await getPreviewJpeg('/img/a.jpg')

      // The fallback decode is written through under the preview key, never
      // under the thumbnail key — that was the bug the v3 split fixes.
      await vi.waitFor(() => expect(mockFs.writeFile).toHaveBeenCalledTimes(1))
      const previewKey = getPreviewCacheKey('/img/a.jpg', 1000, 2048)
      const writtenPaths = mockFs.writeFile.mock.calls.map((call) => String(call[0]))
      expect(writtenPaths.some((p) => p.includes('previews') && p.includes(`${previewKey}.jpg.tmp-`))).toBe(true)
      expect(writtenPaths.some((p) => p.includes('thumbs') && p.includes(`${previewKey}.jpg.tmp-`))).toBe(false)
    })

    it('deduplicates concurrent generations using normalised paths', async () => {
      const jpeg = Buffer.from('shared-preview')
      let resolveDecode!: (value: Buffer | null) => void
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFs.mkdir.mockResolvedValue(undefined)
      mockFs.writeFile.mockResolvedValue(undefined)
      mockFs.rename.mockResolvedValue(undefined)
      mockFallbackPreview.mockReturnValue(
        new Promise<Buffer | null>((resolve) => {
          resolveDecode = resolve
        }),
      )

      const first = getPreviewJpeg('/img/Same.jpg')
      const second = getPreviewJpeg(process.platform === 'win32' ? '/img/same.jpg' : '/img/Same.jpg')
      await vi.waitFor(() => expect(mockFallbackPreview).toHaveBeenCalledTimes(1))

      resolveDecode(jpeg)

      const [r1, r2] = await Promise.all([first, second])
      expect(r1).toBe(jpeg)
      expect(r2).toBe(jpeg)
      expect(mockFallbackPreview).toHaveBeenCalledTimes(1)
    })

    it('computes the cache key from the supplied identity without stat-ing the original', async () => {
      const jpeg = Buffer.from('identity-cached')
      mockFs.readFile.mockResolvedValue(jpeg)

      const result = await getPreviewJpeg('/img/a.jpg', undefined, { mtimeMs: 1000, size: 2048 })

      expect(result).toBe(jpeg)
      // Valid identity in the URL: zero filesystem roundtrips on the original.
      expect(mockFs.stat).not.toHaveBeenCalled()
      const expectedKey = getPreviewCacheKey('/img/a.jpg', 1000, 2048)
      expect(mockFs.readFile).toHaveBeenCalledWith(path.join(getPreviewCacheDir(), `${expectedKey}.jpg`))
    })

    it('falls back to stat when the supplied identity is a sentinel', async () => {
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockResolvedValue(Buffer.from('cached'))

      await getPreviewJpeg('/img/a.jpg', undefined, { mtimeMs: 0, size: 0 })

      expect(mockFs.stat).toHaveBeenCalledWith('/img/a.jpg')
    })

    it('skips the thumbnail transcode when the thumbnail already exists for the identity', async () => {
      const { promises: realFs } = await vi.importActual<typeof import('node:fs')>('node:fs')
      const tempDir = await realFs.mkdtemp(path.join(os.tmpdir(), 'pb-preview-skip-'))
      const filePath = path.join(tempDir, 'skip-thumb.jpg')
      try {
        await sharp({
          create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 20, b: 30 } },
        })
          .jpeg()
          .toFile(filePath)

        const fileStat = await realFs.stat(filePath)
        mockFs.stat.mockResolvedValue(fileStat as never)
        mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
        mockFs.mkdir.mockResolvedValue(undefined)
        mockFs.writeFile.mockResolvedValue(undefined)
        mockFs.rename.mockResolvedValue(undefined)
        // The thumbnail for this identity is already on disk.
        mockFs.access.mockResolvedValue(undefined)

        const result = await getPreviewJpeg(filePath)

        expect(result).not.toBeNull()
        // The derivation is detached: wait for its existence check, then
        // confirm only the preview write happened — no thumbnail transcode.
        await vi.waitFor(() => expect(mockFs.access).toHaveBeenCalled())
        await vi.waitFor(() => expect(mockFs.writeFile).toHaveBeenCalledTimes(1))
        expect(String(mockFs.writeFile.mock.calls[0][0])).toContain('previews')
      } finally {
        await realFs.rm(tempDir, { recursive: true, force: true })
      }
    })

    it('still returns the preview when the cache write fails', async () => {
      const jpeg = Buffer.from('preview-bytes')
      mockFs.stat.mockResolvedValue({ mtimeMs: 1000, size: 2048 } as never)
      mockFs.readFile.mockRejectedValue(new Error('ENOENT'))
      mockFallbackPreview.mockResolvedValue(jpeg)
      mockFs.mkdir.mockRejectedValue(new Error('Permission denied'))
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      // A failed cache write must not sink the preview the user is waiting on.
      await expect(getPreviewJpeg('/img/a.jpg')).resolves.toBe(jpeg)

      consoleSpy.mockRestore()
    })

    it('rotates EXIF orientation 6 via sharp without upscaling and preserves ICC profile', async () => {
      const { promises: realFs } = await vi.importActual<typeof import('node:fs')>('node:fs')
      const tempDir = await realFs.mkdtemp(path.join(os.tmpdir(), 'pb-preview-sharp-'))
      const filePath = path.join(tempDir, 'orient6-p3.jpg')
      try {
        await sharp({
          create: { width: 400, height: 200, channels: 3, background: { r: 200, g: 50, b: 50 } },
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

        const result = await getPreviewJpeg(filePath)

        expect(result).not.toBeNull()
        expect(mockFallbackPreview).not.toHaveBeenCalled()
        expect(result!.includes(Buffer.from('ICC_PROFILE'))).toBe(true)

        const meta = await sharp(result!).metadata()
        expect(meta.width).toBe(200)
        expect(meta.height).toBe(400)
        expect(meta.width!).toBeLessThan(meta.height!)
        expect(meta.orientation).toBeUndefined()

        // Jointly derived thumbnail should also be portrait and ICC-tagged.
        await vi.waitFor(() => expect(mockFs.writeFile).toHaveBeenCalledTimes(2))
        const thumbWrite = mockFs.writeFile.mock.calls.find((call) => String(call[0]).includes('thumbs'))
        expect(thumbWrite).toBeDefined()
        const thumbBuf = thumbWrite![1] as Buffer
        const thumbMeta = await sharp(thumbBuf).metadata()
        expect(thumbMeta.width!).toBeLessThan(thumbMeta.height!)
        expect(thumbBuf.includes(Buffer.from('ICC_PROFILE'))).toBe(true)
      } finally {
        await realFs.rm(tempDir, { recursive: true, force: true })
      }
    })
  })

  describe('cleanupPreviewCache', () => {
    function mockCacheDir(files: Array<{ name: string; mtimeMs: number; size: number }>) {
      mockFs.readdir.mockResolvedValue(files.map((f) => f.name) as never)
      mockFs.stat.mockImplementation((entryPath: unknown) => {
        const name = String(entryPath).split(/[\\/]/).pop()
        const file = files.find((f) => f.name === name)
        return Promise.resolve({ mtimeMs: file?.mtimeMs ?? 0, size: file?.size ?? 0 } as never)
      })
      mockFs.unlink.mockResolvedValue(undefined)
    }

    it('does nothing when the cache directory does not exist', async () => {
      mockFs.readdir.mockRejectedValue(new Error('ENOENT'))

      await expect(cleanupPreviewCache(100)).resolves.toBeUndefined()
      expect(mockFs.unlink).not.toHaveBeenCalled()
    })

    it('keeps everything when total size is under the cap', async () => {
      mockCacheDir([
        { name: 'a.jpg', mtimeMs: 1000, size: 40 },
        { name: 'b.jpg', mtimeMs: 2000, size: 40 },
      ])

      await cleanupPreviewCache(100)

      expect(mockFs.unlink).not.toHaveBeenCalled()
    })

    it('evicts oldest entries first until the cache fits the budget', async () => {
      mockCacheDir([
        { name: 'oldest.jpg', mtimeMs: 1000, size: 40 },
        { name: 'middle.jpg', mtimeMs: 2000, size: 40 },
        { name: 'newest.jpg', mtimeMs: 3000, size: 40 },
      ])

      // Total is 120; budget 80 → exactly the oldest 40 bytes must go.
      await cleanupPreviewCache(80)

      const unlinked = mockFs.unlink.mock.calls.map((call) => String(call[0]))
      expect(unlinked).toHaveLength(1)
      expect(unlinked[0]).toContain('oldest.jpg')
    })

    it('evicts multiple entries when needed and stops as soon as it fits', async () => {
      mockCacheDir([
        { name: 'a.jpg', mtimeMs: 1000, size: 50 },
        { name: 'b.jpg', mtimeMs: 2000, size: 50 },
        { name: 'c.jpg', mtimeMs: 3000, size: 50 },
        { name: 'd.jpg', mtimeMs: 4000, size: 50 },
      ])

      // Total 200; budget 100 → two oldest must go, two newest survive.
      await cleanupPreviewCache(100)

      const unlinked = mockFs.unlink.mock.calls.map((call) => String(call[0]))
      expect(unlinked).toHaveLength(2)
      expect(unlinked[0]).toContain('a.jpg')
      expect(unlinked[1]).toContain('b.jpg')
    })

    it('tolerates entries that vanish during scanning', async () => {
      mockFs.readdir.mockResolvedValue(['ghost.jpg', 'real.jpg'] as never)
      mockFs.stat.mockImplementation((entryPath: unknown) => {
        if (String(entryPath).includes('ghost')) {
          return Promise.reject(new Error('ENOENT'))
        }
        return Promise.resolve({ mtimeMs: 1000, size: 10 } as never)
      })

      await expect(cleanupPreviewCache(100)).resolves.toBeUndefined()
      expect(mockFs.unlink).not.toHaveBeenCalled()
    })
  })
})
