import { useCallback, useEffect, useRef } from 'react'
import type { FitMode, ImageItem } from '../types'
import { getDisplayUrl } from '../utils/display'

const PRELOAD_RANGE = 2
// Concurrent in-flight prefetch decodes. The prefetch URL is byte-identical to
// the display URL (so a completed prefetch is a memory-cache hit at arrival),
// which means it rides the scheduler's interactive lane — unbounded prefetches
// would therefore run alongside the displayed image with no lane cap. Capping
// here bounds that bypass without changing the URL the viewer will request.
const MAX_IN_FLIGHT = 4
// Bound the tracked URL set so long browsing sessions inside huge folders
// cannot grow the Set without limit.
const MAX_TRACKED_URLS = 64
// Rapid customZoomPercent changes during an active zoom gesture must not
// fire a prefetch burst per keystroke: settle the zoom briefly, then
// prefetch once at the settled value.
const ZOOM_SETTLE_MS = 120

// The prefetch MUST request the byte-identical URL the viewer will display:
// Chromium's memory cache keys on the full URL, so prefetching the preview
// while the viewer displays the original (small images, actual-size mode,
// deep zoom) is a guaranteed cache miss — the original streams cold at
// navigation time, exactly what prefetching exists to prevent. The decision
// therefore mirrors the viewer's own display decision, measured against the
// real stage element rather than the window (which includes toolbar and
// sidebar and would overestimate the stage on borderline fit cases).
export function getPreloadUrl(
  image: ImageItem,
  fitMode: FitMode,
  customZoomPercent: number,
  stage?: React.RefObject<HTMLDivElement> | { width: number; height: number } | null,
): string {
  // Accepts either the stage element's ref or an already measured size — the
  // prefetch loop measures the stage once per run and passes the size.
  let stageSize: { width: number; height: number } | undefined
  if (stage && 'current' in stage) {
    const element = stage.current
    if (element) {
      stageSize = { width: element.clientWidth, height: element.clientHeight }
    }
  } else if (stage) {
    stageSize = { width: stage.width, height: stage.height }
  }
  if (!stageSize && typeof window !== 'undefined') {
    stageSize = { width: window.innerWidth, height: window.innerHeight }
  }
  return getDisplayUrl(image, fitMode, customZoomPercent, stageSize)
}

// Preloads ±PRELOAD_RANGE neighbors within the filtered list so navigation
// hits Chromium's memory cache instead of reading and decoding at keypress
// time. Lives outside useImageLoader because it needs the fit/zoom state
// owned by useViewerTransform, which in turn consumes the loader's outputs —
// a single hook would be circular.
export function useNeighborPrefetch(
  filteredImages: ImageItem[],
  displaySelectedIndex: number,
  fitMode: FitMode,
  customZoomPercent: number,
  stageRef: React.RefObject<HTMLDivElement>,
  folderKey: string,
  // App passes `viewMode !== 'grid'`: while the contact sheet is on screen the
  // viewer is unmounted, so prefetching display-size neighbours is wasted work.
  enabled = true,
): void {
  // Keyed on URL, not path: when the display decision flips an image between
  // preview and original (fit-mode change, zoom crossing the preview
  // resolution), the already-prefetched URL must not block prefetching the
  // newly correct one. Cleared when the folder changes — URLs from a previous
  // folder are never requested again and would otherwise accumulate for the
  // whole session.
  const preloadedUrlsRef = useRef<Set<string>>(new Set())
  const inFlightRef = useRef(0)
  const mountedRef = useRef(true)
  // Bumped on folder change and unmount: a decode that outlives its folder
  // must not decrement the new generation's in-flight count or resume its
  // walk. Active <img> elements are reset (src='') so the browser drops the
  // pending fetches.
  const generationRef = useRef(0)
  const activeImagesRef = useRef<Set<HTMLImageElement>>(new Set())
  const paramsRef = useRef({
    filteredImages,
    displaySelectedIndex,
    fitMode,
    customZoomPercent,
    stageRef,
    enabled,
  })
  // Previous render's inputs: a zoom-only change is settled (debounced)
  // instead of prefetching per keystroke.
  const prevParamsRef = useRef<{
    filteredImages: ImageItem[]
    displaySelectedIndex: number
    fitMode: FitMode
    customZoomPercent: number
    folderKey: string
    enabled: boolean
  } | null>(null)
  const zoomTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    const activeImages = activeImagesRef.current
    return () => {
      mountedRef.current = false
      // Invalidate this mount's generation without writing `img.src = ''`
      // (which triggers empty-URL loads and breaks Image spies in tests):
      // stale decodes check `gen !== generationRef.current` in `.finally`.
      generationRef.current += 1
      activeImages.clear()
      inFlightRef.current = 0
      if (zoomTimerRef.current !== null) {
        window.clearTimeout(zoomTimerRef.current)
        zoomTimerRef.current = null
      }
    }
  }, [])

  const runPrefetch = useCallback(() => {
    const {
      filteredImages: images,
      displaySelectedIndex: selectedIndex,
      fitMode: mode,
      customZoomPercent: zoom,
      stageRef: stage,
      enabled,
    } = paramsRef.current
    if (!enabled) {
      return
    }
    const tracked = preloadedUrlsRef.current
    const gen = generationRef.current
    // Measure the stage once per run — reading clientWidth/clientHeight per
    // neighbour forced a layout flush each time.
    const stageElement = stage?.current
    const stageSize: { width: number; height: number } | undefined = stageElement
      ? { width: stageElement.clientWidth, height: stageElement.clientHeight }
      : typeof window !== 'undefined'
        ? { width: window.innerWidth, height: window.innerHeight }
        : undefined

    for (let i = 1; i <= PRELOAD_RANGE; i++) {
      for (const index of [selectedIndex + i, selectedIndex - i]) {
        const image = images[index]
        if (!image) {
          continue
        }
        // Phase A placeholders (metadata not streamed yet) would decode a
        // v=0&sz=0 URL that Phase B replaces — skip them entirely.
        if (image.metadataPending === true || (image.modifiedTime === 0 && image.size === 0)) {
          continue
        }
        const url = getPreloadUrl(image, mode, zoom, stageSize)
        if (tracked.has(url)) {
          // Refresh insertion order so eviction stays LRU.
          tracked.delete(url)
          tracked.add(url)
          continue
        }
        if (inFlightRef.current >= MAX_IN_FLIGHT) {
          continue
        }
        if (tracked.size >= MAX_TRACKED_URLS) {
          const oldest = tracked.values().next().value
          if (oldest !== undefined) {
            tracked.delete(oldest)
          }
        }
        tracked.add(url)
        inFlightRef.current++
        const img = new Image()
        activeImagesRef.current.add(img)
        img.src = url
        void img
          .decode()
          .catch(() => {})
          .finally(() => {
            // Only the current generation resumes the walk: a decode that
            // outlived a folder change or unmount must not touch the new
            // generation's counters.
            if (gen !== generationRef.current || !mountedRef.current) {
              return
            }
            activeImagesRef.current.delete(img)
            inFlightRef.current--
            runPrefetch()
          })
      }
    }
  }, [])

  useEffect(() => {
    generationRef.current += 1
    activeImagesRef.current.clear()
    inFlightRef.current = 0
    preloadedUrlsRef.current.clear()
  }, [folderKey])

  useEffect(() => {
    paramsRef.current = {
      filteredImages,
      displaySelectedIndex,
      fitMode,
      customZoomPercent,
      stageRef,
      enabled,
    }
    const prev = prevParamsRef.current
    const zoomOnlyChanged =
      prev !== null &&
      prev.filteredImages === filteredImages &&
      prev.displaySelectedIndex === displaySelectedIndex &&
      prev.fitMode === fitMode &&
      prev.folderKey === folderKey &&
      prev.enabled === enabled &&
      prev.customZoomPercent !== customZoomPercent
    prevParamsRef.current = {
      filteredImages,
      displaySelectedIndex,
      fitMode,
      customZoomPercent,
      folderKey,
      enabled,
    }

    if (zoomTimerRef.current !== null) {
      window.clearTimeout(zoomTimerRef.current)
      zoomTimerRef.current = null
    }
    if (zoomOnlyChanged) {
      // Rapid zoom changes during an active gesture: settle briefly, then
      // prefetch once at the settled value instead of per keystroke.
      zoomTimerRef.current = window.setTimeout(() => {
        zoomTimerRef.current = null
        runPrefetch()
      }, ZOOM_SETTLE_MS)
      return
    }
    runPrefetch()
  }, [filteredImages, displaySelectedIndex, fitMode, customZoomPercent, stageRef, folderKey, enabled, runPrefetch])
}
