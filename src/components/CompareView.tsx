import type { ImageItem, TagIndex } from '../types'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ArrowLeftRight, Link2, Maximize, Minus, Plus, Star, Unlink2 } from 'lucide-react'
import { formatFileSize, formatResolution } from '../utils/format'
import { getDisplayUrl, isPreviewToOriginalUpgrade, isSamePreviewMetadataHydration } from '../utils/display'
import { getTagEntry } from '../utils/tags'
import {
  ZOOM_STEP,
  clampZoomPercent,
  getClampedPicturePan,
  getDisplayZoomPercent,
  getRenderedImageSize,
} from '../utils/zoom'
import {
  computeAnchoredComparePan,
  type CompareFitMode,
  type ComparePaneTransform,
  type CompareSide,
} from '../utils/compare'

// Imperative surface App drives from the global keyboard map (docs section 6):
// `1`/`4` and the header zoom controls all route through applyZoom; toggleSync
// and swap mirror the L and X keys.
export interface CompareViewHandle {
  applyZoom: (mode: 'fit' | 'actual' | 'in' | 'out') => void
  toggleSync: () => void
  swap: () => void
}

interface CompareViewProps {
  leftImage: ImageItem | null
  rightImage: ImageItem | null
  leftPosition: string
  rightPosition: string
  activeSide: 'left' | 'right'
  isSynced: boolean
  isSharpened: boolean
  tagIndex: TagIndex | null
  selectedTags: Set<string>
  onToggleSync: () => void
  onSwap: () => void
  onFocusSide: (side: 'left' | 'right') => void
  onExit: () => void
  onPaneContextMenu: (image: ImageItem, event: ReactMouseEvent) => void
  onTagClick: (tag: string) => void
  /** Favorites (docs/FAVORITES-DESIGN.md §5): per-pane Star buttons inside
   *  each pane's info bar. Optional so existing compositions keep
   *  typechecking until App wires them. */
  leftIsFavorite?: boolean
  rightIsFavorite?: boolean
  onToggleFavorite?: (side: 'left' | 'right') => void
}

const INITIAL_TRANSFORM: ComparePaneTransform = {
  fitMode: 'fit-screen',
  zoomPercent: 100,
  pan: { x: 0, y: 0 },
}

// Quiet period after which a wheel-pan gesture commits its live pan into React
// state — the same 150ms window useViewerTransform uses.
const WHEEL_PAN_QUIET_MS = 150

type Transforms = { left: ComparePaneTransform; right: ComparePaneTransform }

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

// The per-pane image style. fit-screen lets CSS size the image (width/height
// 100%, object-fit contain); actual/custom pin explicit pixel dimensions so the
// pane overflows and the translate pan moves real pixels.
function paneImageStyle(
  transform: ComparePaneTransform,
  natural: { width: number; height: number },
): CSSProperties {
  const base: CSSProperties = {
    transform: `translate(${transform.pan.x}px, ${transform.pan.y}px)`,
  }
  if (transform.fitMode === 'fit-screen' || natural.width <= 0 || natural.height <= 0) {
    return base
  }
  const scale = transform.fitMode === 'actual' ? 1 : transform.zoomPercent / 100
  return {
    ...base,
    width: `${Math.round(natural.width * scale)}px`,
    height: `${Math.round(natural.height * scale)}px`,
    maxWidth: 'none',
    maxHeight: 'none',
  }
}

// Per-pane preview→original hot-swap, mirroring Viewer.tsx: hold the previous
// renderedUrl on screen while the upgraded URL preloads, so zooming to 100%
// never blanks the pane. Navigation (a different path) swaps immediately.
function usePaneHotSwapUrl(
  image: ImageItem | null,
  fitMode: CompareFitMode,
  zoomPercent: number,
  stageSize: { width: number; height: number } | undefined,
): string {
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

  return renderedUrl || displayUrl
}

function CompareView({
  leftImage,
  rightImage,
  leftPosition,
  rightPosition,
  activeSide,
  isSynced,
  isSharpened,
  tagIndex,
  selectedTags,
  onToggleSync,
  onSwap,
  onFocusSide,
  onExit,
  onPaneContextMenu,
  onTagClick,
  leftIsFavorite = false,
  rightIsFavorite = false,
  onToggleFavorite,
}: CompareViewProps, ref: React.Ref<CompareViewHandle>) {
  const [transforms, setTransforms] = useState<Transforms>({
    left: INITIAL_TRANSFORM,
    right: INITIAL_TRANSFORM,
  })
  const [leftStageSize, setLeftStageSize] = useState<{ width: number; height: number } | undefined>(undefined)
  const [rightStageSize, setRightStageSize] = useState<{ width: number; height: number } | undefined>(undefined)

  // Gesture source of truth. The ref mirrors state synchronously so rAF/timer
  // callbacks and pointer handlers never read a stale transform; the live pan
  // refs hold the in-flight pan during a drag/wheel-pan so the coalesced rAF
  // can write style.transform with zero React re-renders per tick.
  const transformsRef = useRef<Transforms>(transforms)
  const leftLivePanRef = useRef({ x: 0, y: 0 })
  const rightLivePanRef = useRef({ x: 0, y: 0 })
  const leftStageRef = useRef<HTMLDivElement>(null)
  const rightStageRef = useRef<HTMLDivElement>(null)
  const leftImgRef = useRef<HTMLImageElement>(null)
  const rightImgRef = useRef<HTMLImageElement>(null)

  const dragStateRef = useRef<{
    isDragging: boolean
    pointerId: number | null
    side: CompareSide
    startX: number
    startY: number
    leftPanX: number
    leftPanY: number
    rightPanX: number
    rightPanY: number
  }>({
    isDragging: false,
    pointerId: null,
    side: 'left',
    startX: 0,
    startY: 0,
    leftPanX: 0,
    leftPanY: 0,
    rightPanX: 0,
    rightPanY: 0,
  })
  const panRafRef = useRef<number | null>(null)
  const wheelZoomRef = useRef<{ delta: number; clientX: number; clientY: number; side: CompareSide } | null>(null)
  const wheelZoomRafRef = useRef<number | null>(null)
  const wheelPanQuietTimerRef = useRef<number | null>(null)

  // Latest-value refs for the gesture handlers and the imperative handle.
  // The image refs are assigned during render (the standard latest-ref
  // pattern) so the once-captured applyZoom closure always reads the current
  // pane images for natural-size math.
  const isSyncedRef = useRef(isSynced)
  const activeSideRef = useRef(activeSide)
  const onToggleSyncRef = useRef(onToggleSync)
  const onSwapRef = useRef(onSwap)
  const leftImageRef = useRef(leftImage)
  const rightImageRef = useRef(rightImage)
  leftImageRef.current = leftImage
  rightImageRef.current = rightImage
  const leftPathRef = useRef(leftImage?.path ?? null)
  const rightPathRef = useRef(rightImage?.path ?? null)

  useEffect(() => {
    isSyncedRef.current = isSynced
    activeSideRef.current = activeSide
    onToggleSyncRef.current = onToggleSync
    onSwapRef.current = onSwap
  })

  // Single writer for transform state: keeps the ref and the live pan refs in
  // lockstep with React state so every gesture path reads consistent values.
  const applyTransforms = useMemo(
    () => (updater: (current: Transforms) => Transforms) => {
      const next = updater(transformsRef.current)
      transformsRef.current = next
      leftLivePanRef.current = { x: next.left.pan.x, y: next.left.pan.y }
      rightLivePanRef.current = { x: next.right.pan.x, y: next.right.pan.y }
      setTransforms(next)
    },
    [],
  )

  const getStage = (side: CompareSide): HTMLDivElement | null =>
    side === 'left' ? leftStageRef.current : rightStageRef.current
  const getImg = (side: CompareSide): HTMLImageElement | null =>
    side === 'left' ? leftImgRef.current : rightImgRef.current

  const getViewport = (side: CompareSide): { width: number; height: number } => {
    const stage = getStage(side)
    if (stage && stage.clientWidth > 0 && stage.clientHeight > 0) {
      return { width: stage.clientWidth, height: stage.clientHeight }
    }
    // Unmeasured stage: each pane owns half the window width.
    return { width: Math.max(1, window.innerWidth / 2), height: Math.max(1, window.innerHeight) }
  }

  const getNaturalSize = (side: CompareSide): { width: number; height: number } => {
    const image = side === 'left' ? leftImageRef.current : rightImageRef.current
    const width = image?.width ?? 0
    const height = image?.height ?? 0
    if (width > 0 && height > 0) {
      return { width, height }
    }
    const img = getImg(side)
    const naturalWidth = img?.naturalWidth ?? 0
    const naturalHeight = img?.naturalHeight ?? 0
    if (naturalWidth > 0 && naturalHeight > 0) {
      return { width: naturalWidth, height: naturalHeight }
    }
    return { width: 0, height: 0 }
  }

  const clampPanePan = (
    side: CompareSide,
    pan: { x: number; y: number },
    transform: ComparePaneTransform,
  ): { x: number; y: number } => {
    const natural = getNaturalSize(side)
    if (natural.width <= 0 || natural.height <= 0) {
      return pan
    }
    const viewport = getViewport(side)
    const rendered = getRenderedImageSize(natural, transform.fitMode, transform.zoomPercent, viewport)
    return getClampedPicturePan(pan, rendered, viewport)
  }

  const getWheelPanOverflow = (side: CompareSide): { vertical: boolean; horizontal: boolean } => {
    const stage = getStage(side)
    const transform = transformsRef.current[side]
    const natural = getNaturalSize(side)
    if (!stage || natural.width <= 0 || natural.height <= 0) {
      return { vertical: false, horizontal: false }
    }
    const viewport = { width: stage.clientWidth, height: stage.clientHeight }
    const rendered = getRenderedImageSize(natural, transform.fitMode, transform.zoomPercent, viewport)
    return {
      vertical: rendered.height > viewport.height + 1,
      horizontal: rendered.width > viewport.width + 1,
    }
  }

  const writeLiveTransforms = () => {
    const leftImg = leftImgRef.current
    const rightImg = rightImgRef.current
    if (leftImg) {
      leftImg.style.transform = `translate(${leftLivePanRef.current.x}px, ${leftLivePanRef.current.y}px)`
    }
    if (rightImg) {
      rightImg.style.transform = `translate(${rightLivePanRef.current.x}px, ${rightLivePanRef.current.y}px)`
    }
  }

  // One coalesced rAF for the whole drag/wheel-pan gesture: the latest clamped
  // live pans are written straight onto both img refs, no React commit per tick.
  const schedulePanWrite = () => {
    if (panRafRef.current === null) {
      panRafRef.current = requestAnimationFrame(() => {
        panRafRef.current = null
        writeLiveTransforms()
      })
    }
  }

  const cancelPendingPanRaf = () => {
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current)
      panRafRef.current = null
    }
  }

  const cancelPendingWheelPanQuiet = () => {
    if (wheelPanQuietTimerRef.current !== null) {
      window.clearTimeout(wheelPanQuietTimerRef.current)
      wheelPanQuietTimerRef.current = null
    }
  }

  const commitLivePans = () => {
    applyTransforms((current) => ({
      left: { ...current.left, pan: { x: leftLivePanRef.current.x, y: leftLivePanRef.current.y } },
      right: { ...current.right, pan: { x: rightLivePanRef.current.x, y: rightLivePanRef.current.y } },
    }))
  }

  // ---- Pointer drag -------------------------------------------------------
  const handlePanePointerDown = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return
    }
    const transform = transformsRef.current[side]
    if (transform.fitMode === 'fit-screen') {
      // Nothing overflows at fit: the click belongs to focus, not to a pan.
      return
    }
    const stage = event.currentTarget
    stage.setPointerCapture?.(event.pointerId)
    // The drag owns the pan from here: a pending wheel-pan quiet commit must
    // not land mid-drag.
    cancelPendingWheelPanQuiet()
    dragStateRef.current = {
      isDragging: true,
      pointerId: event.pointerId,
      side,
      startX: event.clientX,
      startY: event.clientY,
      leftPanX: leftLivePanRef.current.x,
      leftPanY: leftLivePanRef.current.y,
      rightPanX: rightLivePanRef.current.x,
      rightPanY: rightLivePanRef.current.y,
    }
    if (event.pointerType === 'mouse') {
      event.preventDefault()
    }
  }

  const handlePanePointerMove = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current
    if (!drag.isDragging || drag.pointerId !== event.pointerId) {
      return
    }
    const deltaX = event.clientX - drag.startX
    const deltaY = event.clientY - drag.startY
    const sides: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [drag.side]
    for (const target of sides) {
      const transform = transformsRef.current[target]
      const basePan =
        target === 'left' ? { x: drag.leftPanX, y: drag.leftPanY } : { x: drag.rightPanX, y: drag.rightPanY }
      // Each pane clamps to its OWN bounds; the shared delta preserves whatever
      // relative offset the two panes had while unlocked.
      const next = clampPanePan(target, { x: basePan.x + deltaX, y: basePan.y + deltaY }, transform)
      if (target === 'left') {
        leftLivePanRef.current = next
      } else {
        rightLivePanRef.current = next
      }
    }
    schedulePanWrite()
  }

  const handlePanePointerUp = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    const stage = event.currentTarget
    if (stage.hasPointerCapture?.(event.pointerId)) {
      stage.releasePointerCapture(event.pointerId)
    }
    const drag = dragStateRef.current
    if (!drag.isDragging || drag.pointerId !== event.pointerId) {
      return
    }
    drag.isDragging = false
    drag.pointerId = null
    cancelPendingPanRaf()
    commitLivePans()
  }

  // ---- Double-click: fit ↔ 100% anchored at the clicked point --------------
  const handlePaneDoubleClick = (side: CompareSide, event: ReactMouseEvent<HTMLDivElement>) => {
    const transform = transformsRef.current[side]
    const targets: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [side]

    if (transform.fitMode !== 'fit-screen') {
      // Already zoomed: snap the target panes back to fit-screen, centred.
      applyTransforms((current) => {
        const next = { ...current }
        for (const target of targets) {
          next[target] = { ...INITIAL_TRANSFORM }
        }
        return next
      })
      return
    }

    const img = getImg(side)
    const stage = getStage(side)
    if (!img || !stage) {
      return
    }
    const imgRect = img.getBoundingClientRect()
    const stageRect = stage.getBoundingClientRect()
    if (imgRect.width <= 0 || imgRect.height <= 0) {
      return
    }
    const fracX = clamp01((event.clientX - imgRect.left) / imgRect.width)
    const fracY = clamp01((event.clientY - imgRect.top) / imgRect.height)
    const cursorX = event.clientX - stageRect.left
    const cursorY = event.clientY - stageRect.top

    applyTransforms((current) => {
      const next = { ...current }
      for (const target of targets) {
        const natural = getNaturalSize(target)
        if (natural.width <= 0 || natural.height <= 0) {
          next[target] = { fitMode: 'actual', zoomPercent: 100, pan: { x: 0, y: 0 } }
          continue
        }
        // Each pane anchors the same image point with its own natural size and
        // viewport, so both panes show the detail at the same place.
        const pan = computeAnchoredComparePan(fracX, fracY, cursorX, cursorY, natural, getViewport(target))
        next[target] = { fitMode: 'actual', zoomPercent: 100, pan }
      }
      return next
    })
  }

  // ---- Ctrl+wheel zoom (rAF-coalesced, anchored at the cursor) -------------
  const commitWheelZoom = () => {
    const pending = wheelZoomRef.current
    wheelZoomRef.current = null
    if (!pending) {
      return
    }
    const sides: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [pending.side]
    // The anchor point is read ONCE from the pane under the cursor, mirroring
    // handlePaneDoubleClick: recomputing it per pane against that pane's own
    // rect slams the opposite pane to its pan boundary, because its stage
    // starts far from the cursor (cursorX goes negative and frac clamps to 0).
    const anchorImg = getImg(pending.side)
    const anchorStage = getStage(pending.side)
    const anchorImgRect = anchorImg ? anchorImg.getBoundingClientRect() : null
    const anchorStageRect = anchorStage ? anchorStage.getBoundingClientRect() : null
    const anchorFracX =
      anchorImgRect && anchorImgRect.width > 0
        ? clamp01((pending.clientX - anchorImgRect.left) / anchorImgRect.width)
        : 0.5
    const anchorFracY =
      anchorImgRect && anchorImgRect.height > 0
        ? clamp01((pending.clientY - anchorImgRect.top) / anchorImgRect.height)
        : 0.5
    const anchorCursorX = anchorStageRect ? pending.clientX - anchorStageRect.left : pending.clientX
    const anchorCursorY = anchorStageRect ? pending.clientY - anchorStageRect.top : pending.clientY
    applyTransforms((current) => {
      const next = { ...current }
      for (const side of sides) {
        const transform = current[side]
        const img = getImg(side)
        const stage = getStage(side)
        const natural = getNaturalSize(side)
        if (!stage || natural.width <= 0 || natural.height <= 0) {
          continue
        }
        // Anchor rects are read BEFORE the zoom state change so the gesture
        // never reads layout after its own style write.
        const imgRect = img ? img.getBoundingClientRect() : null
        const baseWidth = img && img.naturalWidth > 0 ? img.naturalWidth : natural.width
        const baseZoom =
          transform.fitMode === 'custom'
            ? transform.zoomPercent
            : imgRect && imgRect.width > 0
              ? getDisplayZoomPercent(natural, transform.fitMode, transform.zoomPercent, false, baseWidth, imgRect.width)
              : transform.zoomPercent
        const nextZoom = clampZoomPercent(baseZoom + pending.delta)
        let pan = transform.pan
        if (imgRect && imgRect.width > 0 && imgRect.height > 0) {
          const target = {
            width: (natural.width * nextZoom) / 100,
            height: (natural.height * nextZoom) / 100,
          }
          pan = computeAnchoredComparePan(anchorFracX, anchorFracY, anchorCursorX, anchorCursorY, target, getViewport(side))
        }
        next[side] = { fitMode: 'custom', zoomPercent: nextZoom, pan }
      }
      return next
    })
  }

  const commitWheelZoomRef = useRef(commitWheelZoom)
  useEffect(() => {
    commitWheelZoomRef.current = commitWheelZoom
  })

  // ---- Wheel-pan while zoomed (rAF-coalesced, commits on a quiet window) ---
  const panByDelta = (side: CompareSide, deltaX: number, deltaY: number) => {
    const sides: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [side]
    for (const target of sides) {
      const transform = transformsRef.current[target]
      const live = target === 'left' ? leftLivePanRef.current : rightLivePanRef.current
      const next = clampPanePan(target, { x: live.x - deltaX, y: live.y - deltaY }, transform)
      if (target === 'left') {
        leftLivePanRef.current = next
      } else {
        rightLivePanRef.current = next
      }
    }
    schedulePanWrite()
    cancelPendingWheelPanQuiet()
    wheelPanQuietTimerRef.current = window.setTimeout(() => {
      wheelPanQuietTimerRef.current = null
      commitLivePans()
    }, WHEEL_PAN_QUIET_MS)
  }

  const handleWheel = (side: CompareSide, event: WheelEvent) => {
    if (event.ctrlKey) {
      event.preventDefault()
      const delta = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP
      const pending = wheelZoomRef.current
      if (pending) {
        pending.delta += delta
        pending.clientX = event.clientX
        pending.clientY = event.clientY
        pending.side = side
      } else {
        wheelZoomRef.current = { delta, clientX: event.clientX, clientY: event.clientY, side }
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
    const transform = transformsRef.current[side]
    if (transform.fitMode === 'fit-screen') {
      return
    }
    const overflow = getWheelPanOverflow(side)
    if (!overflow.vertical && !overflow.horizontal) {
      return
    }
    const deltaX = event.shiftKey && overflow.horizontal ? event.deltaY : 0
    const deltaY = event.shiftKey && overflow.horizontal ? 0 : event.deltaY
    panByDelta(side, deltaX, deltaY)
  }

  const wheelHandlerRef = useRef(handleWheel)
  useEffect(() => {
    wheelHandlerRef.current = handleWheel
  })

  // React registers onWheel as passive at the root, so bind native non-passive
  // listeners on both stages once; the handler dispatches through a ref.
  useEffect(() => {
    const leftStage = leftStageRef.current
    const rightStage = rightStageRef.current
    if (!leftStage || !rightStage) {
      return
    }
    const leftListener = (event: WheelEvent) => wheelHandlerRef.current('left', event)
    const rightListener = (event: WheelEvent) => wheelHandlerRef.current('right', event)
    leftStage.addEventListener('wheel', leftListener, { passive: false })
    rightStage.addEventListener('wheel', rightListener, { passive: false })
    return () => {
      leftStage.removeEventListener('wheel', leftListener)
      rightStage.removeEventListener('wheel', rightListener)
    }
  }, [])

  // ---- Stage sizing (viewport for clamping + the display-URL decision) -----
  useEffect(() => {
    const leftStage = leftStageRef.current
    const rightStage = rightStageRef.current
    if (!leftStage || !rightStage) {
      return
    }
    const update = () => {
      const read = (el: HTMLDivElement) =>
        el.clientWidth > 0 && el.clientHeight > 0
          ? { width: el.clientWidth, height: el.clientHeight }
          : undefined
      setLeftStageSize(read(leftStage))
      setRightStageSize(read(rightStage))
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(update)
    observer.observe(leftStage)
    observer.observe(rightStage)
    return () => observer.disconnect()
  }, [])

  // ---- Image switch: keep zoom, re-clamp pan (synced) or reset pan --------
  useEffect(() => {
    const path = leftImage?.path ?? null
    if (path === leftPathRef.current) {
      return
    }
    leftPathRef.current = path
    if (path === null) {
      return
    }
    applyTransforms((current) => {
      const transform = current.left
      if (isSyncedRef.current) {
        return { ...current, left: { ...transform, pan: clampPanePan('left', transform.pan, transform) } }
      }
      return { ...current, left: { ...transform, pan: { x: 0, y: 0 } } }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftImage?.path])

  useEffect(() => {
    const path = rightImage?.path ?? null
    if (path === rightPathRef.current) {
      return
    }
    rightPathRef.current = path
    if (path === null) {
      return
    }
    applyTransforms((current) => {
      const transform = current.right
      if (isSyncedRef.current) {
        return { ...current, right: { ...transform, pan: clampPanePan('right', transform.pan, transform) } }
      }
      return { ...current, right: { ...transform, pan: { x: 0, y: 0 } } }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightImage?.path])

  // ---- Imperative zoom + handle -------------------------------------------
  const applyZoom = (mode: 'fit' | 'actual' | 'in' | 'out') => {
    const targets: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [activeSideRef.current]
    applyTransforms((current) => {
      const next = { ...current }
      for (const side of targets) {
        const transform = current[side]
        if (mode === 'fit') {
          next[side] = { ...INITIAL_TRANSFORM }
          continue
        }
        if (mode === 'actual') {
          next[side] = { fitMode: 'actual', zoomPercent: 100, pan: { x: 0, y: 0 } }
          continue
        }
        const natural = getNaturalSize(side)
        const img = getImg(side)
        const baseWidth = img && img.naturalWidth > 0 ? img.naturalWidth : natural.width
        const imgRect = img ? img.getBoundingClientRect() : null
        const baseZoom =
          transform.fitMode === 'custom'
            ? transform.zoomPercent
            : imgRect && imgRect.width > 0 && natural.width > 0
              ? getDisplayZoomPercent(natural, transform.fitMode, transform.zoomPercent, false, baseWidth, imgRect.width)
              : transform.zoomPercent
        const nextZoom = clampZoomPercent(baseZoom + (mode === 'in' ? ZOOM_STEP : -ZOOM_STEP))
        const nextTransform: ComparePaneTransform = { fitMode: 'custom', zoomPercent: nextZoom, pan: transform.pan }
        next[side] = { ...nextTransform, pan: clampPanePan(side, transform.pan, nextTransform) }
      }
      return next
    })
  }

  useImperativeHandle(
    ref,
    () => ({
      applyZoom,
      toggleSync: () => onToggleSyncRef.current(),
      swap: () => onSwapRef.current(),
    }),
    // applyZoom reads only refs, so a stable identity keeps App's ref stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const activeTransform = transforms[activeSide]
  const zoomLabel =
    activeTransform.fitMode === 'custom'
      ? `${activeTransform.zoomPercent}%`
      : activeTransform.fitMode === 'actual'
        ? '100%'
        : 'Fit'

  const handleZoomReadoutClick = () => {
    applyZoom(activeTransform.fitMode === 'fit-screen' ? 'actual' : 'fit')
  }

  const leftRenderedUrl = usePaneHotSwapUrl(leftImage, transforms.left.fitMode, transforms.left.zoomPercent, leftStageSize)
  const rightRenderedUrl = usePaneHotSwapUrl(rightImage, transforms.right.fitMode, transforms.right.zoomPercent, rightStageSize)

  // Cleanup for every pending frame/timer.
  useEffect(
    () => () => {
      cancelPendingPanRaf()
      cancelPendingWheelPanQuiet()
      if (wheelZoomRafRef.current !== null) {
        cancelAnimationFrame(wheelZoomRafRef.current)
        wheelZoomRafRef.current = null
      }
    },
    [],
  )

  const renderPane = (side: CompareSide, image: ImageItem | null, position: string, renderedUrl: string) => {
    const transform = transforms[side]
    const isActive = activeSide === side
    const isFavorite = side === 'left' ? leftIsFavorite : rightIsFavorite
    const tags = image && tagIndex ? (getTagEntry(tagIndex.images, image.name)?.tags ?? []) : []
    const natural = getNaturalSize(side)
    const imgStyle = paneImageStyle(transform, natural)
    const isZoomed = transform.fitMode !== 'fit-screen'
    return (
      <div
        className={`compare-pane${isActive ? ' compare-pane-active' : ''}${isZoomed ? ' compare-pane-zoomed' : ''}`}
        onClick={() => onFocusSide(side)}
        onContextMenu={(event) => {
          if (image) {
            onPaneContextMenu(image, event)
          }
        }}
      >
        {/* Pointer capture and double-click live on the STAGE only: the footer
            bar holds clickable tag chips, and a pane-wide pointerdown would
            swallow their clicks (and double-clicks) while zoomed. */}
        <div
          className="compare-pane-stage"
          ref={side === 'left' ? leftStageRef : rightStageRef}
          onPointerDown={(event) => handlePanePointerDown(side, event)}
          onPointerMove={(event) => handlePanePointerMove(side, event)}
          onPointerUp={(event) => handlePanePointerUp(side, event)}
          onPointerCancel={(event) => handlePanePointerUp(side, event)}
          onDoubleClick={(event) => handlePaneDoubleClick(side, event)}
        >
          {image ? (
            <img
              ref={side === 'left' ? leftImgRef : rightImgRef}
              className={`compare-pane-image${isZoomed ? ' compare-pane-image-zoomed' : ''}${isSharpened ? ' viewer-image-sharpened' : ''}`}
              src={renderedUrl}
              alt={image.name}
              style={imgStyle}
              decoding="async"
              draggable={false}
            />
          ) : null}
        </div>
        <span className="compare-pane-badge" aria-hidden="true">
          {side === 'left' ? 'A' : 'B'}
        </span>
        <div className="compare-pane-bar">
          {onToggleFavorite ? (
            <button
              type="button"
              className={`compare-pane-favorite${isFavorite ? ' compare-pane-favorite-active' : ''}`}
              aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-pressed={isFavorite}
              title="Favorite (Shift+F)"
              onClick={(event) => {
                // The bar lives inside the pane: stop the click from bubbling
                // into the pane's focus handler.
                event.stopPropagation()
                onToggleFavorite(side)
              }}
            >
              <Star
                size={13}
                strokeWidth={1.75}
                fill={isFavorite ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>
          ) : null}
          <span className="compare-pane-pos">{position}</span>
          <strong className="compare-pane-name" title={image?.name}>
            {image?.name ?? ''}
          </strong>
          <span className="compare-pane-res">{image ? formatResolution(image) : ''}</span>
          <span className="compare-pane-size">{image ? formatFileSize(image.size) : ''}</span>
          {tags.length > 0 ? (
            <span className="compare-pane-tags">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`viewer-tag viewer-tag-button${selectedTags.has(tag) ? ' viewer-tag-active' : ''}`}
                  aria-pressed={selectedTags.has(tag)}
                  onClick={(event) => {
                    event.stopPropagation()
                    onTagClick(tag)
                  }}
                >
                  {tag}
                </button>
              ))}
            </span>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="compare-view" role="region" aria-label="Compare mode">
      <div className="compare-header">
        <div className="compare-header-left">
          <span className="compare-title">Compare</span>
          <button
            type="button"
            className={`compare-sync-pill${isSynced ? ' compare-sync-pill-synced' : ' compare-sync-pill-independent'}`}
            aria-pressed={isSynced}
            title={
              isSynced
                ? 'Zoom & pan locked together — click or press L to unlock'
                : 'Zoom & pan independent — click or press L to sync'
            }
            onClick={onToggleSync}
          >
            {isSynced ? (
              <Link2 size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Unlink2 size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{isSynced ? 'Synced' : 'Independent'}</span>
          </button>
        </div>
        <div className="compare-header-center">
          <button type="button" className="compare-swap-btn" title="Swap left & right (X)" onClick={onSwap}>
            <ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Swap</span>
          </button>
        </div>
        <div className="compare-header-right">
          <button
            type="button"
            className="compare-zoom-btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => applyZoom('out')}
          >
            <Minus size={13} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="compare-zoom-readout"
            aria-label={`Zoom ${zoomLabel}, toggle fit or actual size`}
            title="Toggle fit / actual size"
            onClick={handleZoomReadoutClick}
          >
            <span className="compare-zoom-readout-text">{zoomLabel}</span>
          </button>
          <button
            type="button"
            className="compare-zoom-btn"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => applyZoom('in')}
          >
            <Plus size={13} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="compare-zoom-btn"
            aria-label="Fit to screen"
            title="Fit to screen"
            onClick={() => applyZoom('fit')}
          >
            <Maximize size={13} strokeWidth={1.75} />
          </button>
          <button type="button" className="compare-done-btn" onClick={onExit}>
            Done
          </button>
        </div>
      </div>
      <div className="compare-split">
        {renderPane('left', leftImage, leftPosition, leftRenderedUrl)}
        {renderPane('right', rightImage, rightPosition, rightRenderedUrl)}
      </div>
    </div>
  )
}

// Memoized: App re-renders for unrelated root state (toasts, dialogs); the
// compare props are stable across those renders, so the split stage only
// re-renders when its real inputs change.
export default memo(forwardRef(CompareView))
