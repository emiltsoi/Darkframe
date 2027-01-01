import type { ImageItem } from '../types'

// Runtime detection (design doc §4.1). The web bridge (src/api/web-bridge.ts)
// installs itself in main.tsx ONLY when Electron's preload has not injected
// window.pictureBrowserAPI, and stamps document.documentElement.dataset.runtime
// = 'web'. That stamp is the single authoritative discriminator: web mode is
// in effect if and only if the flag is present. Electron (preload global, no
// stamp) and bare Vitest environments (neither signal) both resolve to the
// custom pb* protocols, so the existing desktop URL tests stay byte-identical.
//
// Detection runs per call (a single property read) rather than being cached at
// module load: the bridge installs after this module is evaluated, and tests
// flip the runtime signal between cases within one module registry.
export function isElectronRuntime(): boolean {
  return !(typeof document !== 'undefined' && document.documentElement.dataset.runtime === 'web')
}

// Custom protocol URLs served by the Electron main process (see
// electron/main.ts). The path rides in a `?path=` query param because standard
// URL parsing would resolve `..`/`.` segments out of a pathname.
// Originals carry the same content identity as thumbnails and previews:
// without it, replacing a file on disk left the viewer showing stale bytes
// from Chromium's memory cache for the rest of the session, because the
// URL (the cache key) never changed.
export function getImageFileUrl(filePath: string, modifiedTime?: number, size?: number): string {
  // != null, not truthy: zero is real content identity. Zip extraction and
  // some network filesystems produce epoch-0 mtimes, and a zero-byte file is
  // still a distinct file — treating zero as absent would strip versioning
  // and reopen the stale-bytes risk for exactly those files.
  const version = modifiedTime != null ? `&v=${modifiedTime}` : ''
  const sizeParam = size != null ? `&sz=${size}` : ''
  if (isElectronRuntime()) {
    return `pbimg://local/?path=${encodeURIComponent(filePath)}${version}${sizeParam}`
  }
  return `/media/original?path=${encodeURIComponent(filePath)}${version}${sizeParam}`
}

// Thumbnails are canonical-sized server-side (see electron/thumbnail-cache.ts),
// so the URL carries no dimensions: switching thumbnail size in the UI only
// changes CSS scaling and never invalidates memory or disk caches.
//
// The v/sz params carry the scan-observed content identity (mtime + size).
// They make the URL content-addressed — immutable caching is safe because
// overwritten content means a new URL — and they let the main process serve
// cache hits without touching the original file at all: zero filesystem
// roundtrips per image, which is the difference between instant and laggy
// browsing on high-latency network drives.
export function getThumbnailUrl(image: ImageItem): string {
  const identity = `&v=${image.modifiedTime}&sz=${image.size}`
  if (isElectronRuntime()) {
    return `pbthumb://local/?path=${encodeURIComponent(image.path)}${identity}`
  }
  return `/media/thumb?path=${encodeURIComponent(image.path)}${identity}`
}

// Screen-size preview served by the main process (see electron/preview-cache.ts).
// Falls back to original bytes server-side when no preview can be produced.
export function getPreviewUrl(filePath: string, modifiedTime?: number, size?: number): string {
  const version = modifiedTime != null ? `&v=${modifiedTime}` : ''
  const sizeParam = size != null ? `&sz=${size}` : ''
  if (isElectronRuntime()) {
    return `pbprev://local/?path=${encodeURIComponent(filePath)}${version}${sizeParam}`
  }
  return `/media/preview?path=${encodeURIComponent(filePath)}${version}${sizeParam}`
}

// Download-original URL (design doc §4.1): the same /media/original route with
// &download=1, which makes the server answer Content-Disposition: attachment.
// Electron has no download affordance, so this is web-mode only.
export function getDownloadOriginalUrl(filePath: string): string {
  return `/media/original?path=${encodeURIComponent(filePath)}&download=1`
}