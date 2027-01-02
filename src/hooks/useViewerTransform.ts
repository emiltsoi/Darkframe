import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { FitMode } from '../types'
import {
  ZOOM_STEP,
  clampZoomPercent,
  getRenderedImageSize,
  getClampedPicturePan,
  getDisplayZoomPercent,
} from '../utils/zoom'
import { getEffectiveDimensions, type RotationDegrees } from '../utils/rotation'
import { createWheelAccumulator } from '../utils/wheel'
import { usePersistedState } from './usePersistedState'
import {
  INTERACTIVE_TAP_SELECTOR,
  TOUCH_DOUBLE_TAP_DISTANCE_PX,
  TOUCH_DOUBLE_TAP_WINDOW_MS,
  TOUCH_TAP_MAX_DURATION_MS,
  TOUCH_TAP_MOVE_THRESHOLD_PX,
} from '../utils/gesture'

// Quiet period after which a picture-mode wheel-pan gesture commits its live
// pan into React state. Mirrors the wheel accumulator's quiet window: a new
// wheel event within this window extends the gesture instead of committing.
const WHEEL_PAN_QUIET_MS = 150

// Touch tap geometry (docs/MOBILE-SAFARI-DESIGN.md §4.1) lives in
// utils/gesture, shared verbatim with the Compare panes.
const TOUCH_SINGLE_TAP_DELAY_MS = 260
// A browser that emits BOTH the pointer double-tap and a synthetic dblclick for
// one gesture must not toggle the zoom twice.
const TOUCH_SYNTHETIC_DBCLICK_SUPPRESS_MS = 400

// Picture Mode's stage never scrolls (overflow hidden, the img is transformed
// inside), so pannability and wheel-pan overflow both measure the rendered box
// against the viewport instead of scrollWidth/scrollHeight.
function getPictureModeOverflow(
  stage: HTMLDivElement,
  effectiveNaturalSize: { width: number; height: number },
  fitMode: FitMode,
  customZoomPercent: number,
): { vertical: boolean; horizontal: boolean } {
  const viewport = { width: stage.clientWidth, height: stage.clientHeight }
  const rendered = getRenderedImageSize(effectiveNaturalSize, fitMode, customZoomPercent, viewport)
  return {
    vertical: rendered.height > viewport.height + 1,
    horizontal: rendered.width > viewport.width + 1,
  }
}

interface UseViewerTransformOptions {
  isPictureMode: boolean
  naturalImageSize: { width: number; height: number }
  // Non-destructive session view rotation (Part 2.2). Every direct
  // img.style.transform write reads the live value through rotationRef so a
  // drag or wheel-pan mid-gesture never snaps the rotation back to 0.
  rotation?: RotationDegrees
  // Keyed on path so Phase B metadata updates don't re-run transform effects.
  selectedPath: string | null
  selectedIndex: number
  viewerStageRef: React.RefObject<HTMLDivElement>
  viewerImageRef: React.RefObject<HTMLImageElement>
  renderedWidthRef: React.MutableRefObject<number>
  onNavigateNext: () => void
  onNavigatePrev: () => void
  /** Touch single-tap on the photo stage: fires 260ms after a clean tap that is
   *  not a double-tap, a pinch, a drag, or a tap inside interactive chrome.
   *  Omitted on desktop compositions, which never see a touch pointer. */
  onStageTap?: () => void
  /** Whether the photo stage is currently mounted in the DOM. App passes
   *  `viewMode === 'loupe'`; defaults true. Returning from Grid/Compare to
   *  Loupe on the same selectedPath must rebind the non-passive wheel
   *  listener and refresh the stage classes on the newly mounted node. */
  isStageMounted?: boolean
}

export function useViewerTransform({
  isPictureMode,
  naturalImageSize,
  rotation = 0,
  selectedPath,
  selectedIndex,
  viewerStageRef,
  viewerImageRef,
  renderedWidthRef,
  onNavigateNext,
  onNavigatePrev,
  onStageTap,
  isStageMounted,
}: UseViewerTransformOptions) {
  const isStageMountedFlag = isStageMounted ?? true
  const [fitMode, setFitMode] = usePersistedState<FitMode>('pictureBrowser.fitMode', 'fit-screen')
  const [customZoomPercent, setCustomZoomPercent] = useState(100)
  const [picturePan, setPicturePan] = useState({ x: 0, y: 0 })

  // Live mirror of the rotation prop: the rAF transform writes run after the
  // event that scheduled them, so they must read the CURRENT rotation, not the
  // one captured when the gesture started.
  const rotationRef = useRef<RotationDegrees>(rotation)
  useEffect(() => {
    rotationRef.current = rotation
  }, [rotation])

  // Geometry invariant (Part 2.2): pan clamps, overflow checks and zoom
  // readouts all measure the VISUAL (post-rotation) box, so they run against
  // the effective dimensions. At rotation 0 this is the natural size itself.
  const effectiveNaturalSize = useMemo(
    () => getEffectiveDimensions(naturalImageSize, rotation),
    [naturalImageSize, rotation],
  )

  // Latest-value mirrors for the stable-identity callbacks below:
  // getCurrentDisplayZoomPercent and changeFitMode must keep one referential
  // identity across image navigation (memo(Toolbar) depends on it), so they
  // read the navigation-varying inputs through refs instead of the render
  // closure.
  const selectedPathRef = useRef(selectedPath)
  const naturalImageSizeRef = useRef(naturalImageSize)
  const effectiveNaturalSizeRef = useRef(effectiveNaturalSize)
  useEffect(() => {
    selectedPathRef.current = selectedPath
    naturalImageSizeRef.current = naturalImageSize
    effectiveNaturalSizeRef.current = effectiveNaturalSize
  })

  const livePanRef = useRef({ x: 0, y: 0 })
  const panRafRef = useRef<number | null>(null)
  const doubleClickScrollRafRef = useRef<number | null>(null)
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null)
  const dragStateRef = useRef<{
    isDragging: boolean
    pointerId: number | null
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
    panX: number
    panY: number
  }>({
    isDragging: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
    panX: 0,
    panY: 0,
  })
  const pointerStateRef = useRef<{ activePointers: Map<number, { x: number; y: number }>; initialDistance: number; initialZoom: number }>({
    activePointers: new Map(),
    initialDistance: 0,
    initialZoom: 100,
  })
  const wheelAccumulatorRef = useRef(createWheelAccumulator())
  const zoomAnchorRafRef = useRef<number | null>(null)
  const pendingZoomRef = useRef<number | null>(null)
  const zoomRafRef = useRef<number | null>(null)
  const swipeRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null)
  // Touch tap tracking. Only `pointerType === 'touch'` ever writes these, so
  // mouse and pen behavior is untouched.
  const touchTapRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startTime: number
    moved: boolean
    multiTouch: boolean
    interactiveTarget: boolean
  } | null>(null)
  const lastTapRef = useRef<{ x: number; y: number; time: number } | null>(null)
  const lastTouchDoubleTapAtRef = useRef(0)
  const stageTapTimerRef = useRef<number | null>(null)
  // Ctrl+wheel zoom accumulates deltas per event and commits once per rAF —
  // the same coalescing contract the pinch path uses. The anchor rects are
  // read at commit time, BEFORE the zoom state change, so the reads never
  // force a second layout in the same tick as the style write.
  const wheelZoomRef = useRef<{ delta: number; clientX: number; clientY: number } | null>(null)
  const wheelZoomRafRef = useRef<number | null>(null)
  // Picture-mode wheel pan writes the transform directly per rAF (the drag
  // path's contract) and commits to picturePan state on a quiet period.
  const wheelPanRafRef = useRef<number | null>(null)
  const wheelPanQuietTimerRef = useRef<number | null>(null)
  // Window resize listeners bind once and read latest values from refs; the
  // stage-size guard skips updates when the geometry did not actually change.
  const lastStageSizeRef = useRef({ width: 0, height: 0 })
  const pannableStateRef = useRef({ isPictureMode, effectiveNaturalSize, fitMode, customZoomPercent })

  const cancelPendingPanRaf = useCallback(() => {
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current)
      panRafRef.current = null
    }
  }, [])

  // State-identity guard: the clamp/reset effects run on dependency changes
  // that can fire every render (unstable refs in tests, resize churn in the
  // app). Returning a fresh object each time re-rendered forever; returning
  // the current state when the clamped value is unchanged ends the cycle.
  const setPicturePanIfChanged = useCallback((next: { x: number; y: number }) => {
    setPicturePan((current) => {
      if (current.x === next.x && current.y === next.y) {
        return current
      }
      livePanRef.current = next
      return next
    })
  }, [])

  const cancelPendingDoubleClickScrollRaf = useCallback(() => {
    if (doubleClickScrollRafRef.current !== null) {
      cancelAnimationFrame(doubleClickScrollRafRef.current)
      doubleClickScrollRafRef.current = null
    }
  }, [])

  const cancelPendingZoomAnchorRaf = useCallback(() => {
    if (zoomAnchorRafRef.current !== null) {
      cancelAnimationFrame(zoomAnchorRafRef.current)
      zoomAnchorRafRef.current = null
    }
  }, [])

  const cancelPendingWheelPanQuiet = useCallback(() => {
    if (wheelPanQuietTimerRef.current !== null) {
      window.clearTimeout(wheelPanQuietTimerRef.current)
      wheelPanQuietTimerRef.current = null
    }
  }, [])

  const cancelPendingWheelZoom = useCallback(() => {
    if (wheelZoomRafRef.current !== null) {
      cancelAnimationFrame(wheelZoomRafRef.current)
      wheelZoomRafRef.current = null
    }
    wheelZoomRef.current = null
  }, [])

  const cancelPendingWheelPan = useCallback(() => {
    if (wheelPanRafRef.current !== null) {
      cancelAnimationFrame(wheelPanRafRef.current)
      wheelPanRafRef.current = null
    }
  }, [])

  const cancelPendingStageTap = useCallback(() => {
    if (stageTapTimerRef.current !== null) {
      window.clearTimeout(stageTapTimerRef.current)
      stageTapTimerRef.current = null
    }
  }, [])

  const commitPendingZoom = useCallback(() => {
    const zoom = pendingZoomRef.current
    pendingZoomRef.current = null
    if (zoom === null) return
    setCustomZoomPercent(zoom)
    if (fitMode !== 'custom') {
      setFitMode('custom')
    }
  }, [fitMode, setCustomZoomPercent, setFitMode])

  // Keep the image point under the cursor fixed while the zoom percent
  // changes — the same anchor contract double-click already honors. The
  // caller reads the rects BEFORE committing the new zoom, so the reads never
  // force layout after a style change within the same tick.
  function anchorZoomAtCursor(
    imgRect: DOMRect,
    stageRect: DOMRect,
    clientX: number,
    clientY: number,
    newPercent: number,
  ) {
    const stage = viewerStageRef.current
    if (!stage) return
    const natW = effectiveNaturalSize.width
    const natH = effectiveNaturalSize.height
    if (natW <= 0 || natH <= 0) return
    if (imgRect.width <= 0 || imgRect.height <= 0) return
    const fracX = Math.max(0, Math.min(1, (clientX - imgRect.left) / imgRect.width))
    const fracY = Math.max(0, Math.min(1, (clientY - imgRect.top) / imgRect.height))
    const cursorX = clientX - stageRect.left
    const cursorY = clientY - stageRect.top
    const scale = newPercent / 100
    const newW = natW * scale
    const newH = natH * scale

    if (isPictureMode) {
      const viewport = { width: stage.clientWidth, height: stage.clientHeight }
      const target = {
        x: cursorX - viewport.width / 2 - (fracX - 0.5) * newW,
        y: cursorY - viewport.height / 2 - (fracY - 0.5) * newH,
      }
      const clamped = getClampedPicturePan(target, { width: newW, height: newH }, viewport)
      // The fit-mode change that follows fires the pan-reset effect; handing
      // it the anchored pan through pendingPanRef keeps the anchor instead of
      // snapping back to centre on the first wheel tick.
      pendingPanRef.current = clamped
      livePanRef.current = clamped
      setPicturePan(clamped)
      return
    }

    // Non-picture modes relayout on the next commit; read the fresh rects in
    // a frame and place the same image fraction under the cursor.
    cancelPendingZoomAnchorRaf()
    zoomAnchorRafRef.current = requestAnimationFrame(() => {
      zoomAnchorRafRef.current = null
      const currentStage = viewerStageRef.current
      const currentImg = viewerImageRef.current
      if (!currentStage || !currentImg) return
      const nextImgRect = currentImg.getBoundingClientRect()
      if (nextImgRect.width <= 0 || nextImgRect.height <= 0) return
      const nextStageRect = currentStage.getBoundingClientRect()
      const imgOffsetLeft = nextImgRect.left - nextStageRect.left + currentStage.scrollLeft
      const imgOffsetTop = nextImgRect.top - nextStageRect.top + currentStage.scrollTop
      currentStage.scrollLeft = Math.max(0, imgOffsetLeft + fracX * nextImgRect.width - cursorX)
      currentStage.scrollTop = Math.max(0, imgOffsetTop + fracY * nextImgRect.height - cursorY)
    })
  }

  // One commit per frame for the whole Ctrl+wheel gesture: the accumulated
  // delta lands once, and the anchor rects are read before the state change
  // so the gesture never reads layout after its own style write.
  function commitWheelZoom() {
    const pending = wheelZoomRef.current
    wheelZoomRef.current = null
    if (!pending) return
    const stage = viewerStageRef.current
    const img = viewerImageRef.current
    if (!stage) return
    const imgRect = img ? img.getBoundingClientRect() : null
    const stageRect = stage.getBoundingClientRect()
    const baseWidth = img && img.naturalWidth > 0 ? img.naturalWidth : naturalImageSize.width
    // Non-custom fit modes derive the base zoom from the rect already read —
    // no second getBoundingClientRect for the display-zoom computation. When
    // rotated the denominator is the effective width so the readout stays
    // consistent with the visual box.
    const rotatedBaseWidth = rotation !== 0 ? effectiveNaturalSize.width : baseWidth
    const baseZoom =
      fitMode === 'custom'
        ? customZoomPercent
        : isPictureMode
          ? getDisplayZoomPercent(effectiveNaturalSize, fitMode, customZoomPercent, true, rotatedBaseWidth, 0)
          : imgRect
            ? getDisplayZoomPercent(effectiveNaturalSize, fitMode, customZoomPercent, false, rotatedBaseWidth, imgRect.width)
            : customZoomPercent
    const nextZoom = clampZoomPercent(baseZoom + pending.delta)
    setCustomZoomPercent(nextZoom)
    if (fitMode !== 'custom') {
      setFitMode('custom')
    }
    if (imgRect) {
      anchorZoomAtCursor(imgRect, stageRect, pending.clientX, pending.clientY, nextZoom)
    }
  }

  const getCurrentClampedPicturePan = useCallback(
    (nextPanX: number, nextPanY: number) => {
      const stage = viewerStageRef.current
      const viewport = stage
        ? { width: stage.clientWidth, height: stage.clientHeight }
        : { width: window.innerWidth, height: window.innerHeight }
      return getClampedPicturePan(
        { x: nextPanX, y: nextPanY },
        getRenderedImageSize(effectiveNaturalSize, fitMode, customZoomPercent, viewport),
        viewport,
      )
    },
    [effectiveNaturalSize, fitMode, customZoomPercent, viewerStageRef],
  )

  const getCurrentDisplayZoomPercent = useCallback(() => {
    const imageElement = viewerImageRef.current
    const effective = effectiveNaturalSizeRef.current
    const baseWidth =
      rotationRef.current !== 0
        ? effective.width
        : imageElement?.naturalWidth ?? naturalImageSizeRef.current.width
    const currentRenderedWidth = imageElement ? imageElement.getBoundingClientRect().width : renderedWidthRef.current

    return getDisplayZoomPercent(
      effective,
      fitMode,
      customZoomPercent,
      isPictureMode,
      baseWidth,
      currentRenderedWidth,
    )
  }, [viewerImageRef, renderedWidthRef, fitMode, customZoomPercent, isPictureMode])

  const changeFitMode = useCallback((nextFitMode: FitMode) => {
    if (nextFitMode !== fitMode && selectedPathRef.current) {
      setCustomZoomPercent(getCurrentDisplayZoomPercent())
    }

    pendingPanRef.current = null
    cancelPendingDoubleClickScrollRaf()
    cancelPendingZoomAnchorRaf()
    cancelPendingWheelPanQuiet()
    cancelPendingWheelZoom()
    cancelPendingWheelPan()
    setFitMode(nextFitMode)
    cancelPendingPanRaf()
    setPicturePanIfChanged({ x: 0, y: 0 })
  }, [fitMode, getCurrentDisplayZoomPercent, setFitMode, cancelPendingPanRaf, cancelPendingDoubleClickScrollRaf, cancelPendingZoomAnchorRaf, cancelPendingWheelPanQuiet, cancelPendingWheelZoom, cancelPendingWheelPan, setPicturePanIfChanged])

  const zoomIn = useCallback(() => {
    if (fitMode === 'custom') {
      setCustomZoomPercent((current) => clampZoomPercent(current + ZOOM_STEP))
    } else {
      setCustomZoomPercent(clampZoomPercent(getCurrentDisplayZoomPercent() + ZOOM_STEP))
      setFitMode('custom')
    }
  }, [fitMode, getCurrentDisplayZoomPercent, setFitMode])

  const zoomOut = useCallback(() => {
    if (fitMode === 'custom') {
      setCustomZoomPercent((current) => clampZoomPercent(current - ZOOM_STEP))
    } else {
      setCustomZoomPercent(clampZoomPercent(getCurrentDisplayZoomPercent() - ZOOM_STEP))
      setFitMode('custom')
    }
  }, [fitMode, getCurrentDisplayZoomPercent, setFitMode])

  // Does the image currently overflow the stage enough to be pannable?
  // Wheel should scroll what overflows and only navigate when it doesn't.
  function getWheelPanOverflow(): { vertical: boolean; horizontal: boolean } {
    const stage = viewerStageRef.current
    if (!stage) {
      return { vertical: false, horizontal: false }
    }
    if (!isPictureMode) {
      return {
        vertical: stage.scrollHeight > stage.clientHeight + 1,
        horizontal: stage.scrollWidth > stage.clientWidth + 1,
      }
    }
    return getPictureModeOverflow(stage, effectiveNaturalSize, fitMode, customZoomPercent)
  }

  function handleViewerWheel(event: WheelEvent) {
    if (event.ctrlKey) {
      event.preventDefault()
      const delta = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP
      // Accumulate the gesture; one rAF commit per frame instead of one React
      // commit per wheel event.
      const pending = wheelZoomRef.current
      if (pending) {
        pending.delta += delta
        pending.clientX = event.clientX
        pending.clientY = event.clientY
      } else {
        wheelZoomRef.current = { delta, clientX: event.clientX, clientY: event.clientY }
      }
      if (wheelZoomRafRef.current === null) {
        wheelZoomRafRef.current = requestAnimationFrame(() => {
          wheelZoomRafRef.current = null
          commitWheelZoomRef.current()
        })
      }
      return
    }

    event.preventDefault()

    // Zoomed beyond the stage: the wheel pans the image instead of flipping
    // pages — navigation while zoomed-in is what the arrow keys are for.
    // Raw deltas here (no accumulation): panning should feel like scrolling,
    // not stepping. Shift+wheel pans horizontally when the image is wide.
    const overflow = getWheelPanOverflow()
    if (event.shiftKey && overflow.horizontal) {
      panWheelAxis('x', event.deltaY)
      return
    }
    if (overflow.vertical) {
      panWheelAxis('y', event.deltaY)
      return
    }

    // Gestures, not events: one navigation per accumulated threshold, so a
    // trackpad flick is one flip while a fast clicky wheel still flies.
    const direction = wheelAccumulatorRef.current.push(event.deltaY, event.timeStamp)
    if (direction > 0) {
      onNavigateNext()
    } else if (direction < 0) {
      onNavigatePrev()
    }
  }

  function panWheelAxis(axis: 'x' | 'y', delta: number) {
    const stage = viewerStageRef.current
    if (!stage) {
      return
    }
    if (!isPictureMode) {
      if (axis === 'x') {
        stage.scrollLeft += delta
      } else {
        stage.scrollTop += delta
      }
      return
    }
    // Picture mode: the same rAF-coalesced direct transform write the drag
    // path uses — no React commit per wheel event. The gesture commits to
    // picturePan state once the wheel goes quiet.
    const next = getCurrentClampedPicturePan(
      axis === 'x' ? livePanRef.current.x - delta : livePanRef.current.x,
      axis === 'y' ? livePanRef.current.y - delta : livePanRef.current.y,
    )
    livePanRef.current = next
    if (wheelPanRafRef.current === null) {
      wheelPanRafRef.current = requestAnimationFrame(() => {
        wheelPanRafRef.current = null
        const img = viewerImageRef.current
        if (img) {
          const rot = rotationRef.current
          img.style.transform = rot
            ? `translate(${livePanRef.current.x}px, ${livePanRef.current.y}px) rotate(${rot}deg)`
            : `translate(${livePanRef.current.x}px, ${livePanRef.current.y}px)`
        }
      })
    }
    if (wheelPanQuietTimerRef.current !== null) {
      window.clearTimeout(wheelPanQuietTimerRef.current)
    }
    wheelPanQuietTimerRef.current = window.setTimeout(() => {
      wheelPanQuietTimerRef.current = null
      setPicturePanIfChanged(livePanRef.current)
    }, WHEEL_PAN_QUIET_MS)
  }

  function handleViewerPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return
    }

    const stage = event.currentTarget as HTMLDivElement
    const pointerState = pointerStateRef.current
    pointerState.activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    // Capture every pointer, not just the second: losing the first pointer's
    // events mid-pinch or mid-drag breaks gesture tracking.
    stage.setPointerCapture?.(event.pointerId)

    if (event.pointerType === 'touch') {
      const interactive = (event.target as Element | null)?.closest(INTERACTIVE_TAP_SELECTOR)
      touchTapRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTime: performance.now(),
        moved: false,
        // A second finger down turns the gesture into a pinch: it can never
        // resolve into a tap or a double-tap.
        multiTouch: pointerState.activePointers.size >= 2,
        interactiveTarget: Boolean(interactive),
      }
      if (pointerState.activePointers.size >= 2) {
        // A tap followed quickly by a pinch must not hide the chrome: cancel
        // the armed single-tap and forget the pending double-tap's first tap.
        cancelPendingStageTap()
        lastTapRef.current = null
      }
    }

      if (pointerState.activePointers.size === 1) {
        // Picture Mode's stage never scrolls, so pannability is the rendered
        // overflow check: at fit-screen a single finger must swipe-navigate
        // instead of being trapped in a drag that clamps to zero.
        const overflow = getWheelPanOverflow()
        const canPanHorizontally = isPictureMode ? overflow.horizontal : stage.scrollWidth > stage.clientWidth
        const canPanVertically = isPictureMode ? overflow.vertical : stage.scrollHeight > stage.clientHeight
        if (canPanHorizontally || canPanVertically) {
          dragStateRef.current = {
            isDragging: true,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            scrollLeft: stage.scrollLeft,
            scrollTop: stage.scrollTop,
            panX: livePanRef.current.x,
            panY: livePanRef.current.y,
          }
          stage.classList.add('viewer-stage-dragging')
          // The drag owns the pan from here: a pending wheel-pan quiet
          // commit must not land mid-drag.
          cancelPendingWheelPanQuiet()
          if (event.pointerType === 'mouse') {
            event.preventDefault()
          }
        } else if (event.pointerType !== 'mouse') {
          // Nothing to pan: remember the touch origin so a horizontal swipe
          // can navigate instead of doing nothing. Mouse drags belong to
          // drag/pan (and native drag-out), never to swipe navigation.
          swipeRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
          }
        }
      } else if (pointerState.activePointers.size === 2) {
      // A second finger turns the gesture into a pinch: the armed swipe must
      // not fire when the first finger lifts.
      swipeRef.current = null
      if (dragStateRef.current.isDragging) {
        dragStateRef.current.isDragging = false
        dragStateRef.current.pointerId = null
        stage.classList.remove('viewer-stage-dragging')
        cancelPendingPanRaf()
        if (isPictureMode) {
          setPicturePanIfChanged(livePanRef.current)
        }
      }
      const pointers = Array.from(pointerState.activePointers.values())
      const dx = pointers[1].x - pointers[0].x
      const dy = pointers[1].y - pointers[0].y
      pointerState.initialDistance = Math.sqrt(dx * dx + dy * dy)
      pointerState.initialZoom = getCurrentDisplayZoomPercent()
    }
  }

  function handleViewerPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const pointers = pointerStateRef.current.activePointers

    const tap = touchTapRef.current
    if (tap && tap.pointerId === event.pointerId && !tap.moved) {
      const dx = event.clientX - tap.startX
      const dy = event.clientY - tap.startY
      if (Math.hypot(dx, dy) > TOUCH_TAP_MOVE_THRESHOLD_PX) {
        tap.moved = true
      }
    }

    if (
      pointers.size === 1 &&
      dragStateRef.current.isDragging &&
      dragStateRef.current.pointerId === event.pointerId
    ) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const stage = viewerStageRef.current
      const dragState = dragStateRef.current
      if (!stage) {
        return
      }
      const deltaX = event.clientX - dragState.startX
      const deltaY = event.clientY - dragState.startY
      if (isPictureMode) {
        const clamped = getCurrentClampedPicturePan(dragState.panX + deltaX, dragState.panY + deltaY)
        livePanRef.current = clamped
        if (panRafRef.current === null) {
          panRafRef.current = requestAnimationFrame(() => {
            panRafRef.current = null
            const img = viewerImageRef.current
            if (img) {
              const rot = rotationRef.current
              img.style.transform = rot
                ? `translate(${livePanRef.current.x}px, ${livePanRef.current.y}px) rotate(${rot}deg)`
                : `translate(${livePanRef.current.x}px, ${livePanRef.current.y}px)`
            }
          })
        }
        return
      }
      stage.scrollLeft = dragState.scrollLeft - deltaX
      stage.scrollTop = dragState.scrollTop - deltaY
      return
    }

    if (pointers.size === 2 && pointers.has(event.pointerId)) {
      // Find the other pointer by iteration: Array.from allocated a throwaway
      // array on every pinch move.
      let otherId: number | undefined
      for (const id of pointers.keys()) {
        if (id !== event.pointerId) {
          otherId = id
          break
        }
      }
      if (otherId === undefined) return

      const other = pointers.get(otherId)
      if (!other) return

      const dx = other.x - event.clientX
      const dy = other.y - event.clientY
      const distance = Math.sqrt(dx * dx + dy * dy)

      if (pointerStateRef.current.initialDistance > 0) {
        const scale = distance / pointerStateRef.current.initialDistance
        // Coalesce per-move zoom changes into one commit per frame: a pinch
        // otherwise re-renders the whole app on every pointermove.
        pendingZoomRef.current = clampZoomPercent(pointerStateRef.current.initialZoom * scale)
        if (zoomRafRef.current === null) {
          zoomRafRef.current = requestAnimationFrame(() => {
            zoomRafRef.current = null
            commitPendingZoom()
          })
        }
      }

      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }
  }

  function handleViewerPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const stage = viewerStageRef.current
    pointerStateRef.current.activePointers.delete(event.pointerId)
    if (stage?.hasPointerCapture?.(event.pointerId)) {
      stage.releasePointerCapture(event.pointerId)
    }
    if (pointerStateRef.current.activePointers.size < 2) {
      pointerStateRef.current.initialDistance = 0
    }
    if (dragStateRef.current.isDragging && dragStateRef.current.pointerId === event.pointerId) {
      dragStateRef.current.isDragging = false
      dragStateRef.current.pointerId = null
      stage?.classList.remove('viewer-stage-dragging')
      cancelPendingPanRaf()
      if (isPictureMode) {
        setPicturePanIfChanged(livePanRef.current)
      }
    }
    if (zoomRafRef.current !== null) {
      cancelAnimationFrame(zoomRafRef.current)
      zoomRafRef.current = null
    }
    commitPendingZoom()
    evaluateTouchTap(event)
    const swipe = swipeRef.current
    if (swipe && swipe.pointerId === event.pointerId) {
      swipeRef.current = null
      const dx = event.clientX - swipe.startX
      const dy = event.clientY - swipe.startY
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) {
          onNavigateNext()
        } else {
          onNavigatePrev()
        }
      }
    }
  }

  // A cancelled pointer (iOS home-indicator swipe, system gesture) is never a
  // tap: drop the tap state and the armed single-tap timer, then run the same
  // release bookkeeping a pointerup would.
  function handleViewerPointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
    cancelPendingStageTap()
    touchTapRef.current = null
    handleViewerPointerUp(event)
  }

  // Pointer-driven tap resolution (docs §4.1): a clean touch tap inside the
  // double-tap window and radius is a double-tap zoom; anything else is a
  // single tap that fires `onStageTap` after the 260ms debounce.
  function evaluateTouchTap(event: ReactPointerEvent<HTMLDivElement>) {
    const tap = touchTapRef.current
    if (!tap || tap.pointerId !== event.pointerId) {
      return
    }
    touchTapRef.current = null
    const elapsed = performance.now() - tap.startTime
    if (tap.moved || tap.multiTouch || tap.interactiveTarget || elapsed >= TOUCH_TAP_MAX_DURATION_MS) {
      return
    }

    const last = lastTapRef.current
    const now = performance.now()
    if (
      last &&
      now - last.time < TOUCH_DOUBLE_TAP_WINDOW_MS &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) < TOUCH_DOUBLE_TAP_DISTANCE_PX
    ) {
      cancelPendingStageTap()
      lastTapRef.current = null
      lastTouchDoubleTapAtRef.current = now
      toggleZoomAtPoint(event.clientX, event.clientY)
      return
    }

    lastTapRef.current = { x: event.clientX, y: event.clientY, time: now }
    if (!onStageTap) {
      return
    }
    cancelPendingStageTap()
    stageTapTimerRef.current = window.setTimeout(() => {
      stageTapTimerRef.current = null
      // The single tap has been consumed: the next tap starts a fresh pair.
      lastTapRef.current = null
      onStageTap()
    }, TOUCH_SINGLE_TAP_DELAY_MS)
  }

  // Universal image-viewer affordance: double-click toggles fit ↔ 100%,
  // anchoring the clicked image point under the cursor when zooming in.
  function toggleZoomAtPoint(clientX?: number, clientY?: number) {
    if (fitMode === 'actual' || fitMode === 'custom') {
      changeFitMode('fit-screen')
      return
    }

    const stage = viewerStageRef.current
    const img = viewerImageRef.current
    const imgRect = img?.getBoundingClientRect()
    const stageRect = stage?.getBoundingClientRect()

    if (
      clientX === undefined ||
      clientY === undefined ||
      !stage ||
      !img ||
      !imgRect ||
      !stageRect ||
      imgRect.width <= 0 ||
      imgRect.height <= 0
    ) {
      changeFitMode('actual')
      return
    }

    const fracX = Math.max(0, Math.min(1, (clientX - imgRect.left) / imgRect.width))
    const fracY = Math.max(0, Math.min(1, (clientY - imgRect.top) / imgRect.height))
    const cursorX = clientX - stageRect.left
    const cursorY = clientY - stageRect.top

    if (isPictureMode) {
      const viewport = {
        width: stageRect.width > 0 ? stageRect.width : stage.clientWidth,
        height: stageRect.height > 0 ? stageRect.height : stage.clientHeight,
      }
      if (effectiveNaturalSize.width > 0 && effectiveNaturalSize.height > 0) {
        const targetPanX = (0.5 - fracX) * effectiveNaturalSize.width + (cursorX - viewport.width / 2)
        const targetPanY = (0.5 - fracY) * effectiveNaturalSize.height + (cursorY - viewport.height / 2)
        const clamped = getClampedPicturePan(
          { x: targetPanX, y: targetPanY },
          { width: effectiveNaturalSize.width, height: effectiveNaturalSize.height },
          viewport,
        )
        pendingPanRef.current = clamped
        if (selectedPath) {
          setCustomZoomPercent(getCurrentDisplayZoomPercent())
        }
        cancelPendingDoubleClickScrollRaf()
        cancelPendingPanRaf()
        livePanRef.current = clamped
        setPicturePan(clamped)
        setFitMode('actual')
        return
      }
      changeFitMode('actual')
      return
    }

    changeFitMode('actual')
    doubleClickScrollRafRef.current = requestAnimationFrame(() => {
      doubleClickScrollRafRef.current = null
      const currentStage = viewerStageRef.current
      const currentImg = viewerImageRef.current
      if (!currentStage || !currentImg) {
        return
      }
      const imgRectAfter = currentImg.getBoundingClientRect()
      if (imgRectAfter.width <= 0 || imgRectAfter.height <= 0) {
        return
      }
      const stageRectAfter = currentStage.getBoundingClientRect()
      const imgOffsetLeft = imgRectAfter.left - stageRectAfter.left + currentStage.scrollLeft
      const imgOffsetTop = imgRectAfter.top - stageRectAfter.top + currentStage.scrollTop
      currentStage.scrollLeft = Math.max(0, imgOffsetLeft + fracX * imgRectAfter.width - cursorX)
      currentStage.scrollTop = Math.max(0, imgOffsetTop + fracY * imgRectAfter.height - cursorY)
    })
  }

  function handleViewerDoubleClick(event?: ReactMouseEvent<HTMLDivElement>) {
    // Swallow the synthetic dblclick a browser may still emit for a touch
    // double-tap it already resolved through pointer events.
    if (
      lastTouchDoubleTapAtRef.current > 0 &&
      performance.now() - lastTouchDoubleTapAtRef.current < TOUCH_SYNTHETIC_DBCLICK_SUPPRESS_MS
    ) {
      return
    }
    toggleZoomAtPoint(event?.clientX, event?.clientY)
  }

  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => {})
  useEffect(() => {
    wheelHandlerRef.current = handleViewerWheel
  })

  // The wheel-zoom rAF callback must run the latest commitWheelZoom, not the
  // closure captured when the gesture started — a navigation or fit-mode change
  // in the same frame would otherwise commit a stale zoom.
  const commitWheelZoomRef = useRef<() => void>(() => {})
  useEffect(() => {
    commitWheelZoomRef.current = commitWheelZoom
  })

  // React registers onWheel as a passive listener at the root, which makes
  // preventDefault() a no-op — bind a native non-passive listener on the stage.
  // Keyed on path (not the item object) so background dimension merges don't
  // churn the listener subscription, and on isStageMounted so returning from
  // Grid/Compare to Loupe on the same selectedPath rebinds onto the newly
  // mounted stage node.
  useEffect(() => {
    const stage = viewerStageRef.current
    if (!stage) return
    const listener = (event: WheelEvent) => wheelHandlerRef.current(event)
    stage.addEventListener('wheel', listener, { passive: false })
    return () => stage.removeEventListener('wheel', listener)
  }, [viewerStageRef, selectedPath, isStageMountedFlag])

  // The gesturestart guard lives in Viewer.tsx keyed on the stage mount: when
  // the app boots in Mobile Grid View the Viewer is unmounted, so a ref-only
  // dependency here would never bind and Safari would page-zoom the pinch.

  // The grab cursor is an affordance: it must only show while the image can
  // actually be panned, not on every stage.
  const updatePannableClass = useCallback(() => {
    const stage = viewerStageRef.current
    if (!stage) {
      return
    }
    const state = pannableStateRef.current
    let canPan: boolean
    if (state.isPictureMode) {
      const overflow = getPictureModeOverflow(
        stage,
        state.effectiveNaturalSize,
        state.fitMode,
        state.customZoomPercent,
      )
      canPan = overflow.horizontal || overflow.vertical
    } else {
      canPan = stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight
    }
    stage.classList.toggle('viewer-stage-pannable', canPan)
  }, [viewerStageRef])

  const updateRenderedWidth = useCallback(() => {
    const imageElement = viewerImageRef.current
    if (imageElement && imageElement.naturalWidth > 0) {
      renderedWidthRef.current = imageElement.getBoundingClientRect().width
    }
  }, [viewerImageRef, renderedWidthRef])

  // Both resize listeners were bound per state change and re-read layout on
  // every event. One listener, bound once, reads latest values from refs and
  // re-runs the updates only when the stage geometry actually changed.
  const handleWindowResize = useCallback(() => {
    const stage = viewerStageRef.current
    if (!stage) {
      return
    }
    if (
      stage.clientWidth === lastStageSizeRef.current.width &&
      stage.clientHeight === lastStageSizeRef.current.height
    ) {
      return
    }
    lastStageSizeRef.current = { width: stage.clientWidth, height: stage.clientHeight }
    updatePannableClass()
    updateRenderedWidth()
  }, [viewerStageRef, updatePannableClass, updateRenderedWidth])

  useEffect(() => {
    pannableStateRef.current = { isPictureMode, effectiveNaturalSize, fitMode, customZoomPercent }
    updatePannableClass()
  }, [isPictureMode, effectiveNaturalSize, fitMode, customZoomPercent, selectedPath, isStageMountedFlag, updatePannableClass])

  useEffect(() => {
    updateRenderedWidth()
  }, [fitMode, customZoomPercent, selectedPath, isStageMountedFlag, updateRenderedWidth])

  useEffect(() => {
    window.addEventListener('resize', handleWindowResize)
    return () => window.removeEventListener('resize', handleWindowResize)
  }, [handleWindowResize])

  useEffect(() => cancelPendingPanRaf, [cancelPendingPanRaf])
  useEffect(() => cancelPendingDoubleClickScrollRaf, [cancelPendingDoubleClickScrollRaf])
  useEffect(() => cancelPendingWheelPanQuiet, [cancelPendingWheelPanQuiet])
  useEffect(() => cancelPendingStageTap, [cancelPendingStageTap])
  useEffect(
    () => () => {
      if (zoomAnchorRafRef.current !== null) cancelAnimationFrame(zoomAnchorRafRef.current)
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current)
      if (wheelZoomRafRef.current !== null) cancelAnimationFrame(wheelZoomRafRef.current)
      if (wheelPanRafRef.current !== null) cancelAnimationFrame(wheelPanRafRef.current)
    },
    [],
  )

  // Pan resets only when the image or the mode changes — never on zoom.
  // Keying this on zoom made every Ctrl+wheel tick snap the pan back to
  // center, which made zooming into a detail impossible. As the image
  // geometry changes the pan is instead re-clamped by the effect below.
  useEffect(() => {
    cancelPendingPanRaf()
    cancelPendingWheelPanQuiet()
    cancelPendingWheelZoom()
    cancelPendingWheelPan()
    if (pendingPanRef.current !== null) {
      const nextPan = pendingPanRef.current
      pendingPanRef.current = null
      livePanRef.current = nextPan
      setPicturePan(nextPan)
      return
    }
    setPicturePanIfChanged({ x: 0, y: 0 })
  }, [selectedIndex, isPictureMode, fitMode, cancelPendingPanRaf, cancelPendingWheelPanQuiet, cancelPendingWheelZoom, cancelPendingWheelPan, setPicturePanIfChanged])

  useEffect(() => {
    if (!isPictureMode) {
      return
    }

    const stage = viewerStageRef.current
    if (stage) {
      stage.scrollLeft = 0
      stage.scrollTop = 0
    }

    setPicturePanIfChanged(getCurrentClampedPicturePan(livePanRef.current.x, livePanRef.current.y))
  }, [isPictureMode, selectedPath, viewerStageRef, getCurrentClampedPicturePan, setPicturePanIfChanged])

  // Stable identities for the returned gesture handlers: App passes them to
  // the memoized Viewer, and a fresh function per render would defeat the
  // memo on every unrelated root re-render. The wrappers dispatch through a
  // ref that the latest render keeps current.
  const gestureHandlersRef = useRef({
    onDoubleClick: handleViewerDoubleClick,
    onPointerDown: handleViewerPointerDown,
    onPointerMove: handleViewerPointerMove,
    onPointerUp: handleViewerPointerUp,
    onPointerCancel: handleViewerPointerCancel,
  })
  useEffect(() => {
    gestureHandlersRef.current = {
      onDoubleClick: handleViewerDoubleClick,
      onPointerDown: handleViewerPointerDown,
      onPointerMove: handleViewerPointerMove,
      onPointerUp: handleViewerPointerUp,
      onPointerCancel: handleViewerPointerCancel,
    }
  })

  const stableGestureHandlers = useMemo(
    () => ({
      onDoubleClick: (event?: ReactMouseEvent<HTMLDivElement>) =>
        gestureHandlersRef.current.onDoubleClick(event),
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) =>
        gestureHandlersRef.current.onPointerDown(event),
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) =>
        gestureHandlersRef.current.onPointerMove(event),
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) =>
        gestureHandlersRef.current.onPointerUp(event),
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) =>
        gestureHandlersRef.current.onPointerCancel(event),
    }),
    [],
  )

  return {
    fitMode,
    customZoomPercent,
    picturePan,
    changeFitMode,
    setCustomZoomPercent,
    zoomIn,
    zoomOut,
    onDoubleClick: stableGestureHandlers.onDoubleClick,
    onPointerDown: stableGestureHandlers.onPointerDown,
    onPointerMove: stableGestureHandlers.onPointerMove,
    onPointerUp: stableGestureHandlers.onPointerUp,
    onPointerCancel: stableGestureHandlers.onPointerCancel,
  }
}
