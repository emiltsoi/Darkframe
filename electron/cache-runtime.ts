// Pure-Node runtime configuration for the shared cache modules
// (metadata-cache, thumbnail-cache, preview-cache). Zero `electron` imports
// by design: the desktop shell (electron/main.ts) injects its userData root
// plus nativeImage fallback decoders at startup, and the headless web server
// (server/) injects its --cache-dir root plus sharp tuning. The cache modules
// only ever talk to this module, so the exact same code runs under Electron
// and under bare Node — see docs/WEB-SERVER-MVP-DESIGN.md §2.1.

export interface CacheRuntimeConfig {
  /** Base directory for metadata-cache-v2.json, thumbnails/, and previews/. */
  getCacheRootDir: () => string
  /** Optional fallback decoder (Electron injects nativeImage; headless Node omits it). */
  fallbackThumbnail?: (filePath: string, width: number, height: number) => Promise<Buffer | null>
  fallbackPreview?: (filePath: string, maxEdge: number) => Promise<Buffer | null>
  /** Optional sharp resource tuning applied once when sharp loads (used by server mode). */
  sharpOptions?: {
    concurrency?: number
    cacheMemoryMb?: number
    cacheItems?: number
  }
}

// Unconfigured state: accessors fail loudly instead of silently inventing a
// directory, so a missing configureCacheRuntime() call surfaces at the first
// cache use rather than writing to the wrong place.
const UNCONFIGURED: CacheRuntimeConfig = {
  getCacheRootDir: () => {
    throw new Error('Cache runtime is not configured: call configureCacheRuntime() before using the cache modules')
  },
}

let runtime: CacheRuntimeConfig = UNCONFIGURED

// Merge semantics: each shell configures once at startup, but a partial
// update is allowed and later keys win — so the server can tune sharpOptions
// without restating the fallbacks it does not use.
export function configureCacheRuntime(config: Partial<CacheRuntimeConfig>): void {
  runtime = { ...runtime, ...config }
}

export function getCacheRootDir(): string {
  return runtime.getCacheRootDir()
}

export function getCacheRuntime(): CacheRuntimeConfig {
  return runtime
}

// Test support: drop back to the unconfigured state so each test file starts
// from a clean injection point.
export function resetCacheRuntimeForTests(): void {
  runtime = UNCONFIGURED
}