import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getCacheRuntime, getCacheRootDir } from './cache-runtime.js'
import { getContentCacheKey, readCachedFile, writeCachedFile } from './disk-cache.js'
import { mapWithConcurrency, normaliseCachePath } from './utils.js'

// Lazy sharp loader. sharp's native libvips stack is the single biggest
// main-process startup cost (~18 MB DLL plus bindings), and nothing needs it
// until the first thumbnail/preview decode or clipboard copy — so the module
// is dynamically imported on first use and the resolved factory cached. A
// failed load is deliberately not memoised: a transient failure (locked DLL,
// antivirus scan) must not poison every later decode, so the next request
// retries. `loader` is a test seam for the rejection path.
export type SharpModule = typeof import('sharp')
export type SharpFactory = SharpModule['default']
export type SharpLoader = () => Promise<SharpFactory>

let cachedSharp: SharpFactory | null = null
let pendingSharp: Promise<SharpFactory> | null = null
let sharpOptionsApplied = false

// sharp's resource budget is process-global, so it is applied exactly once at
// load time — and only when the shell configured one (the headless server
// passes --concurrency / cache bounds; the desktop app leaves it unset and
// keeps sharp's defaults). Applying after the first decode has begun would
// miss the decodes that matter, hence the one-shot flag.
function applySharpOptions(sharp: SharpFactory): void {
  if (sharpOptionsApplied) {
    return
  }
  const options = getCacheRuntime().sharpOptions
  if (!options) {
    return
  }
  if (typeof options.concurrency === 'number') {
    sharp.concurrency(options.concurrency)
  }
  if (typeof options.cacheMemoryMb === 'number' || typeof options.cacheItems === 'number') {
    sharp.cache({ memory: options.cacheMemoryMb, items: options.cacheItems })
  }
  sharpOptionsApplied = true
}

export function getSharp(loader: SharpLoader = async () => (await import('sharp')).default): Promise<SharpFactory> {
  if (cachedSharp) {
    return Promise.resolve(cachedSharp)
  }
  if (!pendingSharp) {
    pendingSharp = loader().then(
      (sharp) => {
        cachedSharp = sharp
        pendingSharp = null
        applySharpOptions(sharp)
        return sharp
      },
      (error: unknown) => {
        pendingSharp = null
        throw error
      },
    )
  }
  return pendingSharp
}

// Thumbnails are generated at one canonical size regardless of the size
// selected in the UI: the browser scales them down losslessly, and a single
// cache entry per file means switching thumbnail size never regenerates the
// entire cache. Canonical is the largest UI size so downscaling always has
// enough pixels — 320x240 covers the 260px grid tile on a 1.5x–2x display
// and the 190px/260px contact-sheet densities without ever upscaling.
export const THUMBNAIL_CANONICAL_WIDTH = 320
export const THUMBNAIL_CANONICAL_HEIGHT = 240

// Concurrent requests for the same thumbnail share one decode instead of
// generating twice.
const inflightThumbnails = new Map<string, Promise<Buffer>>()

// Scan-observed content identity (mtime + size) carried through from the
// request URL. When both values are positive the cache key can be computed
// without stat-ing the original — a full RTT saved on network drives.
export interface FileIdentity {
  mtimeMs: number
  size: number
}

// Strict identity validation: NaN and Infinity (e.g. a malformed
// ?v=Infinity&sz=Infinity URL) must never reach a cache key.
function hasValidIdentity(identity?: FileIdentity): identity is FileIdentity {
  return (
    identity !== undefined &&
    Number.isFinite(identity.mtimeMs) &&
    identity.mtimeMs > 0 &&
    Number.isFinite(identity.size) &&
    identity.size > 0
  )
}

// Returns the JPEG bytes for a thumbnail of `filePath`, reading from the
// on-disk cache when possible and writing through on a miss.
export function getThumbnailJpeg(
  filePath: string,
  loadSharp: SharpLoader = getSharp,
  identity?: FileIdentity,
): Promise<Buffer> {
  const normalized = normaliseCachePath(filePath)
  // Key by the full content identity when one is supplied, so version A
  // in-flight never serves stale bytes for version B of the same path.
  const key = hasValidIdentity(identity)
    ? `${normalized}|${identity.mtimeMs}|${identity.size}`
    : normalized
  const inflight = inflightThumbnails.get(key)
  if (inflight) {
    return inflight
  }
  const generation = generateThumbnailJpeg(filePath, loadSharp, identity).finally(() => {
    inflightThumbnails.delete(key)
  })
  inflightThumbnails.set(key, generation)
  return generation
}

// True while a thumbnail generation for this path (and, when an identity is
// given, that exact content identity) is in flight. The preview cache uses it
// to skip a joint derivation that would race the running generation.
export function isThumbnailInflight(filePath: string, identity?: FileIdentity): boolean {
  const normalized = normaliseCachePath(filePath)
  if (hasValidIdentity(identity)) {
    return inflightThumbnails.has(`${normalized}|${identity.mtimeMs}|${identity.size}`)
  }
  for (const key of inflightThumbnails.keys()) {
    if (key === normalized || key.startsWith(`${normalized}|`)) {
      return true
    }
  }
  return false
}

async function generateThumbnailJpeg(filePath: string, loadSharp: SharpLoader, identity?: FileIdentity): Promise<Buffer> {
  let cacheKey: string
  if (hasValidIdentity(identity)) {
    // The URL identity is a hint: probe its cache entry first so a hit needs
    // no filesystem access to the original at all.
    cacheKey = getThumbnailCacheKey(filePath, identity.mtimeMs, identity.size)
    const cached = await readCachedThumbnail(cacheKey)
    if (cached) {
      return cached
    }
  }
  // Miss (or no usable identity): stat the original — the disk cache key must
  // always match the exact bytes about to be decoded, and a miss already opens
  // and reads the file, so the stat adds no extra roundtrip.
  const stats = await fs.stat(filePath)
  cacheKey = getThumbnailCacheKey(filePath, stats.mtimeMs, stats.size)
  const cached = await readCachedThumbnail(cacheKey)
  if (cached) {
    return cached
  }

  try {
    const sharp = await loadSharp()
    const jpeg = await sharp(filePath)
      .rotate()
      .resize(THUMBNAIL_CANONICAL_WIDTH, THUMBNAIL_CANONICAL_HEIGHT, { fit: 'inside', withoutEnlargement: true })
      .keepIccProfile()
      .jpeg({ quality: 80 })
      .toBuffer()
    if (jpeg.length > 0) {
      void writeCachedThumbnail(cacheKey, jpeg)
      return jpeg
    }
  } catch (error) {
    // Fall back to the injected native decoder for formats libvips cannot
    // decode (e.g. BMP) or mocked paths in unit tests. Log unexpected fallbacks
    // so a broken sharp/asarUnpack load in a packaged build never degrades
    // orientation & ICC silently.
    if (path.extname(filePath).toLowerCase() !== '.bmp') {
      console.warn('sharp thumbnail decode failed, falling back to nativeImage:', filePath, error)
    }
  }

  // The desktop shell injects a nativeImage-backed decoder; headless Node
  // leaves it unset. An undecodable file (null or empty buffer) must not be
  // cached — that would permanently poison the entry for this content
  // identity — so it throws cleanly and the HTTP layer decides whether to
  // stream the original bytes or 404.
  const fallback = getCacheRuntime().fallbackThumbnail
  if (fallback) {
    const jpeg = await fallback(filePath, THUMBNAIL_CANONICAL_WIDTH, THUMBNAIL_CANONICAL_HEIGHT)
    if (jpeg && jpeg.length > 0) {
      void writeCachedThumbnail(cacheKey, jpeg)
      return jpeg
    }
  }
  throw new Error(`Could not decode thumbnail for ${filePath}`)
}

// Cache read keyed by scan-observed content identity (mtime + size carried in
// the request URL): zero filesystem roundtrips on the original — on network
// drives a full RTT saved per thumbnail served.
export function readThumbnailByIdentity(filePath: string, mtime: number, size: number): Promise<Buffer | null> {
  return readCachedThumbnail(getThumbnailCacheKey(filePath, mtime, size))
}

export function getThumbnailCacheDir() {
  return path.join(getCacheRootDir(), 'thumbs')
}

// Thumbnails are keyed under their own 'v3' namespace, separate from the
// 'v2' preview keys: bumping the canonical size regenerates stale 192x144
// thumbnails on demand while leaving the preview cache completely intact.
export function getThumbnailCacheKey(filePath: string, mtime: number, size: number) {
  return getContentCacheKey(filePath, mtime, size, 'v3')
}

export function readCachedThumbnail(cacheKey: string): Promise<Buffer | null> {
  return readCachedFile(getThumbnailCacheDir(), cacheKey)
}

export function writeCachedThumbnail(cacheKey: string, jpeg: Buffer): Promise<void> {
  return writeCachedFile(getThumbnailCacheDir(), cacheKey, jpeg, 'thumbnail')
}

// Existence check without reading the bytes — the preview cache's joint
// generation uses it to skip transcoding a thumbnail that is already on disk
// for this content identity.
export async function hasThumbnailByIdentity(filePath: string, mtimeMs: number, size: number): Promise<boolean> {
  try {
    await fs.access(path.join(getThumbnailCacheDir(), `${getThumbnailCacheKey(filePath, mtimeMs, size)}.jpg`))
    return true
  } catch {
    return false
  }
}

// Thumbnails are small (~15 KB) but numerous: the 30-day age rule plus a hard
// 512 MB LRU cap keeps a long idle period from letting the cache grow without
// bound between cleanup runs.
export const THUMBNAIL_CACHE_MAX_BYTES = 512 * 1024 * 1024

export async function cleanupThumbnailCache(maxAgeDays = 30, maxBytes = THUMBNAIL_CACHE_MAX_BYTES): Promise<void> {
  try {
    const cacheDir = getThumbnailCacheDir()
    const entries = await fs.readdir(cacheDir)
    const now = Date.now()
    const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000

    // Bounded concurrency: an unbounded Promise.all over tens of thousands of
    // entries exhausts the libuv threadpool on Windows and surfaces as EMFILE
    // inside the swallow below. Per-entry try/catch: one vanished file (a
    // .tmp from an interrupted write, or an entry deleted between readdir and
    // stat/unlink) must never abort the whole eviction pass.
    const statResults = await mapWithConcurrency(entries, 32, async (entry) => {
      const entryPath = path.join(cacheDir, entry)
      try {
        const stats = await fs.stat(entryPath)
        if (now - stats.mtimeMs > maxAgeMs) {
          await fs.unlink(entryPath)
          return null
        }
        return { path: entryPath, mtimeMs: stats.mtimeMs, size: stats.size }
      } catch {
        // Entry vanished or is unreadable — skip it.
        return null
      }
    })

    const survivors: Array<{ path: string; mtimeMs: number; size: number }> = []
    let totalBytes = 0
    for (const file of statResults) {
      if (file) {
        survivors.push(file)
        totalBytes += file.size || 0
      }
    }

    if (totalBytes <= maxBytes) {
      return
    }

    // Over the byte cap: evict oldest-first until the cache fits, the same
    // LRU rule the preview cache uses. Collect first, then unlink with bounded
    // concurrency — a serial loop over thousands of victims stalls cleanup.
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const toDelete: Array<{ path: string; size: number }> = []
    for (const file of survivors) {
      if (totalBytes <= maxBytes) {
        break
      }
      toDelete.push(file)
      totalBytes -= file.size || 0
    }

    await mapWithConcurrency(toDelete, 32, async (file) => {
      try {
        await fs.unlink(file.path)
      } catch {
        // Already gone — fine.
      }
    })
  } catch {
    // Cache directory may not exist yet; ignore errors
  }
}
