import { parseArgs } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { configureCacheRuntime } from '../electron/cache-runtime.js'
import { cleanupPreviewCache } from '../electron/preview-cache.js'
import { cleanupThumbnailCache } from '../electron/thumbnail-cache.js'
import { flushMetadataCache, initMetadataCache } from '../electron/metadata-cache.js'
import { createDarkframeServer } from './app.js'

// CLI entry point: node:util parseArgs (zero third-party parser), the exact
// flag/env table from docs §3.1, realpath'd root, and the cache runtime wiring
// (cache dir + sharp budget) that the shared cache modules read at call time.

export interface ServerConfig {
  root: string
  rootLabel: string
  host: string
  port: number
  cacheDir: string
  cacheMaxMb: number
  concurrency: number
  token?: string
  readOnly: boolean
  allowCidr?: string
}

const OPTION_DEFS = {
  root: { type: 'string' },
  host: { type: 'string' },
  port: { type: 'string' },
  'cache-dir': { type: 'string' },
  'cache-max-mb': { type: 'string' },
  concurrency: { type: 'string' },
  token: { type: 'string' },
  'read-only': { type: 'boolean' },
  'allow-cidr': { type: 'string' },
  'root-label': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

const USAGE = `Darkframe headless server

Usage: node dist-server/server/cli.js --root <path> [options]

  --root <path>          Photo root directory (required; env DARKFRAME_ROOT)
  --host <ip>            Listen address (default 0.0.0.0; env DARKFRAME_HOST)
  --port <num>           Listen port (default 4173; env DARKFRAME_PORT)
  --cache-dir <path>     Cache directory (default <tmp>/darkframe-cache;
                         env DARKFRAME_CACHE_DIR)
  --cache-max-mb <num>   Preview cache LRU cap in MB (default 2048;
                         env DARKFRAME_CACHE_MAX_MB)
  --concurrency <num>    Decode concurrency (default 2; env DARKFRAME_CONCURRENCY)
  --token <secret>       Optional passphrase gate (env DARKFRAME_TOKEN)
  --read-only            Disable _tags.json writes (env DARKFRAME_READ_ONLY)
  --allow-cidr <list>    Comma-separated CIDR override, or 'any'
                         (env DARKFRAME_ALLOW_CIDR)
  --root-label <name>    Display name for '/' (env DARKFRAME_ROOT_LABEL)
  -h, --help             Show this help
`

function envString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function envBoolean(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = envString(env, name)?.toLowerCase()
  return value === '1' || value === 'true' || value === 'yes' || value === 'on'
}

function parsePositiveInt(value: string, flag: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer, got '${value}'.`)
  }
  return parsed
}

export type CliResolution = { ok: true; config: ServerConfig } | { ok: false; error: string }

/**
 * Pure argument resolution: flags win over environment variables, which win
 * over defaults. The root is realpath'd here so every sandbox comparison runs
 * against the canonical spelling; a missing or non-directory root is an error
 * (the caller exits non-zero).
 */
export function resolveCliConfig(argv: string[], env: NodeJS.ProcessEnv): CliResolution {
  let flags: Record<string, string | boolean | undefined>
  try {
    const parsed = parseArgs({ args: argv, options: OPTION_DEFS, strict: true, allowPositionals: false })
    flags = parsed.values as Record<string, string | boolean | undefined>
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid command-line arguments.' }
  }

  if (flags.help === true) {
    return { ok: false, error: '__help__' }
  }

  const rootFlag = flags.root
  const rootInput = typeof rootFlag === 'string' ? rootFlag : envString(env, 'DARKFRAME_ROOT')
  if (rootInput === undefined) {
    return { ok: false, error: 'Missing --root <path> (or DARKFRAME_ROOT).' }
  }
  let realRoot: string
  try {
    realRoot = fs.realpathSync(rootInput)
  } catch {
    return { ok: false, error: `--root does not exist: ${rootInput}` }
  }
  let rootStats: fs.Stats
  try {
    rootStats = fs.statSync(realRoot)
  } catch {
    return { ok: false, error: `--root is not accessible: ${rootInput}` }
  }
  if (!rootStats.isDirectory()) {
    return { ok: false, error: `--root is not a directory: ${rootInput}` }
  }

  const host = typeof flags.host === 'string' ? flags.host : envString(env, 'DARKFRAME_HOST') ?? '0.0.0.0'

  const portText = typeof flags.port === 'string' ? flags.port : envString(env, 'DARKFRAME_PORT') ?? '4173'
  let port: number
  try {
    port = parsePositiveInt(portText, '--port')
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid --port.' }
  }
  if (port > 65535) {
    return { ok: false, error: `--port must be at most 65535, got ${port}.` }
  }

  const cacheDir =
    typeof flags['cache-dir'] === 'string'
      ? flags['cache-dir']
      : envString(env, 'DARKFRAME_CACHE_DIR') ?? path.join(os.tmpdir(), 'darkframe-cache')

  const cacheMaxMbText =
    typeof flags['cache-max-mb'] === 'string' ? flags['cache-max-mb'] : envString(env, 'DARKFRAME_CACHE_MAX_MB') ?? '2048'
  let cacheMaxMb: number
  try {
    cacheMaxMb = parsePositiveInt(cacheMaxMbText, '--cache-max-mb')
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid --cache-max-mb.' }
  }

  const concurrencyText =
    typeof flags.concurrency === 'string' ? flags.concurrency : envString(env, 'DARKFRAME_CONCURRENCY') ?? '2'
  let concurrency: number
  try {
    concurrency = parsePositiveInt(concurrencyText, '--concurrency')
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid --concurrency.' }
  }

  const token = typeof flags.token === 'string' ? flags.token : envString(env, 'DARKFRAME_TOKEN')

  const readOnly = flags['read-only'] === true || envBoolean(env, 'DARKFRAME_READ_ONLY')

  const allowCidr =
    typeof flags['allow-cidr'] === 'string' ? flags['allow-cidr'] : envString(env, 'DARKFRAME_ALLOW_CIDR')

  const rootLabel =
    typeof flags['root-label'] === 'string'
      ? flags['root-label']
      : envString(env, 'DARKFRAME_ROOT_LABEL') ?? path.basename(realRoot)

  return {
    ok: true,
    config: {
      root: realRoot,
      rootLabel,
      host,
      port,
      cacheDir,
      cacheMaxMb,
      concurrency,
      token,
      readOnly,
      allowCidr,
    },
  }
}

const CLEANUP_INTERVAL_MS = 10 * 60 * 1000

export async function main(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const resolution = resolveCliConfig(argv, env)
  if (!resolution.ok) {
    if (resolution.error === '__help__') {
      process.stdout.write(USAGE)
      return
    }
    console.error(resolution.error)
    console.error(USAGE)
    process.exitCode = 1
    return
  }
  const config = resolution.config

  // Wire the shared cache runtime before any cache call: headless Node has no
  // nativeImage, so the fallbacks are omitted and sharp carries the budget.
  configureCacheRuntime({
    getCacheRootDir: () => config.cacheDir,
    sharpOptions: {
      concurrency: config.concurrency,
      cacheMemoryMb: 32,
      cacheItems: 50,
    },
  })
  fs.mkdirSync(config.cacheDir, { recursive: true })
  // Load the metadata cache so cached dimensions survive across restarts.
  await initMetadataCache()

  // Preview + thumbnail cache LRU: enforce the caps at startup, then
  // periodically — a long browsing session would otherwise push both caches
  // past their budgets with no eviction until restart.
  const maxBytes = config.cacheMaxMb * 1024 * 1024
  void cleanupPreviewCache(maxBytes).catch(() => {})
  void cleanupThumbnailCache().catch(() => {})
  const cleanupTimer = setInterval(() => {
    void cleanupThumbnailCache().catch(() => {})
    void cleanupPreviewCache(maxBytes).catch(() => {})
  }, CLEANUP_INTERVAL_MS)
  cleanupTimer.unref?.()

  const app = createDarkframeServer({
    root: config.root,
    rootLabel: config.rootLabel,
    concurrency: config.concurrency,
    token: config.token,
    readOnly: config.readOnly,
    allowCidr: config.allowCidr,
  })

  let port: number
  try {
    port = await app.listen(config.port, config.host)
  } catch (error) {
    console.error('Failed to listen:', error instanceof Error ? error.message : error)
    process.exitCode = 1
    return
  }

  const displayHost = config.host === '0.0.0.0' ? 'localhost' : config.host
  console.log(`Darkframe serving ${config.rootLabel} (${config.root}) at http://${displayHost}:${port}`)
  if (config.token) {
    console.log('Token auth enabled (session cookie df_session).')
  }
  if (config.readOnly) {
    console.log('Read-only mode: _tags.json writes disabled.')
  }

  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    clearInterval(cleanupTimer)
    // Flush the metadata cache before the sockets close so the last session's
    // dimensions are not lost on SIGINT/SIGTERM.
    void flushMetadataCache().finally(() => {
      void app.close().then(
        () => process.exit(0),
        () => process.exit(1),
      )
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url
if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error('Fatal:', error)
    process.exitCode = 1
  })
}
