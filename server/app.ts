import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  createPbprevHandler,
  createPbthumbHandler,
  type ProtocolDeps,
} from '../electron/protocols.js'
import { createScheduler } from '../electron/scheduler.js'
import { createPreviewWarmer } from '../electron/warming.js'
import { loadImageDimensions, loadMetadata, scanDirectory } from '../electron/scan.js'
import { readExifMetadata } from '../electron/exif.js'
import { getThumbnailJpeg, readThumbnailByIdentity } from '../electron/thumbnail-cache.js'
import { getPreviewJpeg, hasPreviewByIdentity, readPreviewByIdentity } from '../electron/preview-cache.js'
import { isImageFile } from '../electron/file-types.js'
import { getMimeType, mapWithConcurrency } from '../electron/utils.js'
import type { DirectoryLoadResult, TagIndex } from '../electron/types.js'
import { createPathSandbox, isSystemOrHiddenSegment, SandboxError, type PathSandbox } from './path-sandbox.js'
import { createIpAllowlist, createTokenAuth, isCsrfSafe, type IpAllowlist, type TokenAuth } from './security.js'
import { createWatcherHub, type WatcherHub } from './watcher-hub.js'
import { createTagStore, normalizeTagList, type TagStore, type TagUpdateResult } from '../electron/tags-store.js'

// The headless HTTP server: a pure createDarkframeServer(options) factory over
// node:http, reusing the exact shared core the Electron app uses (scan, exif,
// tags-write, scheduler, warming, watcher, protocols, the three caches). Zero
// framework, zero database, zero Electron. Routes mirror docs §3.4 one-for-one.

export interface DarkframeServerOptions {
  /** Real (realpath'd) photo root served as virtual '/'. */
  root: string
  /** Display name for '/' (defaults to the root's basename). */
  rootLabel?: string
  /** Decode concurrency passed to createScheduler (default 2). */
  concurrency?: number
  /** Optional shared passphrase enabling the session-cookie gate. */
  token?: string
  /** Disables _tags.json writes (tags & favorites become read-only). */
  readOnly?: boolean
  /** Raw --allow-cidr value; undefined keeps the private-network defaults. */
  allowCidr?: string
  /** Directory holding the compiled SPA (dist/). */
  staticDir?: string
  /** Version reported by GET /api/config. */
  version?: string
  /** Test seam: inject a watcher hub to observe watcher lifecycle. */
  watcherHub?: WatcherHub
}

export interface DarkframeServer {
  server: http.Server
  /** Binds the socket; resolves the actual port (0 → ephemeral). */
  listen(port?: number, host?: string): Promise<number>
  /** Closes watchers and the server, releasing keep-alive connections. */
  close(): Promise<void>
  /** Test seam: live fs.watch handles currently open. */
  activeWatcherCount(): number
}

const MAX_JSON_BODY_BYTES = 512 * 1024
const MAX_METADATA_BATCH = 1000
const MAX_DIMENSIONS_BATCH = 500
const MAX_WARM_BATCH = 500
const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable'

const STATIC_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

class BodyError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'BodyError'
    this.status = status
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

function sendError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message })
}

// One ETag spelling for every byte-serving route: size plus rounded mtime in
// hex. Shared by fetchOriginalFile, handleMediaOriginal, and serveStatic so a
// conditional request always compares against the same digest.
function etagFor(stats: { size: number; mtimeMs: number }): string {
  return `"${stats.size.toString(16)}-${Math.round(stats.mtimeMs).toString(16)}"`
}

// RFC 9110 §8.8.3.2 If-None-Match: a comma-separated list of entity tags or
// '*'; comparison is weak, so an optional W/ prefix on either side is ignored.
function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (header === undefined) {
    return false
  }
  const bare = etag.startsWith('W/') ? etag.slice(2) : etag
  for (const part of header.split(',')) {
    const candidate = part.trim()
    if (candidate === '*') {
      return true
    }
    const bareCandidate = candidate.startsWith('W/') ? candidate.slice(2) : candidate
    if (bareCandidate === bare) {
      return true
    }
  }
  return false
}

// pipeline() rejects with these when the client hangs up mid-transfer or the
// destination is torn down: neither is a server error worth reporting.
function isStreamTeardown(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ERR_STREAM_DESTROYED'
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    total += buffer.length
    if (total > MAX_JSON_BODY_BYTES) {
      throw new BodyError(413, 'Request body exceeds the 512 KB limit.')
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf-8')
  if (text.trim().length === 0) {
    return {}
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new BodyError(400, 'Request body is not valid JSON.')
  }
}

async function sendWebResponse(
  res: http.ServerResponse,
  response: Response,
  extraHeaders?: Record<string, string>,
): Promise<void> {
  // The client hung up before the handler got here: cancel the body instead
  // of leaking a half-read stream.
  if (res.destroyed || res.closed) {
    void response.body?.cancel().catch(() => {})
    return
  }
  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    headers[key] = value
  })
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers[key.toLowerCase()] = value
    }
  }
  res.writeHead(response.status, headers)
  if (!response.body) {
    res.end()
    return
  }
  const nodeStream = Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0])
  try {
    await pipeline(nodeStream, res)
  } catch (error) {
    if (res.destroyed || res.closed || isStreamTeardown(error)) {
      // Client aborted mid-transfer: pipeline already tore the source down;
      // nothing left to clean up or report.
      return
    }
    // A real transfer error after the headers are out: destroy the response
    // so the client never hangs waiting for Content-Length bytes.
    res.destroy()
  }
}

function resolveDefaultVersion(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(moduleDir, '..', 'package.json'),
    path.resolve(moduleDir, '..', '..', 'package.json'),
  ]
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as { version?: unknown }
      if (typeof parsed.version === 'string') {
        return parsed.version
      }
    } catch {
      // Try the next candidate.
    }
  }
  return '0.0.0'
}

function resolveDefaultStaticDir(): string | undefined {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.resolve(moduleDir, '..', 'dist'), path.resolve(moduleDir, '..', '..', 'dist')]
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) {
        return candidate
      }
    } catch {
      // Try the next candidate.
    }
  }
  return undefined
}

export function createDarkframeServer(options: DarkframeServerOptions): DarkframeServer {
  // Resolve once, exactly like the CLI: the sandbox compares every realpath
  // against this root, so an unresolved root (a symlinked tmpdir on some CI
  // runners) would make every inside-root path look like an escape.
  const root = fs.realpathSync(options.root)
  const rootLabel = options.rootLabel ?? path.basename(root)
  const readOnly = options.readOnly === true
  const concurrency = options.concurrency ?? 2
  const version = options.version ?? resolveDefaultVersion()
  const staticDir = options.staticDir !== undefined ? options.staticDir : resolveDefaultStaticDir()

  const sandbox: PathSandbox = createPathSandbox(root)
  const allowlist: IpAllowlist = createIpAllowlist(options.allowCidr)
  const auth: TokenAuth = createTokenAuth(options.token)
  const watcherHub: WatcherHub = options.watcherHub ?? createWatcherHub()
  const tagStore: TagStore = createTagStore({
    suppress: (realDir, ms) => watcherHub.suppressFor(realDir, ms),
  })

  const scheduleDecode = createScheduler(concurrency)

  async function fetchOriginalFile(filePath: string, preStats?: fs.Stats): Promise<Response> {
    // preStats lets the caller that already stat'd the file (the 304 check in
    // handleMediaOriginal) hand its stats over instead of paying a second stat.
    const stats = preStats ?? (await fsp.stat(filePath))
    if (!stats.isFile()) {
      return new Response('Not found', { status: 404 })
    }
    const stream = fs.createReadStream(filePath)
    const body = Readable.toWeb(stream) as unknown as ReadableStream
    const headers = new Headers()
    headers.set('content-type', getMimeType(path.extname(filePath).toLowerCase()))
    headers.set('content-length', String(stats.size))
    headers.set('etag', etagFor(stats))
    headers.set('cache-control', 'no-cache')
    return new Response(body, { status: 200, headers })
  }

  const protocolDeps: ProtocolDeps = {
    isImageFile,
    fetchOriginalFile,
    scheduleDecode,
    getThumbnailJpeg: (filePath) => getThumbnailJpeg(filePath),
    getPreviewJpeg: (filePath) => getPreviewJpeg(filePath),
    readThumbnailByIdentity,
    readPreviewByIdentity,
  }

  const pbthumbHandler = createPbthumbHandler(protocolDeps)
  const pbprevHandler = createPbprevHandler(protocolDeps)
  const warmer = createPreviewWarmer({
    hasPreviewByIdentity,
    scheduleDecode,
    getPreviewJpeg: (filePath) => getPreviewJpeg(filePath),
  })

  function mediaRequest(url: URL, realPath: string): Request {
    const target = new URL(url.toString())
    target.searchParams.set('path', realPath)
    return new Request(target.toString())
  }

  // -------------------------------------------------------------------------
  // Route handlers
  // -------------------------------------------------------------------------

  async function handleConfig(res: http.ServerResponse): Promise<void> {
    sendJson(res, 200, {
      version,
      rootLabel,
      readOnly,
      capabilities: {
        browseSubdirs: true,
        tags: !readOnly,
        rename: false,
        trash: false,
        reveal: false,
        dragOut: false,
        autoUpdate: false,
        download: true,
      },
    })
  }

  async function handleAuthStatus(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    sendJson(res, 200, {
      authRequired: auth.authRequired,
      authenticated: auth.isAuthenticated(req.headers.cookie),
    })
  }

  async function handleAuthLogin(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    const body = (await readJsonBody(req)) as { token?: unknown }
    const provided = typeof body.token === 'string' ? body.token : ''
    // Timing-safe comparison against the configured token.
    const expected = options.token ?? ''
    // Compare UTF-8 BYTE lengths, not UTF-16 code units: a multi-byte
    // character makes the buffers differ in byte length and timingSafeEqual
    // would throw RangeError instead of returning false.
    const providedBytes = Buffer.from(provided, 'utf8')
    const expectedBytes = Buffer.from(expected, 'utf8')
    const ok =
      expectedBytes.length > 0 &&
      providedBytes.length === expectedBytes.length &&
      crypto.timingSafeEqual(providedBytes, expectedBytes)
    if (!ok) {
      sendJson(res, 401, { ok: false, message: 'Invalid token.' })
      return
    }
    const forwardedProto = req.headers['x-forwarded-proto']
    auth.setSessionCookie(res, {
      encrypted: (req.socket as { encrypted?: boolean }).encrypted === true,
      forwardedProto: typeof forwardedProto === 'string' ? forwardedProto : undefined,
    })
    sendJson(res, 200, { ok: true })
  }

  async function handleAuthLogout(res: http.ServerResponse): Promise<void> {
    auth.clearSessionCookie(res)
    sendJson(res, 200, { ok: true })
  }

  async function handleDirs(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? '/'
    const realDir = await sandbox.toReal(virtualPath)
    let stats: fs.Stats
    try {
      stats = await fsp.stat(realDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        sandbox.invalidateDir(path.dirname(realDir))
        sendError(res, 404, 'No such directory.')
        return
      }
      throw error
    }
    if (!stats.isDirectory()) {
      sendError(res, 400, 'The selected path is not a directory.')
      return
    }
    const entries = await fsp.readdir(realDir, { withFileTypes: true })
    const visible = entries.filter((entry) => !isSystemOrHiddenSegment(entry.name))
    // Bounded parallelism: each child probe is a stat plus a readdir on a
    // possibly network share; a serial loop made deep folders feel dead.
    const resolved = await mapWithConcurrency(visible, 16, async (entry) => {
      const name = entry.name
      let isDirectory = entry.isDirectory()
      if (!isDirectory && entry.isSymbolicLink()) {
        try {
          isDirectory = (await fsp.stat(path.join(realDir, name))).isDirectory()
        } catch {
          return null
        }
      }
      if (!isDirectory) {
        return null
      }
      const realChild = path.join(realDir, name)
      let resolvedChild: string
      try {
        // Sync realpath: the async form expands Windows 8.3 temp names to the
        // long spelling, which sandbox.contains would then reject.
        resolvedChild = fs.realpathSync(realChild)
      } catch {
        return null
      }
      if (!sandbox.contains(resolvedChild)) {
        return null
      }
      let hasSubdirs: boolean | undefined
      try {
        const children = await fsp.readdir(resolvedChild, { withFileTypes: true })
        hasSubdirs = children.some(
          (child) =>
            (child.isDirectory() || child.isSymbolicLink()) && !isSystemOrHiddenSegment(child.name),
        )
      } catch {
        hasSubdirs = undefined
      }
      const virtualChild = sandbox.realToVirtual(resolvedChild)
      return hasSubdirs === undefined ? { name, path: virtualChild } : { name, path: virtualChild, hasSubdirs }
    })
    const dirs = resolved.filter((dir): dir is { name: string; path: string; hasSubdirs?: boolean } => dir !== null)
    dirs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    const parent = virtualPath === '/' ? null : parentVirtualPath(virtualPath)
    sendJson(res, 200, { path: virtualPath, parent, dirs })
  }

  function parentVirtualPath(virtualPath: string): string | null {
    const trimmed = virtualPath.replace(/\/+$/, '')
    const separator = trimmed.lastIndexOf('/')
    if (separator <= 0) {
      return '/'
    }
    return trimmed.slice(0, separator)
  }

  async function handleDirectory(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? '/'
    let realDir: string
    try {
      realDir = await sandbox.toReal(virtualPath)
    } catch (error) {
      if (error instanceof SandboxError) {
        // DirectoryLoadResult's failure branch, not the generic error shape.
        sendJson(res, error.status, { ok: false, code: error.code, message: error.message })
        return
      }
      throw error
    }
    let images
    try {
      images = await scanDirectory(realDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // Full error server-side; the client gets a generic message so an EACCES
      // never exposes the host path.
      console.error('Failed to scan directory:', error)
      sendJson(res, code === 'ENOENT' ? 404 : 400, {
        ok: false,
        code: code ?? 'scan-failed',
        message: 'Could not scan the directory.',
      })
      return
    }
    const result: DirectoryLoadResult = {
      ok: true,
      images: images.map((item) => ({ ...item, path: sandbox.realToVirtual(item.path) })),
    }
    sendJson(res, 200, result)
  }

  async function resolvePathBatch(body: unknown, field: string, max: number): Promise<string[]> {
    if (typeof body !== 'object' || body === null || !Array.isArray((body as Record<string, unknown>)[field])) {
      throw new BodyError(400, `Expected an array of '${field}'.`)
    }
    const paths = (body as Record<string, unknown>)[field] as unknown[]
    if (paths.length > max) {
      throw new BodyError(400, `Too many '${field}' entries (max ${max}).`)
    }
    for (const entry of paths) {
      if (typeof entry !== 'string') {
        throw new BodyError(400, `Every '${field}' entry must be a string.`)
      }
    }
    // Bounded parallelism: the sandbox's realpath cache absorbs repeat
    // lookups, and the remaining misses are independent realpaths that can
    // overlap instead of serialising a 1000-entry batch.
    return mapWithConcurrency(paths as string[], 16, (entry) => sandbox.toReal(entry))
  }

  async function handleMetadata(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    const body = await readJsonBody(req)
    const realPaths = await resolvePathBatch(body, 'paths', MAX_METADATA_BATCH)
    const results = await loadMetadata(realPaths)
    sendJson(
      res,
      200,
      results.map((result) => ({ ...result, path: sandbox.realToVirtual(result.path) })),
    )
  }

  async function handleDimensions(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    const body = await readJsonBody(req)
    const realPaths = await resolvePathBatch(body, 'paths', MAX_DIMENSIONS_BATCH)
    const results = await loadImageDimensions(realPaths)
    sendJson(
      res,
      200,
      results.map((result) => ({ ...result, path: sandbox.realToVirtual(result.path) })),
    )
  }

  async function handleWarmPreviews(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    const body = await readJsonBody(req)
    if (typeof body !== 'object' || body === null || !Array.isArray((body as Record<string, unknown>).items)) {
      throw new BodyError(400, "Expected an array of 'items'.")
    }
    const items = (body as Record<string, unknown>).items as unknown[]
    if (items.length > MAX_WARM_BATCH) {
      throw new BodyError(400, `Too many 'items' entries (max ${MAX_WARM_BATCH}).`)
    }
    const warmItems = []
    for (const entry of items) {
      if (typeof entry !== 'object' || entry === null) {
        throw new BodyError(400, "Every 'items' entry must be an object.")
      }
      const record = entry as { path?: unknown; mtime?: unknown; size?: unknown }
      if (typeof record.path !== 'string') {
        throw new BodyError(400, "Every 'items' entry needs a string 'path'.")
      }
      const realPath = await sandbox.toReal(record.path)
      warmItems.push({
        path: realPath,
        mtime: typeof record.mtime === 'number' ? record.mtime : 0,
        size: typeof record.size === 'number' ? record.size : 0,
      })
    }
    warmer.warm(warmItems)
    sendJson(res, 200, { ok: true })
  }

  async function handleTags(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualDir = url.searchParams.get('dir') ?? '/'
    const realDir = await sandbox.toReal(virtualDir)
    const index: TagIndex | null = await tagStore.readTagIndex(realDir)
    sendJson(res, 200, index)
  }

  async function handleTagsUpdate(res: http.ServerResponse, req: http.IncomingMessage): Promise<void> {
    if (readOnly) {
      sendJson(res, 403, { ok: false, message: 'Server is in read-only mode.' })
      return
    }
    const body = (await readJsonBody(req)) as {
      dir?: unknown
      names?: unknown
      add?: unknown
      remove?: unknown
      favorite?: unknown
    }
    if (typeof body.dir !== 'string') {
      throw new BodyError(400, 'Expected a string dir.')
    }
    // The target directory must already exist: forWrite would resolve a
    // missing dir against its parent and let writes land in the wrong place.
    const realDir = await sandbox.toReal(body.dir)
    const names = Array.isArray(body.names)
      ? body.names.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      : []
    if (names.length === 0) {
      sendJson(res, 400, { ok: false, message: 'No images to update.' })
      return
    }
    const add = normalizeTagList(body.add)
    const remove = normalizeTagList(body.remove)
    const favorite = typeof body.favorite === 'boolean' ? body.favorite : undefined
    const result: TagUpdateResult = await tagStore.updateTags(realDir, { names, add, remove, favorite })
    sendJson(res, result.ok ? 200 : 500, result)
  }

  async function handleExif(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? ''
    const realPath = await sandbox.toReal(virtualPath)
    const metadata = await readExifMetadata(realPath)
    sendJson(res, 200, metadata)
  }

  async function handleMediaThumb(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? ''
    const realPath = await sandbox.toReal(virtualPath)
    // Only images reach the media pipeline: _tags.json, directories, and other
    // strays must 404 here instead of falling through to the original-bytes
    // fallback (which would stream them or throw EISDIR).
    if (!isImageFile(realPath)) {
      sendError(res, 404, 'Not an image.')
      return
    }
    const response = await pbthumbHandler(mediaRequest(url, realPath))
    if (response.status === 404) {
      // sharp could not decode this format and no nativeImage fallback exists
      // in headless Node: stream the original bytes so the browser still shows
      // something instead of a broken image icon.
      try {
        const fallback = await fetchOriginalFile(realPath)
        await sendWebResponse(res, fallback)
      } catch (error) {
        // The original vanished between the sandbox resolve and this stat: a
        // clean 404, not an unhandled ENOENT becoming HTTP 500.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          sendError(res, 404, 'Not found')
          return
        }
        throw error
      }
      return
    }
    await sendWebResponse(res, response)
  }

  async function handleMediaPreview(res: http.ServerResponse, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? ''
    const realPath = await sandbox.toReal(virtualPath)
    if (!isImageFile(realPath)) {
      sendError(res, 404, 'Not an image.')
      return
    }
    const response = await pbprevHandler(mediaRequest(url, realPath))
    await sendWebResponse(res, response)
  }

  async function handleMediaOriginal(res: http.ServerResponse, req: http.IncomingMessage, url: URL): Promise<void> {
    const virtualPath = url.searchParams.get('path') ?? ''
    const realPath = await sandbox.toReal(virtualPath)
    if (!isImageFile(realPath)) {
      sendError(res, 404, 'Not an image.')
      return
    }
    // One stat feeds the 304 check and the response body: no second stat. A
    // file that vanished between the sandbox resolve and here invalidates its
    // cached resolution instead of surfacing as a 500.
    let stats: fs.Stats
    try {
      stats = await fsp.stat(realPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        sandbox.invalidateDir(path.dirname(realPath))
        sendError(res, 404, 'Not found.')
        return
      }
      throw error
    }
    if (!stats.isFile()) {
      sendError(res, 404, 'Not an image.')
      return
    }
    const etag = etagFor(stats)
    // Content-addressed identities (positive v and sz) are immutable; the
    // sentinel or unversioned callers get no contract (mirrors pbimg). The
    // same policy rides the 304 so conditional reloads stay consistent.
    const hasIdentity = Number(url.searchParams.get('v')) > 0 && Number(url.searchParams.get('sz')) > 0
    const cacheControl = hasIdentity ? IMMUTABLE_ASSET_CACHE : 'no-cache'
    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl })
      res.end()
      return
    }
    let response: Response
    try {
      response = await fetchOriginalFile(realPath, stats)
    } catch {
      sendError(res, 404, 'Not found')
      return
    }
    const extraHeaders: Record<string, string> = { etag, 'cache-control': cacheControl }
    if (url.searchParams.get('download') === '1') {
      // RFC 5987: writeHead throws ERR_INVALID_CHAR on non-ASCII filenames and
      // a bare quote breaks the header, so pair an ASCII fallback with the
      // UTF-8 encoded form every modern browser prefers.
      const base = path.basename(realPath)
      const asciiFallback = base.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      extraHeaders['content-disposition'] =
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(base)}`
    }
    await sendWebResponse(res, response, extraHeaders)
  }

  async function handleEvents(res: http.ServerResponse, req: http.IncomingMessage, url: URL): Promise<void> {
    const virtualDir = url.searchParams.get('dir') ?? '/'
    const realDir = await sandbox.toReal(virtualDir)
    // The client may have hung up while the sandbox resolved the path: never
    // open a watcher for a stream nobody is reading.
    if (req.destroyed || res.closed) {
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    res.write(': connected\n\n')
    const unsubscribe = watcherHub.subscribe(realDir, (event) => {
      if (res.writableEnded) {
        return
      }
      if (event.type === 'change') {
        // A directory change may have created, removed, or re-pointed entries:
        // drop cached resolutions at or under it so the next toReal re-reads.
        sandbox.invalidateDir(realDir)
      }
      if (event.type === 'keepalive') {
        res.write(': keepalive\n\n')
        return
      }
      res.write(`event: change\ndata: ${JSON.stringify({ dir: virtualDir })}\n\n`)
    })
    // Cleanup on either side's close: unsubscribe is idempotent, so both
    // handlers can fire without double-decrementing the watcher refcount.
    const cleanup = (): void => {
      unsubscribe()
      if (!res.writableEnded) {
        res.end()
      }
    }
    res.once('close', cleanup)
    req.once('close', cleanup)
  }

  async function serveStatic(res: http.ServerResponse, req: http.IncomingMessage, pathname: string): Promise<void> {
    if (staticDir === undefined) {
      sendError(res, 404, 'No static directory configured.')
      return
    }
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      sendError(res, 400, 'Malformed path.')
      return
    }
    const relative = decoded.replace(/^\/+/, '')
    const candidate = path.resolve(staticDir, relative)
    const staticRoot = path.resolve(staticDir)
    if (candidate !== staticRoot && !candidate.startsWith(staticRoot + path.sep)) {
      sendError(res, 404, 'Not found.')
      return
    }
    // One stat for the common case: the candidate exists and is a file. Only
    // the SPA fallback (a miss or a directory) pays for a second stat.
    let filePath = candidate
    let stats: fs.Stats | null = null
    try {
      const first = await fsp.stat(candidate)
      if (first.isFile()) {
        stats = first
      } else {
        filePath = path.join(staticRoot, 'index.html')
      }
    } catch {
      // SPA fallback: unknown routes render index.html and let the router act.
      filePath = path.join(staticRoot, 'index.html')
    }
    if (stats === null) {
      try {
        stats = await fsp.stat(filePath)
      } catch {
        sendError(res, 404, 'Not found.')
        return
      }
    }
    const etag = etagFor(stats)
    const isAsset = filePath.startsWith(path.join(staticRoot, 'assets') + path.sep)
    const cacheControl = isAsset ? IMMUTABLE_ASSET_CACHE : 'no-cache'
    const ifNoneMatch = req.headers['if-none-match']
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl })
      res.end()
      return
    }
    // The client hung up during the stat/etag work: no stream to open.
    if (res.destroyed || res.closed) {
      return
    }
    try {
      const headers: Record<string, string> = {
        'Content-Type': STATIC_CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': String(stats.size),
        'Cache-Control': cacheControl,
        ETag: etag,
      }
      const stream = fs.createReadStream(filePath)
      res.writeHead(200, headers)
      await pipeline(stream, res)
    } catch (error) {
      if (res.destroyed || res.closed || isStreamTeardown(error)) {
        // Client aborted or the stream was torn down: nothing left to report.
        return
      }
      if (!res.headersSent) {
        sendError(res, 404, 'Not found.')
      } else {
        // Headers are already out: destroy so the client never hangs waiting
        // for Content-Length bytes that will never arrive.
        res.destroy()
      }
    }
  }

  // -------------------------------------------------------------------------
  // Request pipeline
  // -------------------------------------------------------------------------

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname
    const method = req.method ?? 'GET'

    // 1. IP allowlist — rejected before touching disk or auth.
    if (!allowlist.allows(req.socket.remoteAddress)) {
      sendError(res, 403, 'Forbidden')
      return
    }

    // 2. Token gate: /api/* (except /api/auth/*) and /media/* need a session;
    //    the static SPA still loads so the unlock screen can render.
    if (auth.authRequired && !auth.isAuthenticated(req.headers.cookie)) {
      const isAuthRoute = pathname.startsWith('/api/auth/')
      if ((pathname.startsWith('/api/') || pathname.startsWith('/media/')) && !isAuthRoute) {
        sendError(res, 401, 'Unauthorized')
        return
      }
    }

    // 3. CSRF guard on every POST.
    if (method === 'POST' && !isCsrfSafe(req.headers)) {
      sendError(res, 403, 'CSRF check failed.')
      return
    }

    if (method === 'GET') {
      if (pathname === '/api/config') {
        await handleConfig(res)
        return
      }
      if (pathname === '/api/auth/status') {
        await handleAuthStatus(res, req)
        return
      }
      if (pathname === '/api/dirs') {
        await handleDirs(res, url)
        return
      }
      if (pathname === '/api/directory') {
        await handleDirectory(res, url)
        return
      }
      if (pathname === '/api/tags') {
        await handleTags(res, url)
        return
      }
      if (pathname === '/api/exif') {
        await handleExif(res, url)
        return
      }
      if (pathname === '/media/thumb') {
        await handleMediaThumb(res, url)
        return
      }
      if (pathname === '/media/preview') {
        await handleMediaPreview(res, url)
        return
      }
      if (pathname === '/media/original') {
        await handleMediaOriginal(res, req, url)
        return
      }
      if (pathname === '/api/events') {
        await handleEvents(res, req, url)
        return
      }
      if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
        // Unknown API/media routes are JSON 404s, not the SPA's index.html.
        sendError(res, 404, 'Not found')
        return
      }
      await serveStatic(res, req, pathname)
      return
    }

    if (method === 'POST') {
      if (pathname === '/api/auth/login') {
        await handleAuthLogin(res, req)
        return
      }
      if (pathname === '/api/auth/logout') {
        await handleAuthLogout(res)
        return
      }
      if (pathname === '/api/metadata') {
        await handleMetadata(res, req)
        return
      }
      if (pathname === '/api/dimensions') {
        await handleDimensions(res, req)
        return
      }
      if (pathname === '/api/previews/warm') {
        await handleWarmPreviews(res, req)
        return
      }
      if (pathname === '/api/tags/update') {
        await handleTagsUpdate(res, req)
        return
      }
      sendError(res, 404, 'Not found.')
      return
    }

    sendError(res, 405, 'Method not allowed.')
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (error instanceof SandboxError) {
        sendError(res, error.status, error.message)
        return
      }
      if (error instanceof BodyError) {
        sendError(res, error.status, error.message)
        return
      }
      console.error('Unhandled server error:', error)
      sendError(res, 500, 'Internal server error.')
    })
  })

  async function listen(port = 4173, host = '0.0.0.0'): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, host)
    })
    const address = server.address()
    return typeof address === 'object' && address !== null ? address.port : port
  }

  async function close(): Promise<void> {
    watcherHub.closeAll()
    server.closeAllConnections?.()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
    // A /api/events request in flight during shutdown could re-subscribe
    // after the first closeAll: close again so no watcher leaks past shutdown.
    watcherHub.closeAll()
  }

  function activeWatcherCount(): number {
    return watcherHub.activeWatcherCount()
  }

  return { server, listen, close, activeWatcherCount }
}
