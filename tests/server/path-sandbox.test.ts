// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createPathSandbox, isSystemOrHiddenSegment, SandboxError } from '../../server/path-sandbox'

// Real filesystem, real symlinks: the sandbox's whole job is mapping virtual
// paths onto canonical realpaths, and mocks cannot exercise that.

const tmpDirs: string[] = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

let root: string

beforeEach(() => {
  root = makeTmpDir('pb-sandbox-root-')
  fs.mkdirSync(path.join(root, '2026', 'kyoto'), { recursive: true })
  fs.writeFileSync(path.join(root, '2026', 'kyoto', 'DSC_0001.jpg'), 'jpeg')
  fs.writeFileSync(path.join(root, 'top.jpg'), 'jpeg')
})

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function sandbox() {
  return createPathSandbox(fs.realpathSync(root))
}

async function expectStatus(promise: Promise<unknown>, status: number): Promise<SandboxError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(SandboxError)
    expect((error as SandboxError).status).toBe(status)
    return error as SandboxError
  }
  throw new Error('Expected the sandbox to reject, but it resolved.')
}

describe('path-sandbox: happy path', () => {
  it('maps / onto the realpath root', async () => {
    const sb = sandbox()
    expect(await sb.toReal('/')).toBe(fs.realpathSync(root))
  })

  it('maps nested virtual paths onto joined real paths', async () => {
    const sb = sandbox()
    expect(await sb.toReal('/2026/kyoto')).toBe(path.join(fs.realpathSync(root), '2026', 'kyoto'))
    expect(await sb.toReal('/2026/kyoto/DSC_0001.jpg')).toBe(
      path.join(fs.realpathSync(root), '2026', 'kyoto', 'DSC_0001.jpg'),
    )
  })

  it('accepts a leading and trailing slash, and redundant separators', async () => {
    const sb = sandbox()
    expect(await sb.toReal('//2026//kyoto/')).toBe(path.join(fs.realpathSync(root), '2026', 'kyoto'))
  })

  it('realpath-resolves a path whose parent is a symlink inside the root', async () => {
    const sb = sandbox()
    const outside = makeTmpDir('pb-sandbox-outside-')
    const link = path.join(root, 'link')
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    fs.writeFileSync(path.join(outside, 'inner.jpg'), 'x')
    // The symlink itself is inside the root; its target is not, so resolving
    // through it must escape-detect. But a symlink to a subdir INSIDE root is
    // fine — verify that case too.
    const insideTarget = path.join(root, '2026')
    const insideLink = path.join(root, 'inner-link')
    fs.symlinkSync(insideTarget, insideLink, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await sb.toReal('/inner-link/kyoto')).toBe(path.join(fs.realpathSync(root), '2026', 'kyoto'))
    await expectStatus(sb.toReal('/link/inner.jpg'), 403)
  })
})

describe('path-sandbox: invariant 1 — malformed input', () => {
  it('rejects non-strings', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal(null as unknown as string), 400)
    await expectStatus(sb.toReal(42 as unknown as string), 400)
    await expectStatus(sb.toReal({} as unknown as string), 400)
    await expectStatus(sb.toReal(undefined as unknown as string), 400)
  })

  it('rejects null bytes', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal('/top.jpg\0.exe'), 400)
  })

  it('rejects backslashes', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal('\\2026\\kyoto'), 400)
    await expectStatus(sb.toReal('/2026\\kyoto'), 400)
  })

  it('rejects empty input', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal(''), 400)
  })
})

describe('path-sandbox: invariant 2 — segment rules', () => {
  it('rejects .. segments', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal('/../etc/passwd'), 400)
    await expectStatus(sb.toReal('/2026/../../etc'), 400)
    await expectStatus(sb.toReal('/2026/kyoto/..'), 400)
  })

  it('rejects hidden dot segments', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal('/.hidden'), 400)
    await expectStatus(sb.toReal('/2026/.secret'), 400)
    await expectStatus(sb.toReal('/.'), 400)
  })

  it('rejects Synology DSM system directories', async () => {
    const sb = sandbox()
    await expectStatus(sb.toReal('/@eaDir'), 403)
    await expectStatus(sb.toReal('/2026/@eaDir'), 403)
    await expectStatus(sb.toReal('/#recycle'), 403)
    await expectStatus(sb.toReal('/#snapshot'), 403)
  })
})

describe('path-sandbox: invariant 3 — realpath confinement', () => {
  it('rejects a symlink pointing outside realRoot with 403', async () => {
    const sb = sandbox()
    const outside = makeTmpDir('pb-sandbox-escape-')
    fs.writeFileSync(path.join(outside, 'secret.jpg'), 'x')
    fs.symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const error = await expectStatus(sb.toReal('/escape/secret.jpg'), 403)
    expect(error.code).toBe('forbidden')
    // The message must never leak the host root.
    expect(error.message).not.toContain(root)
  })

  it('rejects a missing path with 404 on read routes', async () => {
    const sb = sandbox()
    const error = await expectStatus(sb.toReal('/nope.jpg'), 404)
    expect(error.code).toBe('not-found')
  })

  it('forWrite validates the containing directory when the file does not exist yet', async () => {
    const sb = sandbox()
    const tagsPath = await sb.toReal('/2026/kyoto/_tags.json', { forWrite: true })
    expect(tagsPath).toBe(path.join(fs.realpathSync(root), '2026', 'kyoto', '_tags.json'))
    // A missing parent is still a 404 even for writes.
    await expectStatus(sb.toReal('/nowhere/_tags.json', { forWrite: true }), 404)
  })

  it('does not poison read-only resolutions after a forWrite miss', async () => {
    const sb = sandbox()
    // forWrite synthesises a path for a file that does not exist yet; that
    // synthetic path must never be cached, or the read-only route would
    // resolve a file that is not there instead of 404-ing.
    const tagsPath = await sb.toReal('/2026/kyoto/_tags.json', { forWrite: true })
    expect(tagsPath).toBe(path.join(fs.realpathSync(root), '2026', 'kyoto', '_tags.json'))
    await expectStatus(sb.toReal('/2026/kyoto/_tags.json'), 404)
  })
})

describe('path-sandbox: invariant 4 — realToVirtual never leaks host paths', () => {
  it('maps the root to / and nested paths to virtual form', () => {
    const sb = sandbox()
    const realRoot = fs.realpathSync(root)
    expect(sb.realToVirtual(realRoot)).toBe('/')
    expect(sb.realToVirtual(path.join(realRoot, '2026', 'kyoto'))).toBe('/2026/kyoto')
    expect(sb.realToVirtual(path.join(realRoot, '2026', 'kyoto', 'DSC_0001.jpg'))).toBe('/2026/kyoto/DSC_0001.jpg')
  })

  it('round-trips every virtual path back to its real path', async () => {
    const sb = sandbox()
    const virtual = '/2026/kyoto/DSC_0001.jpg'
    const real = await sb.toReal(virtual)
    expect(sb.realToVirtual(real)).toBe(virtual)
  })

  it('refuses to convert a path outside the root', () => {
    const sb = sandbox()
    expect(() => sb.realToVirtual(os.tmpdir())).toThrow(SandboxError)
  })

  it('contains() agrees with realToVirtual', () => {
    const sb = sandbox()
    const realRoot = fs.realpathSync(root)
    expect(sb.contains(realRoot)).toBe(true)
    expect(sb.contains(path.join(realRoot, '2026'))).toBe(true)
    expect(sb.contains(os.tmpdir())).toBe(false)
  })
})

describe('path-sandbox: isSystemOrHiddenSegment', () => {
  it('matches hidden dotfiles and DSM system directories', () => {
    expect(isSystemOrHiddenSegment('.hidden')).toBe(true)
    expect(isSystemOrHiddenSegment('.')).toBe(true)
    expect(isSystemOrHiddenSegment('..')).toBe(true)
    expect(isSystemOrHiddenSegment('@eaDir')).toBe(true)
    expect(isSystemOrHiddenSegment('#recycle')).toBe(true)
    expect(isSystemOrHiddenSegment('#snapshot')).toBe(true)
  })

  it('leaves ordinary names alone', () => {
    expect(isSystemOrHiddenSegment('photos')).toBe(false)
    expect(isSystemOrHiddenSegment('2026')).toBe(false)
    expect(isSystemOrHiddenSegment('DSC_0001.jpg')).toBe(false)
  })
})

describe('path-sandbox: resolution cache', () => {
  it('caches resolutions and invalidateDir forces a fresh lookup', async () => {
    const sb = sandbox()
    const realRoot = fs.realpathSync(root)
    const file = path.join(root, '2026', 'kyoto', 'ephemeral.jpg')
    fs.writeFileSync(file, 'x')
    expect(await sb.toReal('/2026/kyoto/ephemeral.jpg')).toBe(file)
    // The second resolution is served from the LRU cache…
    expect(await sb.toReal('/2026/kyoto/ephemeral.jpg')).toBe(file)
    // …so a file deleted after the first resolve still resolves (stale but
    // consistent) until the directory is invalidated.
    fs.rmSync(file)
    expect(await sb.toReal('/2026/kyoto/ephemeral.jpg')).toBe(file)
    sb.invalidateDir(path.join(realRoot, '2026', 'kyoto'))
    await expectStatus(sb.toReal('/2026/kyoto/ephemeral.jpg'), 404)
  })

  it('invalidateDir only drops entries at or under the given directory', async () => {
    const sb = sandbox()
    const realRoot = fs.realpathSync(root)
    expect(await sb.toReal('/top.jpg')).toBe(path.join(realRoot, 'top.jpg'))
    expect(await sb.toReal('/2026/kyoto')).toBe(path.join(realRoot, '2026', 'kyoto'))
    sb.invalidateDir(path.join(realRoot, '2026'))
    // The sibling entry survives; the invalidated subtree is re-resolved.
    expect(await sb.toReal('/top.jpg')).toBe(path.join(realRoot, 'top.jpg'))
    expect(await sb.toReal('/2026/kyoto')).toBe(path.join(realRoot, '2026', 'kyoto'))
  })

  it('normalises a trailing slash to one cache key and evicts the directory itself', async () => {
    const sb = sandbox()
    const realRoot = fs.realpathSync(root)
    const withSlash = await sb.toReal('/2026/kyoto/')
    const withoutSlash = await sb.toReal('/2026/kyoto')
    expect(withSlash).toBe(path.join(realRoot, '2026', 'kyoto'))
    expect(withoutSlash).toBe(withSlash)

    // Both spellings share one cache entry: after the directory is gone and
    // invalidated, each spelling must re-resolve to a clean 404.
    fs.rmSync(path.join(root, '2026', 'kyoto'), { recursive: true, force: true })
    sb.invalidateDir(path.join(realRoot, '2026', 'kyoto'))
    await expectStatus(sb.toReal('/2026/kyoto/'), 404)
    await expectStatus(sb.toReal('/2026/kyoto'), 404)
  })

  it('expires cached resolutions after the 3s TTL', async () => {
    const sb = sandbox()
    const file = path.join(root, '2026', 'kyoto', 'ttl.jpg')
    fs.writeFileSync(file, 'x')

    vi.useFakeTimers()
    try {
      expect(await sb.toReal('/2026/kyoto/ttl.jpg')).toBe(file)
      fs.rmSync(file)
      // Within the TTL the cached resolution survives the deletion.
      expect(await sb.toReal('/2026/kyoto/ttl.jpg')).toBe(file)
      await vi.advanceTimersByTimeAsync(3500)
      // Past the TTL the next lookup re-reads the disk: the file is gone.
      await expectStatus(sb.toReal('/2026/kyoto/ttl.jpg'), 404)
    } finally {
      vi.useRealTimers()
    }
  })
})
