import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getCacheRuntime, getCacheRootDir } from './cache-runtime.js'
import { getContentCacheKey, readCachedFile, writeCachedFile } from './disk-cache.js'
import { mapWithConcurrency, normaliseCachePath } from './utils.js'
import {
  getSharp,
  isThumbnailInflight,
  getThumbnailCacheKey,
  hasThumbnailByIdentity,
  type SharpLoader,
  type SharpFactory,
  THUMBNAIL_CANONICAL_HEIGHT,
  THUMBNAIL_CANONICAL_WIDTH,
  writeCachedThumbnail,
  type FileIdentity,
} from './thumbnail-cache.js'

// Screen-size preview cache: JPEGs scaled so the long edge is PREVIEW_LONG_EDGE.
// Decode cost scales with pixels — a ~6MP preview decodes ~6x faster than a
// 24MP original and its bitmap is small enough that Chromium's cache can hold
// dozens of them, which is what makes flipping through an album instant.
// Fit-mode browsing never needs more pixels than the viewport; the original is
// only required for actual-size/custom-zoom inspection (see shouldUseOriginal).
export const PREVIEW_LONG_EDGE = 2560
// Exported so the desktop shell's injected fallbackPreview encoder uses the
// exact same quality as the sharp path.
export const PREVIEW_JPEG_QUALITY = 85

export function getPreviewCacheDir(): string {
  return path.join(getCacheRootDir(), 'previews')
}

// Keyed by identity of file content only — the output size is canonical,
// so unlike thumbnails there is one cache entry per file, ever. Stays on the
// 'v2' namespace: the thumbnail size bump must not invalidate these.
export function getPreviewCacheKey(filePath: string, mtime: number, size: number): string {
  return getContentCacheKey(filePath, mtime, size)
}

export function readCachedPreview(cacheKey: string): Promise<Buffer | null> {
  return readCachedFile(getPreviewCacheDir(), cacheKey)
}

export function writeCachedPreview(cacheKey: string, jpeg: Buffer): Promise<void> {
  return writeCachedFile(getPreviewCacheDir(), cacheKey, jpeg, 'preview')
}

// Unlike thumbnails (small, ~15KB), previews run ~800KB each — an unbounded
// cache would consume tens of gigabytes on a large library. Eviction is
// size-capped LRU by file mtime: entries are only ever read when valid for
// the current file content, so recency of the cache file write is a good
// enough proxy for usefulness, and a full rescan regenerates anything lost.
export const PREVIEW_CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024

export async function cleanupPreviewCache(maxBytes = PREVIEW_CACHE_MAX_BYTES): Promise<void> {
  let entries: string[]
  const cacheDir = getPreviewCacheDir()
  try {
    entries = await fs.readdir(cacheDir)
  } catch {
    return // Cache directory may not exist yet.
  }

  const statResults = await mapWithConcurrency(entries, 32, async (entry) => {
    try {
      const entryPath = path.join(cacheDir, entry)
      const stats = await fs.stat(entryPath)
      return { path: entryPath, mtimeMs: stats.mtimeMs, size: stats.size }
    } catch {
      // Entry vanished or is unreadable — skip it.
      return null
    }
  })

  const files: Array<{ path: string; mtimeMs: number; size: number }> = []
  let totalBytes = 0
  for (const file of statResults) {
    if (file) {
      files.push(file)
      totalBytes += file.size
    }
  }

  if (totalBytes <= maxBytes) {
    return
  }

  // Oldest first: evict until the cache fits the budget.
  files.sort((a, b) => a.mtimeMs - b.mtimeMs)
  const toDelete: Array<{ path: string; mtimeMs: number; size: number }> = []
  for (const file of files) {
    if (totalBytes <= maxBytes) {
      break
    }
    toDelete.push(file)
    totalBytes -= file.size
  }

  await mapWithConcurrency(toDelete, 32, async (file) => {
    try {
      await fs.unlink(file.path)
    } catch {
      // Already gone — fine.
    }
  })
}

// Cache read keyed by scan-observed content identity rather than live file
// state: zero filesystem roundtrips on the original, which on network drives
// is a full RTT saved per image displayed, prefetched, or warmed. The identity
// comes from the URL the renderer built from its scan data, so a file changed
// since the scan simply misses and falls through to the stat-based path.
export function readPreviewByIdentity(filePath: string, mtime: number, size: number): Promise<Buffer | null> {
  return readCachedPreview(getPreviewCacheKey(filePath, mtime, size))
}

// Existence check without reading the bytes — what warming wants: the cached
// payload is irrelevant, only whether generation is needed. Cheap enough
// (a single local stat) to walk a whole album per invocation.
export async function hasPreviewByIdentity(filePath: string, mtime: number, size: number): Promise<boolean> {
  try {
    await fs.access(path.join(getPreviewCacheDir(), `${getPreviewCacheKey(filePath, mtime, size)}.jpg`))
    return true
  } catch {
    return false
  }
}

// Concurrent requests for the same file (typically a neighbor prefetch still
// in flight when the user navigates onto it) share one generation instead of
// decoding twice.
const inflightGenerations = new Map<string, Promise<Buffer | null>>()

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

// Returns the preview JPEG bytes, or null when the file can't be previewed
// (undecodable, or a format Chromium can't rasterize). Callers fall back to
// streaming the original. Box scaling in createThumbnailFromPath preserves
// aspect ratio, so passing a square box puts PREVIEW_LONG_EDGE on the long edge.
export function getPreviewJpeg(
  filePath: string,
  loadSharp: SharpLoader = getSharp,
  identity?: FileIdentity,
): Promise<Buffer | null> {
  const normalized = normaliseCachePath(filePath)
  // Key by the full content identity when one is supplied, so version A
  // in-flight never serves stale bytes for version B of the same path.
  const key = hasValidIdentity(identity)
    ? `${normalized}|${identity.mtimeMs}|${identity.size}`
    : normalized
  const inflight = inflightGenerations.get(key)
  if (inflight) {
    return inflight
  }
  const generation = generatePreviewJpeg(filePath, loadSharp, identity).finally(() => {
    inflightGenerations.delete(key)
  })
  inflightGenerations.set(key, generation)
  return generation
}

async function generatePreviewJpeg(filePath: string, loadSharp: SharpLoader, identity?: FileIdentity): Promise<Buffer | null> {
  let mtimeMs: number
  let size: number
  let cacheKey: string
  if (hasValidIdentity(identity)) {
    // The URL identity is a hint: probe its cache entry first so a hit needs
    // no filesystem access to the original at all.
    cacheKey = getPreviewCacheKey(filePath, identity.mtimeMs, identity.size)
    const cached = await readCachedPreview(cacheKey)
    if (cached) {
      return cached
    }
  }
  // Miss (or no usable identity): stat the original — the disk cache key must
  // always match the exact bytes about to be decoded, and a miss already opens
  // and reads the file, so the stat adds no extra roundtrip.
  try {
    const stats = await fs.stat(filePath)
    mtimeMs = stats.mtimeMs
    size = stats.size
  } catch {
    return null
  }
  cacheKey = getPreviewCacheKey(filePath, mtimeMs, size)
  const cached = await readCachedPreview(cacheKey)
  if (cached) {
    return cached
  }

  try {
    const sharp = await loadSharp()
    const jpeg = await sharp(filePath)
      .rotate()
      .resize(PREVIEW_LONG_EDGE, PREVIEW_LONG_EDGE, { fit: 'inside', withoutEnlargement: true })
      .keepIccProfile()
      .jpeg({ quality: PREVIEW_JPEG_QUALITY, mozjpeg: false })
      .toBuffer()
    if (jpeg.length > 0) {
      void writeCachedPreview(cacheKey, jpeg)
      // Joint generation: derive the filmstrip thumbnail from the already
      // EXIF-rotated, ICC-tagged preview buffer so the original is read once.
      // Detached from the critical return path: the preview is what the
      // caller is waiting on, and the derivation skips the transcode entirely
      // when a thumbnail for this identity is already on disk. Best-effort: a
      // thumbnail failure must not sink the preview.
      void deriveThumbnailFromPreview(filePath, jpeg, mtimeMs, size, sharp)
      return jpeg
    }
  } catch (error) {
    // Fall back to the injected native decoder for formats libvips cannot
    // decode (e.g. BMP) or mocked paths in unit tests. Log unexpected fallbacks
    // so a broken sharp/asarUnpack load in a packaged build never degrades
    // orientation & ICC silently.
    if (path.extname(filePath).toLowerCase() !== '.bmp') {
      console.warn('sharp preview decode failed, falling back to nativeImage:', filePath, error)
    }
  }

  // The desktop shell injects a nativeImage-backed decoder; headless Node
  // leaves it unset. Null means "cannot preview" — createPbprevHandler
  // already streams the original file in that case, so an undecodable format
  // (e.g. a BMP in a browser) degrades to the original instead of a broken
  // image icon.
  const fallback = getCacheRuntime().fallbackPreview
  if (fallback) {
    try {
      const jpeg = await fallback(filePath, PREVIEW_LONG_EDGE)
      if (jpeg && jpeg.length > 0) {
        void writeCachedPreview(cacheKey, jpeg)
        return jpeg
      }
    } catch {
      // Decoder failed — treat the file as undecodable.
    }
  }
  return null
}

// Cap on concurrent background thumbnail derivations: libvips threads are
// shared with interactive decodes and cold warming fires previews in bursts —
// two derivations in flight keep the filmstrip warm without saturating the
// pool. Extra derivations are dropped; the thumbnail is generated on demand.
const MAX_THUMB_DERIVATIONS = 2
let activeDerivations = 0

// Fire-and-forget thumbnail derivation, off the preview's return path. Skips
// the transcode when the identity-keyed thumbnail already exists on disk or a
// generation for this identity is already in flight. The sharp factory is the
// one the preview decode just resolved — calling getSharp() again here would
// bypass an injected test loader.
async function deriveThumbnailFromPreview(filePath: string, jpeg: Buffer, mtimeMs: number, size: number, sharp: SharpFactory): Promise<void> {
  if (activeDerivations >= MAX_THUMB_DERIVATIONS) {
    return // Pool saturated — drop this derivation.
  }
  if (isThumbnailInflight(filePath, { mtimeMs, size })) {
    return // A thumbnail generation for this identity is already running.
  }
  activeDerivations++
  try {
    if (await hasThumbnailByIdentity(filePath, mtimeMs, size)) {
      return // Already cached for this identity — no transcode needed.
    }
    const thumbBuf = await sharp(jpeg)
      .resize(THUMBNAIL_CANONICAL_WIDTH, THUMBNAIL_CANONICAL_HEIGHT, { fit: 'inside', withoutEnlargement: true })
      .keepIccProfile()
      .jpeg({ quality: 80 })
      .toBuffer()
    if (thumbBuf.length > 0) {
      // Written under the THUMBNAIL key, not the preview key: the two
      // families are namespaced separately ('v3' vs 'v2'), so reusing
      // cacheKey here would store the thumbnail where no thumbnail read
      // ever looks for it.
      void writeCachedThumbnail(getThumbnailCacheKey(filePath, mtimeMs, size), thumbBuf)
    }
  } catch {
    // Thumbnail derivation is opportunistic — the preview is what matters.
  } finally {
    activeDerivations--
  }
}
