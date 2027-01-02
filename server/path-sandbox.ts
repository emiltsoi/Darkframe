import { realpathSync } from 'node:fs'
import path from 'node:path'

// Virtual-path sandbox: the single gate between browser-supplied POSIX paths
// and the real filesystem. Every /api/* and /media/* route resolves its path
// through here, so a malformed, hidden, NAS-system, or escaping symlink can
// never reach disk I/O. Host paths never leave the process: realToVirtual()
// strips the root prefix and converts separators, and error messages carry
// only virtual paths.

export type SandboxErrorCode = 'bad-path' | 'forbidden' | 'not-found'

export class SandboxError extends Error {
  readonly status: number
  readonly code: SandboxErrorCode

  constructor(status: number, code: SandboxErrorCode, message: string) {
    super(message)
    this.name = 'SandboxError'
    this.status = status
    this.code = code
  }
}

export interface ToRealOptions {
  /**
   * The target may not exist yet (e.g. creating _tags.json): validate the
   * containing directory's realpath instead of the file's, and append the
   * basename back. Read routes leave this false so a missing file is a 404.
   */
  forWrite?: boolean
}

export interface PathSandbox {
  /** Virtual POSIX path → real filesystem path. Throws SandboxError. */
  toReal(virtualPath: string, options?: ToRealOptions): Promise<string>
  /** Real filesystem path → virtual POSIX path. Never leaks the host root. */
  realToVirtual(realPath: string): string
  /** True when a real path lives inside realRoot. */
  contains(realPath: string): boolean
  /** Drops cached resolutions at or under a real directory (watcher change). */
  invalidateDir(realDir: string): void
}

// Synology DSM system directories: never user content, never browsable.
const DSM_SEGMENTS = new Set(['@eaDir', '#recycle', '#snapshot'])

/**
 * True for segments that must never surface in listings or resolve: hidden
 * dotfiles and DSM system directories. The sandbox and app.ts share this
 * single filter instead of triplicating the check at every call site.
 */
export function isSystemOrHiddenSegment(name: string): boolean {
  return name.startsWith('.') || DSM_SEGMENTS.has(name)
}

// Upper bound on cached resolutions. A photo root rarely holds more distinct
// browsed paths than this in one session; past the cap the least-recently-used
// entry evicts, so memory stays flat on deep folder walks.
const MAX_REAL_CACHE = 4096

// Short TTL on cached resolutions: watcher events invalidate eagerly, but a
// missed event must not strand a stale path for the whole session — after
// three seconds the next lookup re-reads the disk and self-corrects.
const CACHE_TTL_MS = 3000

interface RealCacheEntry {
  resolved: string
  expiresAt: number
}

export function createPathSandbox(realRoot: string): PathSandbox {
  // The caller (cli.ts) resolves the root with fs.realpathSync once at startup,
  // so every comparison below is against the canonical root spelling.
  const root = realRoot
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep

  // Bounded LRU of resolved paths, keyed by the normalized virtual path. Batch
  // routes (metadata, dimensions, warm, dirs) re-resolve the same directories
  // over and over, and every miss costs a synchronous realpath syscall — on a
  // NAS share that is a full roundtrip each. Insertion-ordered Map: get()
  // refreshes recency, the oldest entry evicts first.
  const realCache = new Map<string, RealCacheEntry>()

  function cacheGet(key: string): string | undefined {
    const entry = realCache.get(key)
    if (entry === undefined) {
      return undefined
    }
    if (Date.now() > entry.expiresAt) {
      realCache.delete(key)
      return undefined
    }
    // LRU refresh: re-insert so eviction always drops the least recent.
    realCache.delete(key)
    realCache.set(key, entry)
    return entry.resolved
  }

  function cacheSet(key: string, resolved: string): void {
    if (realCache.has(key)) {
      realCache.delete(key)
    } else if (realCache.size >= MAX_REAL_CACHE) {
      const oldest = realCache.keys().next()
      if (!oldest.done) {
        realCache.delete(oldest.value)
      }
    }
    realCache.set(key, { resolved, expiresAt: Date.now() + CACHE_TTL_MS })
  }

  function invalidateDir(realDir: string): void {
    const cleanReal = realDir.length > 1 && realDir.endsWith(path.sep) ? realDir.slice(0, -1) : realDir
    const prefix = cleanReal.endsWith(path.sep) ? cleanReal : cleanReal + path.sep
    const insensitive = process.platform === 'win32'
    const under = (value: string, exact: string, pref: string): boolean => {
      if (insensitive) {
        const v = value.toLowerCase()
        return v === exact.toLowerCase() || v.startsWith(pref.toLowerCase())
      }
      return value === exact || value.startsWith(pref)
    }
    // A symlink inside realDir resolves elsewhere, so its cached entry's
    // resolved target lives outside realDir while its virtual key sits under
    // it: evict by resolved target OR by virtual key (case-insensitive on
    // Windows, where both spellings reach the disk).
    let virtualExact: string | null = null
    let virtualPrefix: string | null = null
    try {
      const virtual = realToVirtual(cleanReal)
      virtualExact = virtual
      virtualPrefix = virtual.endsWith('/') ? virtual : virtual + '/'
    } catch {
      // realDir outside the root (defensive): only the resolved-target match.
    }
    for (const [key, entry] of [...realCache]) {
      if (
        under(entry.resolved, cleanReal, prefix) ||
        (virtualExact !== null && virtualPrefix !== null && under(key, virtualExact, virtualPrefix))
      ) {
        realCache.delete(key)
      }
    }
  }

  function rejectMalformed(input: unknown): string {
    if (typeof input !== 'string') {
      throw new SandboxError(400, 'bad-path', 'Path must be a string.')
    }
    if (input.length === 0) {
      throw new SandboxError(400, 'bad-path', 'Path must not be empty.')
    }
    if (input.includes('\0')) {
      throw new SandboxError(400, 'bad-path', 'Path contains a null byte.')
    }
    if (input.includes('\\')) {
      throw new SandboxError(400, 'bad-path', 'Path contains a backslash.')
    }
    return input
  }

  function assertInside(resolved: string, virtualPath: string): void {
    if (resolved === root || resolved.startsWith(rootWithSep)) {
      return
    }
    // A symlink (or the root itself being swapped) pointing outside realRoot:
    // 403, and the message names the virtual path, never the host path.
    throw new SandboxError(403, 'forbidden', `Path escapes the photo root: ${virtualPath}`)
  }

  async function toReal(virtualPath: string, options: ToRealOptions = {}): Promise<string> {
    const input = rejectMalformed(virtualPath)

    // Raw segments are checked before normalization: normalize() silently
    // collapses '..' and drops '.', which would turn an escape or a hidden
    // reference into an innocent-looking path. Empty segments (from redundant
    // separators) are allowed and filtered later.
    for (const segment of input.split('/')) {
      if (segment === '..') {
        throw new SandboxError(400, 'bad-path', `Path segment '..' is not allowed: ${input}`)
      }
      if (segment.startsWith('.')) {
        throw new SandboxError(400, 'bad-path', `Hidden path segment '${segment}' is not allowed.`)
      }
    }

    let normalized = path.posix.normalize('/' + input)
    // '/a' and '/a/' must share one cache key: normalize() keeps a trailing
    // slash, so strip it — except for the root itself ('/' stays '/').
    if (normalized.length > 1 && normalized.endsWith('/')) {
      normalized = normalized.replace(/\/+$/, '')
    }
    const segments = normalized.split('/').filter((segment) => segment.length > 0)
    for (const segment of segments) {
      if (segment === '..') {
        throw new SandboxError(400, 'bad-path', `Path segment '..' is not allowed: ${input}`)
      }
      if (segment.startsWith('.')) {
        throw new SandboxError(400, 'bad-path', `Hidden path segment '${segment}' is not allowed.`)
      }
      if (DSM_SEGMENTS.has(segment)) {
        throw new SandboxError(403, 'forbidden', `System directory '${segment}' is not accessible.`)
      }
    }

    // Segment rules already passed; only the (expensive) realpath lookup is
    // cached. A hit was validated on insert, so it is returned as-is.
    const cached = cacheGet(normalized)
    if (cached !== undefined) {
      return cached
    }

    const candidate = segments.length === 0 ? root : path.join(root, ...segments)
    let resolved: string
    // Only a realpathSync success is cacheable: the forWrite ENOENT fallback
    // synthesizes a path for a file that does not exist yet, and caching it
    // would strand creations (and their 404s) until the TTL expires.
    let resolvedByRealpath = true
    try {
      // realpathSync, not the async realpath: Windows reports 8.3 short names
      // for temp dirs, and the async form expands them to the long spelling —
      // a mismatch would make every inside-root path look like an escape.
      resolved = realpathSync(candidate)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        throw error
      }
      if (!options.forWrite) {
        throw new SandboxError(404, 'not-found', `No such file or directory: ${input}`)
      }
      // Creation target (_tags.json): validate the containing directory.
      let parent: string
      try {
        parent = realpathSync(path.dirname(candidate))
      } catch (parentError) {
        if ((parentError as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new SandboxError(404, 'not-found', `No such file or directory: ${input}`)
        }
        throw parentError
      }
      assertInside(parent, input)
      resolved = path.join(parent, path.basename(candidate))
      resolvedByRealpath = false
    }
    assertInside(resolved, input)
    if (resolvedByRealpath) {
      cacheSet(normalized, resolved)
    }
    return resolved
  }

  function realToVirtual(realPath: string): string {
    if (realPath === root) {
      return '/'
    }
    if (!realPath.startsWith(rootWithSep)) {
      // Defensive: callers validate before converting, but a host path must
      // never escape into a JSON response.
      throw new SandboxError(403, 'forbidden', 'Path is outside the photo root.')
    }
    const relative = realPath.slice(rootWithSep.length)
    return '/' + relative.split(path.sep).join('/')
  }

  function contains(realPath: string): boolean {
    return realPath === root || realPath.startsWith(rootWithSep)
  }

  return { toReal, realToVirtual, contains, invalidateDir }
}
