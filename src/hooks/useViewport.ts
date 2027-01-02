import { useEffect, useState } from 'react'

/** Viewport posture, read from media queries only — never from layout. */
export interface ViewportState {
  /** Narrow phone viewport (max-width: 768px) — e.g. iPhone or folded iPhone Duo. */
  isMobile: boolean
  /** Coarse primary pointer (touch screen — iPhone, folded/unfolded iPhone Duo, iPad). */
  isTouch: boolean
  /** Portrait orientation (height > width). */
  isPortrait: boolean
}

const MOBILE_QUERY = '(max-width: 768px)'
const TOUCH_QUERY = '(pointer: coarse)'
const PORTRAIT_QUERY = '(orientation: portrait)'

const NO_POSTURE: ViewportState = { isMobile: false, isTouch: false, isPortrait: false }

// matchMedia is absent in some unit-test environments and in SSR: every posture
// then reads false, which is exactly the desktop posture the app already ships.
function readPosture(): ViewportState {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return NO_POSTURE
  }
  return {
    isMobile: window.matchMedia(MOBILE_QUERY).matches,
    isTouch: window.matchMedia(TOUCH_QUERY).matches,
    isPortrait: window.matchMedia(PORTRAIT_QUERY).matches,
  }
}

// iOS Safari only gained MediaQueryList.addEventListener in 14; the legacy
// addListener pair still has to work there.
function subscribe(mql: MediaQueryList, onChange: () => void): () => void {
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }
  mql.addListener(onChange)
  return () => mql.removeListener(onChange)
}

/**
 * Pure posture hook (docs/MOBILE-SAFARI-DESIGN.md §3.1): matchMedia-backed,
 * zero layout reads, live fold ↔ unfold transitions without re-rendering on
 * unrelated state.
 */
export function useViewport(): ViewportState {
  const [viewport, setViewport] = useState<ViewportState>(readPosture)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const queries = [
      window.matchMedia(MOBILE_QUERY),
      window.matchMedia(TOUCH_QUERY),
      window.matchMedia(PORTRAIT_QUERY),
    ]
    const [mobile, touch, portrait] = queries
    // Read .matches from the subscribed instances — readPosture() would
    // allocate three fresh MediaQueryLists via matchMedia on every change.
    const onChange = () =>
      setViewport((prev) => {
        const next: ViewportState = {
          isMobile: mobile.matches,
          isTouch: touch.matches,
          isPortrait: portrait.matches,
        }
        // Identical posture: keep the previous object so React bails out of
        // the re-render instead of diffing a fresh one.
        if (
          prev.isMobile === next.isMobile &&
          prev.isTouch === next.isTouch &&
          prev.isPortrait === next.isPortrait
        ) {
          return prev
        }
        return next
      })
    const unsubscribe = queries.map((mql) => subscribe(mql, onChange))
    return () => {
      for (const off of unsubscribe) off()
    }
  }, [])

  return viewport
}
