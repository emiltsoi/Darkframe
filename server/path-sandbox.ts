import { promises as fs, realpathSync } from 'node:fs'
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
  /** The realpath'd root every virtual path maps under. */
  readonly realRoot: string
  /** Virtual POSIX path → real filesystem path. Throws SandboxError. */
  toReal(virtualPath: string, options?: ToRealOptions): Promise<string>
  /** Real filesystem path → virtual POSIX path. Never leaks the host root. */
  realToVirtual(realPath: string): string
  /** True when a real path lives inside realRoot. */
  contains(realPath: string): boolean
}

// Synology DSM system directories: never user content, never browsable.
const DSM_SEGMENTS = new Set(['@eaDir', '#recycle', '#snapshot'])

export function createPathSandbox(realRoot: string): PathSandbox {
  // The caller (cli.ts) resolves the root with fs.realpathSync once at startup,
  // so every comparison below is against the canonical root spelling.
  const root = realRoot
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep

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

    const normalized = path.posix.normalize('/' + input)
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

    const candidate = segments.length === 0 ? root : path.join(root, ...segments)
    let resolved: string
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
    }
    assertInside(resolved, input)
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

  return { realRoot: root, toReal, realToVirtual, contains }
}