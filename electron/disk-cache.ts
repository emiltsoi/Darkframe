import { promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { writeFileAtomic } from './fs-utils.js'
import { normaliseCachePath } from './utils.js'

const ensuredDirs = new Map<string, Promise<void>>()

// `version` namespaces the digest so one cache family can be invalidated
// without touching the other: thumbnails moved to 'v3' when their canonical
// size changed, while previews stay on 'v2' and keep their whole 4 GB cache.
// A stale entry simply misses under the new prefix and regenerates.
export function getContentCacheKey(filePath: string, mtime: number, size: number, version = 'v2'): string {
  return crypto
    .createHash('sha256')
    .update(`${version}|${normaliseCachePath(filePath)}|${mtime}|${size}`)
    .digest('hex')
}

// Memoize directory creation per cache directory so recursive mkdir runs once.
// Failed promises are evicted so subsequent writes retry.
export function ensureDir(cacheDir: string): Promise<void> {
  const existing = ensuredDirs.get(cacheDir)
  if (existing) {
    return existing
  }
  const promise = fs.mkdir(cacheDir, { recursive: true }).then(
    () => undefined,
    (error) => {
      ensuredDirs.delete(cacheDir)
      throw error
    },
  )
  ensuredDirs.set(cacheDir, promise)
  return promise
}

export async function readCachedFile(cacheDir: string, cacheKey: string): Promise<Buffer | null> {
  try {
    const cachePath = path.join(cacheDir, `${cacheKey}.jpg`)
    const data = await fs.readFile(cachePath)
    if (data.length === 0) {
      // A zero-length entry is never a valid JPEG — treat it as a miss and
      // clear it so the next read doesn't pay for the validation again.
      void fs.unlink(cachePath).catch(() => {})
      return null
    }
    return data
  } catch {
    return null
  }
}

export async function writeCachedFile(
  cacheDir: string,
  cacheKey: string,
  data: Buffer,
  label: string,
): Promise<void> {
  if (data.length === 0) {
    return // An empty payload is never a valid cache entry.
  }
  try {
    await ensureDir(cacheDir)
    await writeFileAtomic(path.join(cacheDir, `${cacheKey}.jpg`), data)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      ensuredDirs.delete(cacheDir)
    }
    console.error(`Failed to cache ${label}:`, error)
  }
}
