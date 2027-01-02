// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import { createDarkframeServer, type DarkframeServer } from '../../server/app'
import { createWatcherHub } from '../../server/watcher-hub'
import { installWebBridge } from '../../src/api/web-bridge'
import { configureCacheRuntime, resetCacheRuntimeForTests } from '../../electron/cache-runtime'
import { resetMetadataCacheForTests } from '../../electron/metadata-cache'

// Live HTTP integration tests: a real server on port 0 against a real temp
// photo directory with real JPEG/PNG fixtures (generated with sharp), nested
// subfolders, an orientation-6 JPEG, and Synology @eaDir / dot-dir decoys.
// happy-dom would be wrong here — this is plain Node, real sockets, real disk.

const tmpDirs: string[] = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

const CSRF = { 'Content-Type': 'application/json', 'X-Darkframe-Client': '1' }

let root: string
let cacheDir: string
let staticDir: string
let server: DarkframeServer
let baseUrl: string

async function makeFixtures(): Promise<void> {
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .jpeg()
    .toBuffer()
  const png = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 30, g: 200, b: 30 } } })
    .png()
    .toBuffer()
  // Orientation 6 = rotate 90° CW to display: a 400x200 source must come back
  // out of the thumbnail pipeline as a 200x400 (portrait) image.
  const oriented = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 30, g: 30, b: 200 } } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer()

  fs.writeFileSync(path.join(root, 'small.jpg'), jpeg)
  fs.writeFileSync(path.join(root, 'small.png'), png)
  fs.writeFileSync(path.join(root, 'orient6.jpg'), oriented)
  fs.mkdirSync(path.join(root, 'nested', '2026', 'kyoto'), { recursive: true })
  fs.writeFileSync(path.join(root, 'nested', '2026', 'kyoto', 'DSC_0001.jpg'), jpeg)
  // Synology DSM decoys: must never appear in listings.
  fs.mkdirSync(path.join(root, '@eaDir'), { recursive: true })
  fs.writeFileSync(path.join(root, '@eaDir', 'THUMB@.jpg'), jpeg)
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true })
  fs.writeFileSync(path.join(root, '.hidden', 'secret.jpg'), jpeg)
  fs.mkdirSync(path.join(root, '#recycle'), { recursive: true })
}

function makeStaticDir(): string {
  const dir = makeTmpDir('pb-server-static-')
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Darkframe</title>')
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)')
  return dir
}

beforeAll(async () => {
  root = makeTmpDir('pb-server-root-')
  await makeFixtures()
  cacheDir = makeTmpDir('pb-server-cache-')
  staticDir = makeStaticDir()
  configureCacheRuntime({ getCacheRootDir: () => cacheDir })
  server = createDarkframeServer({ root, rootLabel: 'Photos', staticDir, version: '9.9.9-test' })
  const port = await server.listen(0, '127.0.0.1')
  baseUrl = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await server.close()
  resetCacheRuntimeForTests()
  resetMetadataCacheForTests()
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

beforeEach(() => {
  resetMetadataCacheForTests()
})

afterEach(() => {
  // Remove any _tags.json the tag tests wrote so later tests start clean.
  const tagsPath = path.join(root, '_tags.json')
  if (fs.existsSync(tagsPath)) {
    fs.rmSync(tagsPath, { force: true })
  }
})

async function getJson(urlPath: string): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(`${baseUrl}${urlPath}`)
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, body, headers: response.headers }
}

async function postJson(urlPath: string, payload: unknown, headers: Record<string, string> = CSRF): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, body }
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('GET /api/config', () => {
  it('reports version, root label, read-only flag and capabilities', async () => {
    const { status, body } = await getJson('/api/config')
    expect(status).toBe(200)
    expect(body).toEqual({
      version: '9.9.9-test',
      rootLabel: 'Photos',
      readOnly: false,
      capabilities: {
        browseSubdirs: true,
        tags: true,
        rename: false,
        trash: false,
        reveal: false,
        dragOut: false,
        autoUpdate: false,
        download: true,
      },
    })
  })
})

describe('GET /api/dirs', () => {
  it('lists subdirectories, hides @eaDir and dot-dirs, sorted case-insensitively', async () => {
    const { status, body } = await getJson('/api/dirs?path=/')
    expect(status).toBe(200)
    const result = body as { path: string; parent: string | null; dirs: Array<{ name: string; path: string; hasSubdirs?: boolean }> }
    expect(result.path).toBe('/')
    expect(result.parent).toBeNull()
    const names = result.dirs.map((dir) => dir.name)
    expect(names).toContain('nested')
    expect(names).not.toContain('@eaDir')
    expect(names).not.toContain('.hidden')
    expect(names).not.toContain('#recycle')
    const nested = result.dirs.find((dir) => dir.name === 'nested')
    expect(nested?.path).toBe('/nested')
    expect(nested?.hasSubdirs).toBe(true)
  })

  it('reports the parent for nested paths and descends correctly', async () => {
    const { body } = await getJson('/api/dirs?path=/nested')
    const result = body as { path: string; parent: string | null; dirs: Array<{ name: string }> }
    expect(result.path).toBe('/nested')
    expect(result.parent).toBe('/')
    expect(result.dirs.map((dir) => dir.name)).toEqual(['2026'])
  })

  it('rejects DSM and hidden segments', async () => {
    expect((await getJson('/api/dirs?path=/@eaDir')).status).toBe(403)
    expect((await getJson('/api/dirs?path=/.hidden')).status).toBe(400)
  })
})

describe('GET /api/directory', () => {
  it('returns virtual paths only — zero host path leakage', async () => {
    const { status, body } = await getJson('/api/directory?path=/')
    expect(status).toBe(200)
    const result = body as { ok: boolean; images: Array<{ path: string; name: string }> }
    expect(result.ok).toBe(true)
    const names = result.images.map((image) => image.name).sort()
    expect(names).toEqual(['orient6.jpg', 'small.jpg', 'small.png'])
    for (const image of result.images) {
      expect(image.path.startsWith('/')).toBe(true)
      expect(image.path).not.toContain(root)
      expect(image.path).not.toContain('\\')
    }
    const raw = JSON.stringify(body)
    expect(raw).not.toContain(root)
  })

  it('scans nested directories', async () => {
    const { body } = await getJson('/api/directory?path=/nested/2026/kyoto')
    const result = body as { ok: boolean; images: Array<{ path: string }> }
    expect(result.ok).toBe(true)
    expect(result.images[0]?.path).toBe('/nested/2026/kyoto/DSC_0001.jpg')
  })

  it('404s a missing directory', async () => {
    const { status, body } = await getJson('/api/directory?path=/nowhere')
    expect(status).toBe(404)
    expect(body).toMatchObject({ ok: false })
  })
})

describe('POST /api/metadata and /api/dimensions', () => {
  it('stats files and returns virtual paths', async () => {
    const { status, body } = await postJson('/api/metadata', { paths: ['/small.jpg', '/small.png'] })
    expect(status).toBe(200)
    const results = body as Array<{ path: string; size: number; modifiedTime: number; mimeType: string }>
    expect(results).toHaveLength(2)
    expect(results.map((result) => result.path).sort()).toEqual(['/small.jpg', '/small.png'])
    expect(results.find((result) => result.path === '/small.jpg')?.mimeType).toBe('image/jpeg')
    expect(results.every((result) => result.size > 0 && result.modifiedTime > 0)).toBe(true)
  })

  it('reads dimensions and caches them', async () => {
    const { status, body } = await postJson('/api/dimensions', { paths: ['/small.jpg', '/small.png'] })
    expect(status).toBe(200)
    const results = body as Array<{ path: string; width: number | null; height: number | null }>
    const jpg = results.find((result) => result.path === '/small.jpg')
    const png = results.find((result) => result.path === '/small.png')
    expect(jpg?.width).toBe(64)
    expect(jpg?.height).toBe(48)
    expect(png?.width).toBe(40)
    expect(png?.height).toBe(40)
  })

  it('rejects oversized batches and invalid paths', async () => {
    const tooMany = await postJson('/api/metadata', { paths: Array.from({ length: 1001 }, (_, i) => `/small.jpg#${i}`) })
    expect(tooMany.status).toBe(400)
    const badPath = await postJson('/api/metadata', { paths: ['/../etc'] })
    expect(badPath.status).toBe(400)
  })
})

describe('GET /media/*', () => {
  it('serves an immutable-cache JPEG thumbnail', async () => {
    const response = await fetch(`${baseUrl}/media/thumb?path=/small.jpg&v=123&sz=456`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))).toBe(true)
    const metadata = await sharp(bytes).metadata()
    expect(metadata.format).toBe('jpeg')
    expect(metadata.width).toBe(64)
    expect(metadata.height).toBe(48)
  })

  it('auto-rotates an orientation-6 JPEG in the thumbnail pipeline', async () => {
    const response = await fetch(`${baseUrl}/media/thumb?path=/orient6.jpg&v=1&sz=2`)
    expect(response.status).toBe(200)
    const bytes = Buffer.from(await response.arrayBuffer())
    const metadata = await sharp(bytes).metadata()
    // 400x200 source rotated 90° → 200x400, fit inside 320x240 → 120x240.
    expect(metadata.width).toBe(120)
    expect(metadata.height).toBe(240)
  })

  it('serves a preview JPEG', async () => {
    const response = await fetch(`${baseUrl}/media/preview?path=/small.jpg&v=7&sz=8`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    const bytes = Buffer.from(await response.arrayBuffer())
    const metadata = await sharp(bytes).metadata()
    expect(metadata.format).toBe('jpeg')
  })

  it('serves the original with download=1 as an attachment', async () => {
    const response = await fetch(`${baseUrl}/media/original?path=/small.jpg&download=1`)
    expect(response.status).toBe(200)
    // RFC 5987: ASCII fallback plus the UTF-8 encoded form.
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="small.jpg"; filename*=UTF-8\'\'small.jpg',
    )
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.length).toBe(fs.statSync(path.join(root, 'small.jpg')).size)

    // A non-ASCII name must not throw ERR_INVALID_CHAR in writeHead.
    const unicode = path.join(root, '京都.jpg')
    fs.writeFileSync(unicode, fs.readFileSync(path.join(root, 'small.jpg')))
    const unicodeResponse = await fetch(`${baseUrl}/media/original?path=${encodeURIComponent('/京都.jpg')}&download=1`)
    expect(unicodeResponse.status).toBe(200)
    expect(unicodeResponse.headers.get('content-disposition')).toBe(
      'attachment; filename="__.jpg"; filename*=UTF-8\'\'%E4%BA%AC%E9%83%BD.jpg',
    )
    fs.rmSync(unicode, { force: true })
  })

  it('serves the original without download as inline bytes', async () => {
    const response = await fetch(`${baseUrl}/media/original?path=/small.png`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBeNull()
    expect(response.headers.get('content-type')).toBe('image/png')
  })

  it('404s a path outside the sandbox', async () => {
    const response = await fetch(`${baseUrl}/media/thumb?path=/../etc/passwd`)
    expect(response.status).toBe(400)
  })
})

describe('tags', () => {
  it('writes _tags.json through POST /api/tags/update and reads it back', async () => {
    const update = await postJson('/api/tags/update', { dir: '/', names: ['small.jpg', 'small.png'], add: ['trip'] })
    // The body names the guard that rejected the request (allowlist / CSRF /
    // sandbox), so a CI-only 403 identifies itself instead of guessing.
    expect(update.status, JSON.stringify(update.body)).toBe(200)
    const result = update.body as { ok: boolean; index: { images: Record<string, { tags: string[] }> } }
    expect(result.ok).toBe(true)
    // Key resolution follows the renderer's contract: small.jpg and small.png
    // share the extensionless 'small' entry, so both names land on one record.
    expect(result.index.images['small']?.tags).toEqual(['trip'])
    expect(result.index.images['small.png']).toBeUndefined()

    const onDisk = JSON.parse(fs.readFileSync(path.join(root, '_tags.json'), 'utf-8')) as {
      images: Record<string, { tags: string[] }>
    }
    expect(onDisk.images['small']?.tags).toEqual(['trip'])

    const read = await getJson('/api/tags?dir=/')
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ images: { small: { tags: ['trip'] } } })
  })

  it('marks favorites and removes tags', async () => {
    await postJson('/api/tags/update', { dir: '/', names: ['small.jpg'], add: ['trip'], favorite: true })
    await postJson('/api/tags/update', { dir: '/', names: ['small.jpg'], remove: ['trip'] })
    const read = await getJson('/api/tags?dir=/')
    const index = read.body as { images: Record<string, { tags: string[]; favorite?: boolean }> }
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(index.images['small']?.favorite).toBe(true)
    expect(index.images['small']?.tags).toEqual([])
  })

  it('requires the CSRF header', async () => {
    const response = await postJson('/api/tags/update', { dir: '/', names: ['small.jpg'], add: ['x'] }, { 'Content-Type': 'application/json' })
    expect(response.status).toBe(403)
  })

  it('404s tags/update for a nonexistent dir without poisoning reads', async () => {
    const update = await postJson('/api/tags/update', { dir: '/nowhere', names: ['a.jpg'], add: ['x'] })
    expect(update.status).toBe(404)
    // The failed write left no stranded resolution behind: the missing dir
    // still reads as a clean 404 and the real root still reads fine.
    expect((await getJson('/api/tags?dir=/nowhere')).status).toBe(404)
    expect((await getJson('/api/tags?dir=/')).status).toBe(200)
  })

  it('returns 403 under readOnly', async () => {
    const readOnlyRoot = makeTmpDir('pb-server-readonly-')
    fs.writeFileSync(path.join(readOnlyRoot, 'a.jpg'), Buffer.from('x'))
    const readOnlyServer = createDarkframeServer({ root: readOnlyRoot, readOnly: true })
    const port = await readOnlyServer.listen(0, '127.0.0.1')
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/tags/update`, {
        method: 'POST',
        headers: CSRF,
        body: JSON.stringify({ dir: '/', names: ['a.jpg'], add: ['x'] }),
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ ok: false })
      const config = await fetch(`http://127.0.0.1:${port}/api/config`)
      expect((await config.json()) as { readOnly: boolean }).toMatchObject({ readOnly: true })
    } finally {
      await readOnlyServer.close()
    }
  })
})

describe('SSE /api/events', () => {
  it('attaches a watcher on connect, suppresses self-writes, emits external changes, closes on disconnect', async () => {
    const controller = new AbortController()
    const response = await fetch(`${baseUrl}/api/events?dir=/`, { signal: controller.signal })
    // Only consume the body on failure so the SSE stream stays readable.
    const earlyBody = response.status !== 200 ? (await response.text()).slice(0, 200) : ''
    expect(response.status, earlyBody).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const readUntil = async (predicate: (accumulated: string) => boolean, timeoutMs: number): Promise<string> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const result = await reader.read()
        if (result.done) {
          break
        }
        text += decoder.decode(result.value, { stream: true })
        if (predicate(text)) {
          return text
        }
      }
      return text
    }

    // The stream opens with a comment; the watcher attaches on first subscribe.
    await readUntil((accumulated) => accumulated.includes(': connected'), 2000)
    expect(server.activeWatcherCount()).toBe(1)

    // An external file edit fires a debounced change event.
    fs.writeFileSync(path.join(root, 'external-edit.jpg'), Buffer.from('x'))
    await readUntil((accumulated) => accumulated.includes('event: change'), 3000)
    const changesAfterExternal = (text.match(/event: change/g) ?? []).length
    expect(changesAfterExternal).toBe(1)

    // A tags/update write is suppressed: no redundant change event.
    await postJson('/api/tags/update', { dir: '/', names: ['small.jpg'], add: ['sse'] })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect((text.match(/event: change/g) ?? []).length).toBe(changesAfterExternal)

    // Disconnecting closes the watcher immediately.
    controller.abort()
    const deadline = Date.now() + 3000
    while (server.activeWatcherCount() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(server.activeWatcherCount()).toBe(0)
  })

  it('ref-counts: two subscribers share one watcher, last disconnect closes it', async () => {
    const first = new AbortController()
    const second = new AbortController()
    const responseA = await fetch(`${baseUrl}/api/events?dir=/nested`, { signal: first.signal })
    const responseB = await fetch(`${baseUrl}/api/events?dir=/nested`, { signal: second.signal })
    const earlyA = responseA.status !== 200 ? (await responseA.text()).slice(0, 200) : ''
    const earlyB = responseB.status !== 200 ? (await responseB.text()).slice(0, 200) : ''
    expect(responseA.status, earlyA).toBe(200)
    expect(responseB.status, earlyB).toBe(200)
    expect(server.activeWatcherCount()).toBe(1)
    first.abort()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(server.activeWatcherCount()).toBe(1)
    second.abort()
    const deadline = Date.now() + 3000
    while (server.activeWatcherCount() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(server.activeWatcherCount()).toBe(0)
  })
})

describe('static SPA', () => {
  it('serves index.html no-cache and /assets/* immutable', async () => {
    const index = await fetch(`${baseUrl}/`)
    expect(index.status).toBe(200)
    expect(index.headers.get('content-type')).toContain('text/html')
    expect(index.headers.get('cache-control')).toBe('no-cache')
    expect(await index.text()).toContain('Darkframe')

    const asset = await fetch(`${baseUrl}/assets/app.js`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('content-type')).toContain('text/javascript')
  })

  it('falls back to index.html for unknown routes', async () => {
    const response = await fetch(`${baseUrl}/some/spa/route`)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Darkframe')
  })
})

describe('body limits', () => {
  it('rejects JSON bodies over 512 KB', async () => {
    const response = await fetch(`${baseUrl}/api/metadata`, {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ paths: [], pad: 'x'.repeat(600 * 1024) }),
    })
    expect(response.status).toBe(413)
  })

  it('rejects malformed JSON', async () => {
    const response = await fetch(`${baseUrl}/api/metadata`, {
      method: 'POST',
      headers: CSRF,
      body: '{not json',
    })
    expect(response.status).toBe(400)
  })
})

describe('route(): unmatched API and media paths', () => {
  it('404s unknown /api/* and /media/* instead of serving index.html', async () => {
    const apiMiss = await fetch(`${baseUrl}/api/definitely-not-a-route`)
    expect(apiMiss.status).toBe(404)
    expect(apiMiss.headers.get('content-type')).toContain('application/json')
    expect(await apiMiss.json()).toEqual({ error: 'Not found' })
    const mediaMiss = await fetch(`${baseUrl}/media/definitely-not-a-route`)
    expect(mediaMiss.status).toBe(404)
    expect(await mediaMiss.json()).toEqual({ error: 'Not found' })
  })
})

describe('media edge cases', () => {
  it('404s the thumb fallback when the original vanishes mid-request', async () => {
    const victim = path.join(root, 'vanish.jpg')
    fs.writeFileSync(victim, Buffer.from('definitely-not-a-jpeg'))
    const origStat = fs.promises.stat.bind(fs.promises)
    let deleted = false
    const statSpy = vi.spyOn(fs.promises, 'stat').mockImplementation(async (p, opts) => {
      if (!deleted && String(p).toLowerCase() === victim.toLowerCase()) {
        deleted = true
        fs.rmSync(victim, { force: true })
      }
      return origStat(p, opts)
    })
    try {
      const thumbRes = await fetch(`${baseUrl}/media/thumb?path=/vanish.jpg`)
      expect(thumbRes.status).toBe(404)
      expect(await thumbRes.json()).toEqual({ error: 'Not found' })
    } finally {
      statSpy.mockRestore()
      fs.rmSync(victim, { force: true })
    }
  })

  it('304s /media/original when If-None-Match matches the stat etag', async () => {
    const first = await fetch(`${baseUrl}/media/original?path=/small.png`)
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    await first.text()
    const second = await fetch(`${baseUrl}/media/original?path=/small.png`, {
      headers: { 'If-None-Match': etag as string },
    })
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag)
  })

  it('304s /media/original for weak, comma-list, and wildcard If-None-Match', async () => {
    const first = await fetch(`${baseUrl}/media/original?path=/small.png`)
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag') as string
    expect(etag).toBeTruthy()
    await first.text()

    // Weak comparison: an optional W/ prefix on either side is ignored.
    const weak = await fetch(`${baseUrl}/media/original?path=/small.png`, {
      headers: { 'If-None-Match': `W/${etag}` },
    })
    expect(weak.status).toBe(304)
    expect(weak.headers.get('etag')).toBe(etag)
    // The 304 rides the same cache policy as the 200 (no identity here).
    expect(weak.headers.get('cache-control')).toBe('no-cache')

    const list = await fetch(`${baseUrl}/media/original?path=/small.png`, {
      headers: { 'If-None-Match': `"other", ${etag}` },
    })
    expect(list.status).toBe(304)

    const wildcard = await fetch(`${baseUrl}/media/original?path=/small.png`, {
      headers: { 'If-None-Match': '*' },
    })
    expect(wildcard.status).toBe(304)
  })

  it('404s /media/original for a directory named folder.jpg', async () => {
    const dir = path.join(root, 'folder.jpg')
    fs.mkdirSync(dir, { recursive: true })
    try {
      // The extension says image, the stat says directory: a clean 404, not
      // a 500 from EISDIR or a 200 streaming directory bytes.
      const response = await fetch(`${baseUrl}/media/original?path=/folder.jpg`)
      expect(response.status).toBe(404)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('POST /api/previews/warm', () => {
  it('rejects batches over the 500-item cap', async () => {
    const items = Array.from({ length: 501 }, () => ({ path: '/small.jpg', mtime: 1, size: 1 }))
    const response = await postJson('/api/previews/warm', { items })
    expect(response.status).toBe(400)
  })
})

describe('static SPA: conditional requests', () => {
  it('returns 304 with ETag and Cache-Control when If-None-Match matches', async () => {
    const first = await fetch(`${baseUrl}/assets/app.js`)
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    await first.text()
    const second = await fetch(`${baseUrl}/assets/app.js`, { headers: { 'If-None-Match': etag as string } })
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag)
    expect(second.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await second.text()).toBe('')
  })

  it('returns 304 for weak, comma-list, and wildcard If-None-Match on static assets', async () => {
    const first = await fetch(`${baseUrl}/assets/app.js`)
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag') as string
    expect(etag).toBeTruthy()
    await first.text()
    for (const header of [`W/${etag}`, `"other", ${etag}`, '*']) {
      const response = await fetch(`${baseUrl}/assets/app.js`, { headers: { 'If-None-Match': header } })
      expect(response.status).toBe(304)
      expect(response.headers.get('etag')).toBe(etag)
      expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    }
  })
})

describe('watcher-hub: re-arm after fs.watch failure', () => {
  it('re-arms a dead handle automatically while subscribers remain', async () => {
    const dir = makeTmpDir('pb-hub-rearm-')
    const hub = createWatcherHub({ rearmMs: 30 })
    const realWatch = fs.watch.bind(fs)
    // Holder object: a plain `let` narrowed to null across the mock callback.
    const live: { watcher: fs.FSWatcher | null } = { watcher: null }
    const spy = vi.spyOn(fs, 'watch').mockImplementation(((
      target: fs.PathLike,
      listener?: (eventType: string, filename: string | Buffer | null) => void,
    ) => {
      const watcher = realWatch(target, listener)
      live.watcher = watcher
      return watcher
    }) as typeof fs.watch)
    try {
      const events: string[] = []
      const unsubscribe = hub.subscribe(dir, (event: { type: string }) => events.push(event.type))
      expect(hub.activeWatcherCount()).toBe(1)
      // The handle dies (network drop, unmount): the entry keeps its
      // subscribers but drops the dead handle.
      live.watcher?.emit('error', new Error('watch died'))
      expect(hub.activeWatcherCount()).toBe(0)
      // One debounced retry re-arms the watcher without any caller action.
      await waitFor(() => hub.activeWatcherCount() === 1, 2000)
      // Changes still flow through the re-armed watcher.
      fs.writeFileSync(path.join(dir, 'after-rearm.txt'), 'x')
      await waitFor(() => events.includes('change'), 2000)
      unsubscribe()
      expect(hub.activeWatcherCount()).toBe(0)
    } finally {
      spy.mockRestore()
      hub.closeAll()
    }
  })

  it('re-arms after the initial fs.watch throw', async () => {
    const dir = makeTmpDir('pb-hub-throw-')
    const hub = createWatcherHub({ rearmMs: 30 })
    const realWatch = fs.watch.bind(fs)
    let throwOnce = true
    let calls = 0
    const spy = vi.spyOn(fs, 'watch').mockImplementation(((
      target: fs.PathLike,
      listener?: (eventType: string, filename: string | Buffer | null) => void,
    ) => {
      calls++
      if (throwOnce) {
        throwOnce = false
        throw new Error('spawn ENOSPC')
      }
      return realWatch(target, listener)
    }) as typeof fs.watch)
    try {
      const unsubscribe = hub.subscribe(dir, () => {})
      // The first arm failed: subscribers stay connected with no handle.
      expect(hub.activeWatcherCount()).toBe(0)
      expect(calls).toBe(1)
      await waitFor(() => hub.activeWatcherCount() === 1, 2000)
      expect(calls).toBe(2)
      unsubscribe()
      expect(hub.activeWatcherCount()).toBe(0)
    } finally {
      spy.mockRestore()
      hub.closeAll()
    }
  })

  it('clears a pending re-arm on zero-ref close and closeAll', async () => {
    const dir = makeTmpDir('pb-hub-close-')
    const hub = createWatcherHub({ rearmMs: 50 })
    const realWatch = fs.watch.bind(fs)
    let calls = 0
    const live: { watcher: fs.FSWatcher | null } = { watcher: null }
    const spy = vi.spyOn(fs, 'watch').mockImplementation(((
      target: fs.PathLike,
      listener?: (eventType: string, filename: string | Buffer | null) => void,
    ) => {
      calls++
      const watcher = realWatch(target, listener)
      live.watcher = watcher
      return watcher
    }) as typeof fs.watch)
    try {
      const unsubscribe = hub.subscribe(dir, () => {})
      expect(calls).toBe(1)
      live.watcher?.emit('error', new Error('dead'))
      // Zero-ref close and closeAll must cancel the pending retry outright.
      unsubscribe()
      hub.closeAll()
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(calls).toBe(1)
      expect(hub.activeWatcherCount()).toBe(0)
    } finally {
      spy.mockRestore()
      hub.closeAll()
    }
  })
})

describe('web-bridge: SSE ordering, error contracts, timeouts', () => {
  const FAKE_CONFIG = {
    version: '9.9.9-test',
    rootLabel: 'Photos',
    readOnly: false,
    capabilities: {
      browseSubdirs: true,
      tags: true,
      rename: false,
      trash: false,
      reveal: false,
      dragOut: false,
      autoUpdate: false,
      download: true,
    },
  }

  class FakeEventSource {
    static instances: FakeEventSource[] = []
    url: string
    closed = false
    constructor(url: string) {
      this.url = url
      FakeEventSource.instances.push(this)
    }
    addEventListener(): void {}
    close(): void {
      this.closed = true
    }
  }

  function stubBrowserGlobals(): void {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { documentElement: { dataset: {} } })
    vi.stubGlobal('navigator', {})
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    FakeEventSource.instances = []
  })

  it('does not re-point the SSE watcher when a load fails', async () => {
    stubBrowserGlobals()
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.startsWith('/api/directory?path=%2Ffirst')) {
          return new Response(JSON.stringify({ ok: true, images: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: false, code: 'scan-failed', message: 'Could not scan the directory.' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )
    const api = installWebBridge()
    api.onDirectoryChanged(() => {})
    const first = await api.loadDirectory('/first')
    expect(first.ok).toBe(true)
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.instances[0]?.url).toContain(encodeURIComponent('/first'))
    const second = await api.loadDirectory('/second')
    expect(second.ok).toBe(false)
    // The failed load left the stream alone: no new EventSource, none closed.
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.instances[0]?.closed).toBe(false)
  })

  it('updateTags resolves to { ok: false } when the POST fails', async () => {
    stubBrowserGlobals()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === '/api/config') {
          return new Response(JSON.stringify(FAKE_CONFIG), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ message: 'disk full' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )
    const api = installWebBridge()
    const result = await api.updateTags!('/', { names: ['a.jpg'], add: ['x'] })
    expect(result).toEqual({ ok: false, message: 'disk full' })
  })

  it('updateTags resolves to { ok: false } when fetch rejects', async () => {
    stubBrowserGlobals()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === '/api/config') {
          return new Response(JSON.stringify(FAKE_CONFIG), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        throw new TypeError('Failed to fetch')
      }),
    )
    const api = installWebBridge()
    const result = await api.updateTags!('/', { names: ['a.jpg'] })
    expect(result).toEqual({ ok: false, message: 'Failed to fetch' })
  })

  it('apiFetch aborts a hung request after the 30s timeout', async () => {
    stubBrowserGlobals()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('The operation was aborted.')))
          }),
      ),
    )
    const api = installWebBridge()
    vi.useFakeTimers()
    try {
      const assertion = expect(api.readTagIndex('/')).rejects.toThrow('The operation was aborted.')
      await vi.advanceTimersByTimeAsync(30_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})
