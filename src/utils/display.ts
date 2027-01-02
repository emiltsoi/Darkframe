import type { FitMode, ImageItem } from '../types'
import { getImageFileUrl, getPreviewUrl } from './urls'

// Must match electron/preview-cache.ts — duplicated because the renderer
// bundle can't import electron modules.
export const PREVIEW_LONG_EDGE = 2560

// Dimensions the disk-cached preview will have for this image: box-scaled so
// the long edge is PREVIEW_LONG_EDGE, or null when natural dims aren't known.
function previewDimensions(image: ImageItem): { width: number; height: number } | null {
  const width = image.width ?? 0
  const height = image.height ?? 0
  if (width <= 0 || height <= 0) {
    return null
  }
  const scale = Math.min(1, PREVIEW_LONG_EDGE / Math.max(width, height))
  return { width: width * scale, height: height * scale }
}

const FALLBACK_STAGE = { width: 1920, height: 1080 }

// Decides whether displaying this image requires the original file rather
// than the fast disk-cached preview. Decode cost scales with pixels, so the
// preview is the default whenever it has enough resolution for how the image
// will be displayed — quality is identical to the eye at 1:1-or-less scaling.
//
// The original wins when:
// - the image is animated or vector (previews are static rasters)
// - the image is already small, so a re-encoded preview only loses quality
// - the display mode needs more pixels than the preview carries (zooming,
//   actual size, extreme aspect ratios stretched along one axis)
export function shouldUseOriginal(
  image: ImageItem,
  fitMode: FitMode,
  customZoomPercent: number,
  stageSize?: { width: number; height: number },
): boolean {
  if (image.isAnimated || image.mimeType === 'image/svg+xml') {
    return true
  }

  const naturalWidth = image.width ?? 0
  const naturalHeight = image.height ?? 0
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    // Dims not yet streamed in — start on the fast path; the choice is
    // re-evaluated when metadata lands.
    return false
  }

  const longEdge = Math.max(naturalWidth, naturalHeight)
  if (longEdge <= PREVIEW_LONG_EDGE) {
    return true
  }

  const preview = previewDimensions(image)
  if (!preview) {
    return false
  }
  const stage = stageSize ?? FALLBACK_STAGE

  switch (fitMode) {
    case 'actual':
      return true
    case 'custom': {
      const zoom = customZoomPercent / 100
      return naturalWidth * zoom > preview.width || naturalHeight * zoom > preview.height
    }
    case 'fit-width':
      return preview.width < stage.width
    case 'fit-height':
      return preview.height < stage.height
    case 'fit-screen': {
      // The image is scaled to fit inside the stage; if that fit requires
      // upscaling beyond what the preview carries, use the original.
      const displayScale = Math.min(stage.width / naturalWidth, stage.height / naturalHeight)
      return naturalWidth * displayScale > preview.width || naturalHeight * displayScale > preview.height
    }
    default:
      return false
  }
}

export function getDisplayUrl(
  image: ImageItem,
  fitMode: FitMode,
  customZoomPercent: number,
  stageSize?: { width: number; height: number },
): string {
  return shouldUseOriginal(image, fitMode, customZoomPercent, stageSize)
    ? getImageFileUrl(image.path, image.modifiedTime, image.size)
    : getPreviewUrl(image.path, image.modifiedTime, image.size)
}

// Preview/original URL discrimination for BOTH runtimes: Electron's pbprev:/
// pbimg: custom protocols and the web server's /media/preview? /
// /media/original? routes (relative or absolute). The path always rides in a
// `?path=` query param, percent-encoded, so it can never contain a raw
// `?`/`&`/`=` — the discriminators only ever look at the scheme prefix or the
// route substring.
export function isPreviewUrl(url: string): boolean {
  return url.startsWith('pbprev:') || url.includes('/media/preview?')
}

export function isOriginalUrl(url: string): boolean {
  return url.startsWith('pbimg:') || url.includes('/media/original?')
}

// Phase A streams images with placeholder v=0&sz=0 before Phase B metadata
// arrives with the real mtime/size. Keep the existing preview URL when only
// those placeholders hydrate so Chromium does not re-fetch/re-decode the exact
// same preview. Genuine modifications (where neither v nor sz is 0) still swap.
//
// The params are compared by string slicing, not `new URL()`: this runs on
// every render of the viewer (twice per render for the hot-swap checks), and
// constructing two URL objects per call was the most expensive thing in the
// render path — and `new URL()` throws outright on the relative web URLs, so
// slicing is the only form that works for both runtimes. The URL shape is
// fixed (`?path=<encoded>&v=<n>&sz=<n>`), the path value is percent-encoded
// so it can never contain a raw `?`/`&`/`=`, and comparing the encoded path
// strings is equivalent to comparing their decoded forms.
function getPreviewParams(url: string): { path: string | null; v: string | null; sz: string | null } | null {
  const queryStart = url.indexOf('?')
  if (queryStart < 0) {
    return null
  }
  let path: string | null = null
  let v: string | null = null
  let sz: string | null = null
  for (const part of url.slice(queryStart + 1).split('&')) {
    const eq = part.indexOf('=')
    const key = eq >= 0 ? part.slice(0, eq) : part
    const value = eq >= 0 ? part.slice(eq + 1) : ''
    if (key === 'path') {
      path = value
    } else if (key === 'v') {
      v = value
    } else if (key === 'sz') {
      sz = value
    }
  }
  return { path, v, sz }
}

// Shared by the viewer and the compare panes: true when the two preview URLs
// point at the same image and the current one is still the Phase A
// placeholder, so the hydration must not churn src. Works for both the
// Electron pbprev: protocol and the web /media/preview? route.
export function isSamePreviewMetadataHydration(currentUrl: string, nextUrl: string): boolean {
  if (!isPreviewUrl(currentUrl) || !isPreviewUrl(nextUrl)) {
    return false
  }
  const current = getPreviewParams(currentUrl)
  if (!current || !current.path) {
    return false
  }
  const next = getPreviewParams(nextUrl)
  if (!next || next.path !== current.path) {
    return false
  }
  return current.v === '0' && current.sz === '0'
}

// True when the display URL is upgrading from a preview to the original bytes
// OF THE SAME IMAGE — the zoom-into-detail case. Swapping src directly blanks
// the img element until the much larger original streams and decodes, so the
// viewer preloads first and keeps the preview on screen meanwhile (same
// aspect ratio, so the interim is visually seamless bar sharpness).
// Recognizes both the Electron pbprev:/pbimg: protocols and the web
// /media/preview? -> /media/original? route pair, relative or absolute.
export function isPreviewToOriginalUpgrade(currentUrl: string, nextUrl: string): boolean {
  if (!isPreviewUrl(currentUrl) || !isOriginalUrl(nextUrl)) {
    return false
  }
  const currentPath = getPreviewParams(currentUrl)?.path ?? null
  const nextPath = getPreviewParams(nextUrl)?.path ?? null
  return currentPath !== null && currentPath === nextPath
}
