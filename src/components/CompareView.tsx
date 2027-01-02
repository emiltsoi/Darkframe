import type { ImageItem, TagIndex } from '../types'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ArrowLeftRight, ChevronLeft, ChevronRight, Link2, Maximize, Minus, Plus, Star, Unlink2 } from 'lucide-react'
import { formatFileSize, formatResolution } from '../utils/format'
import { getTagEntry } from '../utils/tags'
import { useHotSwapUrl } from '../hooks/useHotSwapUrl'
import {
  INTERACTIVE_TAP_SELECTOR,
  TOUCH_DOUBLE_TAP_DISTANCE_PX,
  TOUCH_DOUBLE_TAP_WINDOW_MS,
  TOUCH_TAP_MAX_DURATION_MS,
  TOUCH_TAP_MOVE_THRESHOLD_PX,
} from '../utils/gesture'
import { useViewport } from '../hooks/useViewport'
import {
  ZOOM_STEP,
  clampZoomPercent,
  getClampedPicturePan,
  getDisplayZoomPercent,
  getRenderedImageSize,
} from '../utils/zoom'
import {
  computeAnchoredComparePan,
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
  /** Touch Compare bar (docs §5.4): Prev/Next step buttons for the ACTIVE pane,
   *  rendered only when provided AND the viewport is coarse-pointer. Phones
   *  have no hardware ←/→ keys, so this is the only way to cycle candidates. */
  onStepActivePane?: (delta: -1 | 1) => void
  /** Read-only server (§6): hides the per-pane Star buttons. */
  readOnly?: boolean
}

const INITIAL_TRANSFORM: ComparePaneTransform = {
  fitMode: 'fit-screen',
  zoomPercent: 100,
  pan: { x: 0, y: 0 },
}

// Quiet period after which a wheel-pan gesture commits its live pan into React
// state — the same 150ms window useViewerTransform uses.
const WHEEL_PAN_QUIET_MS = 150

// Touch tap geometry lives in utils/gesture, shared verbatim with the Loupe
// (docs §4.2).
const TOUCH_SYNTHETIC_DBCLICK_SUPPRESS_MS = 400

// Safari traps on the pane stage: no page zoom on pinch, no long-press callout,
// no text selection while dragging a photo.
const PANE_STAGE_TOUCH_STYLE: CSSProperties = {
  touchAction: 'none',
  WebkitTouchCallout: 'none',
  userSelect: 'none',
}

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

// Shared empty tag list: a fresh [] per render would break memo(ComparePane).
const NO_TAGS: string[] = []

// The pane's natural pixel box: the streamed metadata when present, else the
// decoded <img>'s intrinsic size. Same math the gesture paths read through
// leftImageRef/rightImageRef.
function paneNaturalSize(
  image: ImageItem | null,
  img: HTMLImageElement | null,
): { width: number; height: number } {
  const width = image?.width ?? 0
  const height = image?.height ?? 0
  if (width > 0 && height > 0) {
    return { width, height }
  }
  const naturalWidth = img?.naturalWidth ?? 0
  const naturalHeight = img?.naturalHeight ?? 0
  if (naturalWidth > 0 && naturalHeight > 0) {
    return { width: naturalWidth, height: naturalHeight }
  }
  return { width: 0, height: 0 }
}

interface ComparePaneGestures {
  onPointerDown: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerCancel: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => void
  onDoubleClick: (side: CompareSide, event: ReactMouseEvent<HTMLDivElement>) => void
}

interface ComparePaneProps {
  side: CompareSide
  image: ImageItem | null
  position: string
  renderedUrl: string
  transform: ComparePaneTransform
  isActive: boolean
  isFavorite: boolean
  tags: string[]
  isSharpened: boolean
  selectedTags: Set<string>
  readOnly: boolean
  stageRef: React.RefObject<HTMLDivElement>
  imgRef: React.RefObject<HTMLImageElement>
  gestures: ComparePaneGestures
  onFocusSide: (side: CompareSide) => void
  onPaneContextMenu: (image: ImageItem, event: ReactMouseEvent) => void
  onToggleFavorite?: (side: CompareSide) => void
  onTagClick: (tag: string) => void
}

// Memoized pane: a transform commit on one unsynced pane must not reconcile
// the other, so every prop the untouched pane sees keeps its identity.
const ComparePane = memo(function ComparePane({
  side,
  image,
  position,
  renderedUrl,
  transform,
  isActive,
  isFavorite,
  tags,
  isSharpened,
  selectedTags,
  readOnly,
  stageRef,
  imgRef,
  gestures,
  onFocusSide,
  onPaneContextMenu,
  onToggleFavorite,
  onTagClick,
}: ComparePaneProps) {
  const imgStyle = paneImageStyle(transform, paneNaturalSize(image, imgRef.current))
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
        ref={stageRef}
        style={PANE_STAGE_TOUCH_STYLE}
        onPointerDown={(event) => gestures.onPointerDown(side, event)}
        onPointerMove={(event) => gestures.onPointerMove(side, event)}
        onPointerUp={(event) => gestures.onPointerUp(side, event)}
        onPointerCancel={(event) => gestures.onPointerCancel(side, event)}
        onDoubleClick={(event) => gestures.onDoubleClick(side, event)}
      >
        {image ? (
          <img
            ref={imgRef}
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
        {onToggleFavorite && !readOnly ? (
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
})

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
  onStepActivePane,
  readOnly = false,
}: CompareViewProps, ref: React.Ref<CompareViewHandle>) {
  const { isTouch } = useViewport()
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
  // Touch pinch coalescing: one rAF commit per frame for the whole gesture,
  // mirroring wheelZoomRafRef — 60-120Hz samples overwrite the pending sample
  // instead of committing React state (and reading layout) per move.
  const pinchRafRef = useRef<number | null>(null)
  const pendingPinchRef = useRef<{ side: CompareSide; nextScale: number; midX: number; midY: number } | null>(null)
  // Per-pane live pointer set: a pinch is only recognised when BOTH fingers
  // landed on the same stage, and each pane tracks its own fingers.
  const panePointersRef = useRef<{ left: Map<number, { x: number; y: number }>; right: Map<number, { x: number; y: number }> }>({
    left: new Map(),
    right: new Map(),
  })
  const pinchRef = useRef<{ side: CompareSide; initialDistance: number; initialScale: number } | null>(null)
  const touchTapRef = useRef<{
    side: CompareSide
    pointerId: number
    startX: number
    startY: number
    startTime: number
    moved: boolean
    multiTouch: boolean
    interactiveTarget: boolean
  } | null>(null)
  // The side is part of the tap record: tapping Pane A then Pane B near the
  // center seam must never read as a double-tap zoom.
  const lastTapRef = useRef<{ x: number; y: number; time: number; side: 'left' | 'right' } | null>(null)
  const lastTouchDoubleTapAtRef = useRef(0)

  // Latest-value refs for the gesture handlers and the imperative handle.
  // The image refs are mirrored in the effect below instead of written during
  // render; the once-captured applyZoom closure still reads the current pane
  // images for natural-size math because effects run before any event.
  const isSyncedRef = useRef(isSynced)
  const activeSideRef = useRef(activeSide)
  const onToggleSyncRef = useRef(onToggleSync)
  const onSwapRef = useRef(onSwap)
  const leftImageRef = useRef(leftImage)
  const rightImageRef = useRef(rightImage)
  const leftPathRef = useRef(leftImage?.path ?? null)
  const rightPathRef = useRef(rightImage?.path ?? null)

  useEffect(() => {
    isSyncedRef.current = isSynced
    activeSideRef.current = activeSide
    onToggleSyncRef.current = onToggleSync
    onSwapRef.current = onSwap
    leftImageRef.current = leftImage
    rightImageRef.current = rightImage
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
    return paneNaturalSize(side === 'left' ? leftImageRef.current : rightImageRef.current, getImg(side))
  }

  // The pane's CURRENT display zoom percent — the pinch baseline. Mirrors the
  // wheel-zoom base computation so a pinch started at fit-screen scales from
  // what is actually on screen, not from a stale 100%.
  const getPaneZoomPercent = (side: CompareSide): number => {
    const transform = transformsRef.current[side]
    const natural = getNaturalSize(side)
    const img = getImg(side)
    const baseWidth = img && img.naturalWidth > 0 ? img.naturalWidth : natural.width
    const imgRect = img ? img.getBoundingClientRect() : null
    if (transform.fitMode === 'custom') {
      return transform.zoomPercent
    }
    if (imgRect && imgRect.width > 0 && natural.width > 0) {
      return getDisplayZoomPercent(natural, transform.fitMode, transform.zoomPercent, false, baseWidth, imgRect.width)
    }
    return transform.zoomPercent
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

  // One coalesced rAF for the whole pinch gesture: the latest sample lands once
  // per frame instead of re-rendering both panes on every touch move.
  const schedulePinchCommit = () => {
    if (pinchRafRef.current === null) {
      pinchRafRef.current = requestAnimationFrame(() => {
        pinchRafRef.current = null
        commitPendingPinchRef.current()
      })
    }
  }

  const cancelPendingPinchRaf = () => {
    if (pinchRafRef.current !== null) {
      cancelAnimationFrame(pinchRafRef.current)
      pinchRafRef.current = null
    }
  }

  const commitPendingPinch = () => {
    const pending = pendingPinchRef.current
    pendingPinchRef.current = null
    if (!pending) {
      return
    }
    applyZoomAtScale(pending.side, pending.nextScale, pending.midX, pending.midY)
  }

  // Latest-value mirror so the coalesced rAF always runs the current commit
  // closure, mirroring commitWheelZoomRef.
  const commitPendingPinchRef = useRef(commitPendingPinch)
  useEffect(() => {
    commitPendingPinchRef.current = commitPendingPinch
  })

  const commitLivePans = () => {
    applyTransforms((current) => {
      const leftPan = leftLivePanRef.current
      const rightPan = rightLivePanRef.current
      // Preserve the untouched pane's object reference so memo(ComparePane)
      // skips re-rendering it in Independent mode.
      const left =
        current.left.pan.x === leftPan.x && current.left.pan.y === leftPan.y
          ? current.left
          : { ...current.left, pan: { x: leftPan.x, y: leftPan.y } }
      const right =
        current.right.pan.x === rightPan.x && current.right.pan.y === rightPan.y
          ? current.right
          : { ...current.right, pan: { x: rightPan.x, y: rightPan.y } }
      if (left === current.left && right === current.right) {
        return current
      }
      return { left, right }
    })
  }

  // ---- Pointer drag -------------------------------------------------------
  const handlePanePointerDown = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return
    }
    const pointers = panePointersRef.current[side]
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (event.pointerType === 'touch') {
      const interactive = (event.target as Element | null)?.closest(INTERACTIVE_TAP_SELECTOR)
      touchTapRef.current = {
        side,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTime: performance.now(),
        moved: false,
        multiTouch: pointers.size >= 2,
        interactiveTarget: Boolean(interactive),
      }
        if (pointers.size >= 2) {
          // A second finger cancels the pan drag and starts a pinch.
          if (dragStateRef.current.isDragging) {
            dragStateRef.current.isDragging = false
            dragStateRef.current.pointerId = null
            cancelPendingPanRaf()
          }
          let otherId: number | undefined
          for (const id of pointers.keys()) {
            if (id !== event.pointerId) {
              otherId = id
              break
            }
          }
          const other = otherId === undefined ? undefined : pointers.get(otherId)
          if (other) {
          pinchRef.current = {
            side,
            initialDistance: Math.hypot(other.x - event.clientX, other.y - event.clientY),
            initialScale: getPaneZoomPercent(side),
          }
        }
      }
    }

    const transform = transformsRef.current[side]
    const stage = event.currentTarget
    const canPan = transform.fitMode !== 'fit-screen'
    // Touch always captures: a pinch or a tap can drift off the stage, and the
    // remaining finger must keep reporting to it.
    if (canPan || event.pointerType === 'touch') {
      stage.setPointerCapture?.(event.pointerId)
    }
    if (!canPan) {
      // Nothing overflows at fit: the click belongs to focus, not to a pan.
      return
    }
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
    const pointers = panePointersRef.current[side]
    if (pointers.has(event.pointerId)) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }

    const tap = touchTapRef.current
    if (tap && tap.side === side && tap.pointerId === event.pointerId && !tap.moved) {
      const dx = event.clientX - tap.startX
      const dy = event.clientY - tap.startY
      if (Math.hypot(dx, dy) > TOUCH_TAP_MOVE_THRESHOLD_PX) {
        tap.moved = true
      }
    }

    const pinch = pinchRef.current
    if (pinch && pinch.side === side && pointers.size >= 2) {
      let otherId: number | undefined
      for (const id of pointers.keys()) {
        if (id !== event.pointerId) {
          otherId = id
          break
        }
      }
      const other = otherId === undefined ? undefined : pointers.get(otherId)
      if (other && pinch.initialDistance > 0) {
        const distance = Math.hypot(other.x - event.clientX, other.y - event.clientY)
        const midX = (other.x + event.clientX) / 2
        const midY = (other.y + event.clientY) / 2
        // Coalesce per-move pinch samples into one commit per frame: a pinch
        // otherwise re-renders both panes (and reads layout) on every move.
        pendingPinchRef.current = {
          side,
          nextScale: clampZoomPercent(pinch.initialScale * (distance / pinch.initialDistance)),
          midX,
          midY,
        }
        schedulePinchCommit()
      }
      return
    }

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
    const pointers = panePointersRef.current[side]
    pointers.delete(event.pointerId)
    if (pointers.size < 2) {
      pinchRef.current = null
      // The pinch is over: cancel the pending frame and commit its last
      // sample so the release never loses the final scale.
      cancelPendingPinchRaf()
      commitPendingPinch()
    }
    const drag = dragStateRef.current
    if (drag.isDragging && drag.pointerId === event.pointerId) {
      drag.isDragging = false
      drag.pointerId = null
      cancelPendingPanRaf()
      commitLivePans()
    }
    // Runs even when no pan drag was armed: a tap at fit-screen never starts a
    // drag, and it still has to resolve into a focus or a zoom toggle.
    evaluatePaneTap(side, event)
  }

  // A cancelled pointer is never a tap: drop the tap and pinch state, then run
  // the same release bookkeeping a pointerup would.
  const handlePanePointerCancel = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    touchTapRef.current = null
    const pointers = panePointersRef.current[side]
    pointers.delete(event.pointerId)
    if (pointers.size < 2) {
      pinchRef.current = null
    }
    // A cancelled gesture never commits: drop the queued pinch sample before
    // the release bookkeeping runs, or handlePanePointerUp would commit it.
    cancelPendingPinchRaf()
    pendingPinchRef.current = null
    handlePanePointerUp(side, event)
  }

  // Pointer-driven tap resolution: a clean double-tap toggles Fit ↔ 100% on
  // that pane; a single tap on an inactive pane focuses it.
  const evaluatePaneTap = (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) => {
    const tap = touchTapRef.current
    if (!tap || tap.side !== side || tap.pointerId !== event.pointerId) {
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
      last.side === side &&
      now - last.time < TOUCH_DOUBLE_TAP_WINDOW_MS &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) < TOUCH_DOUBLE_TAP_DISTANCE_PX
    ) {
      lastTapRef.current = null
      lastTouchDoubleTapAtRef.current = now
      applyPaneZoomToggle(side, event.clientX, event.clientY)
      return
    }
    lastTapRef.current = { x: event.clientX, y: event.clientY, time: now, side }
    if (side !== activeSideRef.current) {
      onFocusSide(side)
    }
  }

  // ---- Double-click: fit ↔ 100% anchored at the clicked point --------------
  const applyPaneZoomToggle = (side: CompareSide, clientX: number, clientY: number) => {
    // An imperative zoom must not be overwritten by a queued pinch sample.
    cancelPendingPinchRaf()
    pendingPinchRef.current = null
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
    const fracX = clamp01((clientX - imgRect.left) / imgRect.width)
    const fracY = clamp01((clientY - imgRect.top) / imgRect.height)
    const cursorX = clientX - stageRect.left
    const cursorY = clientY - stageRect.top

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

  const handlePaneDoubleClick = (side: CompareSide, event: ReactMouseEvent<HTMLDivElement>) => {
    // Swallow the synthetic dblclick a browser may still emit for a touch
    // double-tap it already resolved through pointer events. The pointer-driven
    // path calls applyPaneZoomToggle directly, so it is never self-suppressed.
    if (
      lastTouchDoubleTapAtRef.current > 0 &&
      performance.now() - lastTouchDoubleTapAtRef.current < TOUCH_SYNTHETIC_DBCLICK_SUPPRESS_MS
    ) {
      return
    }
    applyPaneZoomToggle(side, event.clientX, event.clientY)
  }

  // Stable identities for the memoized panes: a transform commit on one pane
  // must not reconcile the other, so the gesture props never change identity.
  const paneGestureRef = useRef({
    onPointerDown: handlePanePointerDown,
    onPointerMove: handlePanePointerMove,
    onPointerUp: handlePanePointerUp,
    onPointerCancel: handlePanePointerCancel,
    onDoubleClick: handlePaneDoubleClick,
  })
  useEffect(() => {
    paneGestureRef.current = {
      onPointerDown: handlePanePointerDown,
      onPointerMove: handlePanePointerMove,
      onPointerUp: handlePanePointerUp,
      onPointerCancel: handlePanePointerCancel,
      onDoubleClick: handlePaneDoubleClick,
    }
  })
  const stablePaneGestures = useMemo(
    () => ({
      onPointerDown: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) =>
        paneGestureRef.current.onPointerDown(side, event),
      onPointerMove: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) =>
        paneGestureRef.current.onPointerMove(side, event),
      onPointerUp: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) =>
        paneGestureRef.current.onPointerUp(side, event),
      onPointerCancel: (side: CompareSide, event: ReactPointerEvent<HTMLDivElement>) =>
        paneGestureRef.current.onPointerCancel(side, event),
      onDoubleClick: (side: CompareSide, event: ReactMouseEvent<HTMLDivElement>) =>
        paneGestureRef.current.onDoubleClick(side, event),
    }),
    [],
  )

  // Pinch zoom: an explicit target scale anchored at the finger midpoint. Both
  // panes move in lockstep while Sync Lock is on, only the pinched pane when
  // it is unlocked.
  const applyZoomAtScale = (side: CompareSide, nextScale: number, midX: number, midY: number) => {
    const targets: CompareSide[] = isSyncedRef.current ? ['left', 'right'] : [side]
    // The anchor point is read ONCE from the pinched pane, mirroring the
    // wheel-zoom contract: per-pane rects would slam the opposite pane to its
    // pan boundary.
    const anchorImg = getImg(side)
    const anchorStage = getStage(side)
    const anchorImgRect = anchorImg ? anchorImg.getBoundingClientRect() : null
    const anchorStageRect = anchorStage ? anchorStage.getBoundingClientRect() : null
    const anchorFracX =
      anchorImgRect && anchorImgRect.width > 0 ? clamp01((midX - anchorImgRect.left) / anchorImgRect.width) : 0.5
    const anchorFracY =
      anchorImgRect && anchorImgRect.height > 0 ? clamp01((midY - anchorImgRect.top) / anchorImgRect.height) : 0.5
    const anchorCursorX = anchorStageRect ? midX - anchorStageRect.left : midX
    const anchorCursorY = anchorStageRect ? midY - anchorStageRect.top : midY
    applyTransforms((current) => {
      const next = { ...current }
      for (const target of targets) {
        const natural = getNaturalSize(target)
        const stage = getStage(target)
        if (!stage || natural.width <= 0 || natural.height <= 0) {
          continue
        }
        const targetSize = {
          width: (natural.width * nextScale) / 100,
          height: (natural.height * nextScale) / 100,
        }
        const pan = computeAnchoredComparePan(anchorFracX, anchorFracY, anchorCursorX, anchorCursorY, targetSize, getViewport(target))
        next[target] = { fitMode: 'custom', zoomPercent: nextScale, pan }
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
    // Safari turns a 2-finger pinch on a pane into a PAGE zoom unless the
    // gesture is cancelled; React's synthetic listeners are passive.
    const gestureListener = (event: Event) => event.preventDefault()
    leftStage.addEventListener('wheel', leftListener, { passive: false })
    rightStage.addEventListener('wheel', rightListener, { passive: false })
    leftStage.addEventListener('gesturestart', gestureListener, { passive: false })
    rightStage.addEventListener('gesturestart', gestureListener, { passive: false })
    return () => {
      leftStage.removeEventListener('wheel', leftListener)
      rightStage.removeEventListener('wheel', rightListener)
      leftStage.removeEventListener('gesturestart', gestureListener)
      rightStage.removeEventListener('gesturestart', gestureListener)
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
    // An image change must not be overwritten by a queued pinch sample.
    cancelPendingPinchRaf()
    pendingPinchRef.current = null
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
    // An image change must not be overwritten by a queued pinch sample.
    cancelPendingPinchRaf()
    pendingPinchRef.current = null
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
    // An imperative zoom must not be overwritten by a queued pinch sample.
    cancelPendingPinchRaf()
    pendingPinchRef.current = null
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

  // Header button callbacks: stable identities so the header never re-creates
  // closures per render and the zoom handlers stay single-writer through the
  // latest applyZoom.
  const applyZoomRef = useRef(applyZoom)
  useEffect(() => {
    applyZoomRef.current = applyZoom
  })
  const handleZoomIn = useCallback(() => applyZoomRef.current('in'), [])
  const handleZoomOut = useCallback(() => applyZoomRef.current('out'), [])
  const handleZoomFit = useCallback(() => applyZoomRef.current('fit'), [])
  const handleZoomReadoutClick = useCallback(() => {
    const active = transformsRef.current[activeSideRef.current]
    applyZoomRef.current(active.fitMode === 'fit-screen' ? 'actual' : 'fit')
  }, [])
  const handleStepPrev = useCallback(() => onStepActivePane?.(-1), [onStepActivePane])
  const handleStepNext = useCallback(() => onStepActivePane?.(1), [onStepActivePane])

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

  const leftHotSwap = useHotSwapUrl(leftImage, transforms.left.fitMode, transforms.left.zoomPercent, leftStageSize)
  const rightHotSwap = useHotSwapUrl(rightImage, transforms.right.fitMode, transforms.right.zoomPercent, rightStageSize)
  const leftRenderedUrl = leftHotSwap.renderedUrl || leftHotSwap.displayUrl
  const rightRenderedUrl = rightHotSwap.renderedUrl || rightHotSwap.displayUrl
  // Memoized tag lists: a fresh array per render would break memo(ComparePane).
  const leftTags = useMemo(
    () => (leftImage && tagIndex ? (getTagEntry(tagIndex.images, leftImage.name)?.tags ?? NO_TAGS) : NO_TAGS),
    [leftImage, tagIndex],
  )
  const rightTags = useMemo(
    () => (rightImage && tagIndex ? (getTagEntry(tagIndex.images, rightImage.name)?.tags ?? NO_TAGS) : NO_TAGS),
    [rightImage, tagIndex],
  )

  // Cleanup for every pending frame/timer.
  useEffect(
    () => () => {
      cancelPendingPanRaf()
      cancelPendingPinchRaf()
      pendingPinchRef.current = null
      cancelPendingWheelPanQuiet()
      if (wheelZoomRafRef.current !== null) {
        cancelAnimationFrame(wheelZoomRafRef.current)
        wheelZoomRafRef.current = null
      }
    },
    [],
  )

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
        {onStepActivePane && isTouch ? (
          <div className="compare-bar">
            <button
              type="button"
              className="compare-step-btn"
              aria-label="Previous photo"
              title="Previous photo"
              onClick={handleStepPrev}
            >
              <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="compare-step-btn"
              aria-label="Next photo"
              title="Next photo"
              onClick={handleStepNext}
            >
              <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <div className="compare-header-right">
          <button
            type="button"
            className="compare-zoom-btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={handleZoomOut}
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
            onClick={handleZoomIn}
          >
            <Plus size={13} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="compare-zoom-btn"
            aria-label="Fit to screen"
            title="Fit to screen"
            onClick={handleZoomFit}
          >
            <Maximize size={13} strokeWidth={1.75} />
          </button>
          <button type="button" className="compare-done-btn" onClick={onExit}>
            Done
          </button>
        </div>
      </div>
      <div className="compare-split">
        <ComparePane
          side="left"
          image={leftImage}
          position={leftPosition}
          renderedUrl={leftRenderedUrl}
          transform={transforms.left}
          isActive={activeSide === 'left'}
          isFavorite={leftIsFavorite}
          tags={leftTags}
          isSharpened={isSharpened}
          selectedTags={selectedTags}
          readOnly={readOnly}
          stageRef={leftStageRef}
          imgRef={leftImgRef}
          gestures={stablePaneGestures}
          onFocusSide={onFocusSide}
          onPaneContextMenu={onPaneContextMenu}
          onToggleFavorite={onToggleFavorite}
          onTagClick={onTagClick}
        />
        <ComparePane
          side="right"
          image={rightImage}
          position={rightPosition}
          renderedUrl={rightRenderedUrl}
          transform={transforms.right}
          isActive={activeSide === 'right'}
          isFavorite={rightIsFavorite}
          tags={rightTags}
          isSharpened={isSharpened}
          selectedTags={selectedTags}
          readOnly={readOnly}
          stageRef={rightStageRef}
          imgRef={rightImgRef}
          gestures={stablePaneGestures}
          onFocusSide={onFocusSide}
          onPaneContextMenu={onPaneContextMenu}
          onToggleFavorite={onToggleFavorite}
          onTagClick={onTagClick}
        />
      </div>
    </div>
  )
}

// Memoized: App re-renders for unrelated root state (toasts, dialogs); the
// compare props are stable across those renders, so the split stage only
// re-renders when its real inputs change.
export default memo(forwardRef(CompareView))
