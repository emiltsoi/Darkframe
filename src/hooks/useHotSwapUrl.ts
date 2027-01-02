import { useEffect, useMemo, useRef, useState } from 'react'
import type { FitMode, ImageItem } from '../types'
import { getDisplayUrl, isPreviewToOriginalUpgrade, isSamePreviewMetadataHydration } from '../utils/display'

export interface HotSwapUrl {
  /** The URL the current fit mode/zoom wants on screen right now. */
  displayUrl: string
  /** The URL actually committed to the <img>, held on the preview while an
   *  upgraded original preloads. Empty until the first displayUrl lands. */
  renderedUrl: string
}

// Per-surface preview→original hot-swap, shared verbatim by Viewer.tsx and the
// CompareView panes: hold the previous renderedUrl on screen while the upgraded
// URL preloads, so zooming to 100% never blanks the image. Navigation (a
// different path) swaps immediately; previews make that cheap.
export function useHotSwapUrl(
  image: ImageItem | null,
  fitMode: FitMode,
  zoomPercent: number,
  stageSize: { width: number; height: number } | undefined,
): HotSwapUrl {
  const displayUrl = useMemo(
    () => (image ? getDisplayUrl(image, fitMode, zoomPercent, stageSize) : ''),
    [image, fitMode, zoomPercent, stageSize],
  )
  const [renderedUrl, setRenderedUrl] = useState(displayUrl)
  const hydratedFromRef = useRef<{ renderedUrl: string; hydratedDisplayUrl: string } | null>(null)

  useEffect(() => {
    if (displayUrl === renderedUrl) {
      return
    }
    if (isSamePreviewMetadataHydration(renderedUrl, displayUrl)) {
      const prevHydration = hydratedFromRef.current
      if (
        prevHydration === null ||
        prevHydration.renderedUrl !== renderedUrl ||
        prevHydration.hydratedDisplayUrl === displayUrl
      ) {
        hydratedFromRef.current = { renderedUrl, hydratedDisplayUrl: displayUrl }
        return
      }
      // A subsequent file modification after initial Phase A→B hydration
      // must swap to the newer preview URL rather than staying pinned on v=0.
      hydratedFromRef.current = null
      setRenderedUrl(displayUrl)
      return
    }
    if (!isPreviewToOriginalUpgrade(renderedUrl, displayUrl)) {
      hydratedFromRef.current = null
      setRenderedUrl(displayUrl)
      return
    }
    let cancelled = false
    const target = displayUrl
    const preloader = new Image()
    // Swapping even on error surfaces the broken-image state rather than
    // soft-locking the viewer on a stale preview.
    preloader.onload = preloader.onerror = () => {
      if (!cancelled) {
        hydratedFromRef.current = null
        setRenderedUrl(target)
      }
    }
    preloader.src = target
    return () => {
      cancelled = true
      preloader.onload = preloader.onerror = null
      preloader.src = ''
    }
  }, [displayUrl, renderedUrl])

  return { displayUrl, renderedUrl }
}