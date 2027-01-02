import type { ImageItem, TagIndex } from '../types'
import type { SubdirectoryEntry } from '../api/web-bridge'
import type { GridDensity } from '../utils/grid'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import { Check, CornerUpLeft, Folder, Search, Star, X } from 'lucide-react'
import { getTagEntry } from '../utils/tags'
import { getThumbnailUrl } from '../utils/urls'
import {
  computeGridMetrics,
  computeVisibleRows,
  GRID_DENSITY_ORDER,
  GRID_GAP,
  TILE_TEXT_HEIGHT,
} from '../utils/grid'

interface GridViewProps {
  images: ImageItem[]
  selectedIndex: number
  selectedPaths: Set<string>
  tagIndex: TagIndex | null
  density: GridDensity
  searchQuery: string
  onSearchQueryChange: (q: string) => void
  gridSearchRef: RefObject<HTMLInputElement>
  isLoading: boolean
  // True only when the in-flight load is for a DIFFERENT folder — the content
  // on screen belongs elsewhere, so skeletons replace it. False for
  // same-folder reloads: the content stays truthful and visible.
  contentStale: boolean
  onSelectImage: (index: number, mods: { ctrlKey: boolean; metaKey?: boolean; shiftKey: boolean }) => void
  onOpenImage: (index: number) => void
  onItemContextMenu: (image: ImageItem, event: ReactMouseEvent) => void
  onItemDragStart: (image: ImageItem) => void
  onDensityChange: (density: GridDensity) => void
  onClearFilters: () => void
  onLayoutChange: (layout: { columns: number; rowStep: number; viewportHeight: number }) => void
  /**
   * Optional beyond the App contract: the header's Cancel button (mirroring
   * Sidebar's) needs a callback to be honest. Rendered only while
   * isLoading && contentStale when this is wired.
   */
  onCancelLoad?: () => void
  /**
   * Optional beyond the App contract: the unfiltered folder total, so the
   * header can read "12 of 500" while a search query narrows the grid.
   * Falls back to the filtered count alone when absent.
   */
  totalImageCount?: number
  /** True when a tag filter, Untagged mode, or filename query narrows the list. */
  hasActiveFilters?: boolean
  /** Favorited image NAMES (fileName), one badge per matching tile
   *  (docs/FAVORITES-DESIGN.md §5). Empty by default. */
  favoriteNames?: Set<string>
  /** Coarse primary pointer (docs/MOBILE-SAFARI-DESIGN.md §5.6): single-tap
   *  opens the Loupe instead of only selecting. */
  isTouch?: boolean
  /** Narrow phone viewport (<= 768px): the mobile density table and the
   *  3-up / 2-up / 1-up columns instead of the desktop geometry. */
  isMobile?: boolean
  /** Read-only server: the Select toggle is hidden (§6). */
  readOnly?: boolean
  /** Touch multi-select mode is active: taps toggle selectedPaths instead of
   *  opening the Loupe. */
  isTouchSelectMode?: boolean
  onToggleTouchSelectMode?: () => void
  /** Inline subfolder navigation (docs/IPHONE-DUO-POLISH-AND-SUBFOLDERS-DESIGN.md
   *  §4.2): the loaded folder's child directories. Rendered as a pill strip
   *  between .grid-header and .grid-scroll when the folder also has photos, or
   *  as folder cards when it has none. Never enters selectedPaths. */
  subfolders?: SubdirectoryEntry[]
  /** The loaded folder's parent path, or null at the root. Drives the quiet
   *  "Up one level" pill on the photo-less folder-card layout. */
  parentFolder?: string | null
  /** Single click/tap on a subfolder pill or card navigates into that folder. */
  onNavigateToFolder?: (path: string) => void
}

const DENSITY_LABELS: Record<GridDensity, string> = {
  small: 'Small tiles',
  medium: 'Medium tiles',
  large: 'Large tiles',
}

const DENSITY_SHORT: Record<GridDensity, string> = {
  small: 'S',
  medium: 'M',
  large: 'L',
}

// Stable empty default: a fresh Set per render would break memo(GridView) and
// every memoized GridTile.
const EMPTY_FAVORITE_NAMES: Set<string> = new Set()

// Stable empty default for the subfolder list: a fresh array per render would
// break memo(GridView) on every unrelated root re-render.
const EMPTY_SUBFOLDERS: SubdirectoryEntry[] = []

/**
 * Mobile density table (docs/MOBILE-SAFARI-DESIGN.md §5.6): the same three
 * densities re-targeted at a ~380px folded cover screen so the contact sheet
 * reads 3-up (small ~112px) / 2-up (medium ~165px) / 1–2-up (large) with zero
 * horizontal overflow. The desktop table in utils/grid.ts stays untouched —
 * this one only applies while `isMobile`.
 */
const MOBILE_DENSITY_METRICS: Record<GridDensity, { minTile: number; thumbHeight: number }> = {
  small: { minTile: 112, thumbHeight: 84 },
  medium: { minTile: 165, thumbHeight: 124 },
  large: { minTile: 240, thumbHeight: 180 },
}

interface GridTileProps {
  image: ImageItem
  index: number
  isSelected: boolean
  isMultiSelected: boolean
  thumbHeight: number
  onSelect: (index: number, mods: { ctrlKey: boolean; metaKey?: boolean; shiftKey: boolean }) => void
  onOpen: (index: number) => void
  tagIndex: TagIndex | null
  onContextMenu: (image: ImageItem, event: ReactMouseEvent) => void
  onDragStart: (image: ImageItem) => void
  isFavorite: boolean
  isTouch: boolean
  isTouchSelectMode: boolean
}

const GridTile = memo(function GridTile({
  image,
  index,
  isSelected,
  isMultiSelected,
  thumbHeight,
  onSelect,
  onOpen,
  tagIndex,
  onContextMenu,
  onDragStart,
  isFavorite,
  isTouch,
  isTouchSelectMode,
}: GridTileProps) {
  const tagEntry = getTagEntry(tagIndex?.images, image.name)
  const tags = tagEntry?.tags ?? []
  // Computed inside the memoized item from its `image` prop — the same perf
  // pattern as Sidebar's ThumbnailItem: unrelated state changes never
  // rebuild the URL for untouched tiles.
  const thumbnailUrl = getThumbnailUrl(image)

  return (
    <div
      id={`grid-tile-${index}`}
      className={`grid-tile${isSelected ? ' grid-tile-selected' : ''}${isMultiSelected ? ' grid-tile-multi-selected' : ''}`}
      role="option"
      aria-selected={isSelected}
      tabIndex={-1}
      title={image.name}
      onClick={(event) => {
        // Touch (§5.6): a single tap opens the Loupe — double-tapping a
        // thumbnail on a phone is awkward and slow. In Select mode the same
        // tap toggles membership instead, routed through the existing
        // ctrl-click toggle path so the anchor/range rules stay shared.
        if (isTouch && !isTouchSelectMode) {
          onOpen(index)
          return
        }
        onSelect(index, {
          ctrlKey: isTouchSelectMode ? true : event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        })
      }}
      onDoubleClick={() => onOpen(index)}
      onContextMenu={(event) => onContextMenu(image, event)}
      draggable
      onDragStart={(event) => {
        event.preventDefault()
        onDragStart(image)
      }}
    >
      <div className="grid-tile-thumb-wrap" style={{ height: thumbHeight }}>
        <img
          className="grid-tile-image"
          src={thumbnailUrl}
          alt={image.name}
          loading="lazy"
          decoding="async"
        />
        {isFavorite ? (
          // Top-left of the well, opposite the multi-select checkmark at
          // top-right: zero overlap, zero row-height impact.
          <span className="grid-tile-favorite" aria-hidden="true">
            <Star size={11} strokeWidth={2.25} fill="currentColor" />
          </span>
        ) : null}
        {tags.length > 0 ? (
          // Overlaying the well keeps the tile height constant whether or not
          // tags exist, so the virtualization row math never shifts.
          <div className="grid-tile-tags">
            {tags.slice(0, 2).map((tag) => (
              <span key={tag} className="thumbnail-tag">
                {tag}
              </span>
            ))}
            {tags.length > 2 ? <span className="thumbnail-tag-more">+{tags.length - 2}</span> : null}
          </div>
        ) : null}
        {isMultiSelected ? (
          <span className="grid-tile-check" aria-hidden="true">
            <Check size={11} strokeWidth={3} />
          </span>
        ) : null}
      </div>
      <span className="grid-tile-name">{image.name}</span>
    </div>
  )
})

function GridView({
  images,
  selectedIndex,
  selectedPaths,
  tagIndex,
  density,
  searchQuery,
  onSearchQueryChange,
  gridSearchRef,
  isLoading,
  contentStale,
  onSelectImage,
  onOpenImage,
  onItemContextMenu,
  onItemDragStart,
  onDensityChange,
  onClearFilters,
  onLayoutChange,
  onCancelLoad,
  totalImageCount,
  hasActiveFilters = false,
  favoriteNames = EMPTY_FAVORITE_NAMES,
  isTouch = false,
  isMobile = false,
  readOnly = false,
  isTouchSelectMode = false,
  onToggleTouchSelectMode,
  subfolders = EMPTY_SUBFOLDERS,
  parentFolder = null,
  onNavigateToFolder,
}: GridViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)

  // Skeletons, content hiding, and centering invalidation only apply when the
  // content is actually displaced — a different folder loading. A same-folder
  // reload leaves everything on screen truthful and untouched.
  const disruptContent = isLoading && contentStale

  const showSkeleton = disruptContent
  const hasQuery = searchQuery.trim() !== ''
  // A tag filter or Untagged mode can empty the grid with no query typed, so
  // the filtered-empty state (and the "0 of N" count) keys off both.
  const filteredEmpty = !showSkeleton && images.length === 0 && (hasQuery || hasActiveFilters)
  const plainEmpty = !showSkeleton && images.length === 0 && !hasQuery && !hasActiveFilters
  const showSubfolderCards = plainEmpty && subfolders.length > 0 && Boolean(onNavigateToFolder)
  // The virtualized .grid-scroll exists ONLY in this state. Every effect that
  // touches scrollRef gates on it — not on disruptContent alone — so
  // recovering from empty / filtered-empty / subfolder-cards always
  // re-attaches the scroll, wheel, and resize listeners and re-measures the
  // container.
  const hasVirtualizedList = !showSkeleton && !filteredEmpty && !plainEmpty && !showSubfolderCards

  const metrics = useMemo(
    () => {
      if (!isMobile) {
        return computeGridMetrics(containerWidth, density, images.length)
      }
      const { minTile, thumbHeight } = MOBILE_DENSITY_METRICS[density]
      const columns = Math.max(1, Math.floor((containerWidth + GRID_GAP) / (minTile + GRID_GAP)))
      const rowHeight = thumbHeight + TILE_TEXT_HEIGHT
      const rowStep = rowHeight + GRID_GAP
      const rowCount = images.length > 0 ? Math.ceil(images.length / columns) : 0
      return { columns, rowHeight, rowStep, rowCount }
    },
    [containerWidth, density, images.length, isMobile],
  )
  const { columns, rowHeight, rowStep, rowCount } = metrics
  const thumbHeight = rowHeight - TILE_TEXT_HEIGHT

  // Visible row window lives in state — but only the ROW WINDOW, never raw
  // scroll pixels. The scroll listener quantizes through computeVisibleRows
  // and commits only when startRow/endRow actually change (mirroring
  // Sidebar's syncVisibleRange), so pixel-level scrolling inside one window
  // never re-renders the grid. Refs mirror the live geometry for the
  // listener, which must never read stale metrics.
  const [visibleRows, setVisibleRows] = useState(() => computeVisibleRows(0, 0, rowStep, rowCount))
  const visibleRowsRef = useRef(visibleRows)
  const scrollMetricsRef = useRef({ viewportHeight, rowStep, rowCount })

  // ResizeObserver on the scrollable container: guarded so unchanged
  // dimensions never trigger a re-render.
  useEffect(() => {
    if (!hasVirtualizedList) return
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      const width = entry.contentRect.width
      const height = entry.contentRect.height
      setContainerWidth((prev) => (prev === width ? prev : width))
      setViewportHeight((prev) => (prev === height ? prev : height))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasVirtualizedList])

  const syncScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { viewportHeight: vh, rowStep: step, rowCount: rows } = scrollMetricsRef.current
    const next = computeVisibleRows(el.scrollTop, vh, step, rows)
    const prev = visibleRowsRef.current
    if (prev.startRow === next.startRow && prev.endRow === next.endRow) return
    visibleRowsRef.current = next
    setVisibleRows(next)
  }, [])

  useEffect(() => {
    if (!hasVirtualizedList) return
    const el = scrollRef.current
    if (!el) return
    el.addEventListener('scroll', syncScroll, { passive: true })
    return () => el.removeEventListener('scroll', syncScroll)
  }, [hasVirtualizedList, syncScroll])

  // Keep the listener's geometry refs and the window in step whenever the
  // viewport, row step, or row count changes (resize, density switch, folder
  // swap): recompute from the element's live scrollTop so the window never
  // strands outside the new content.
  useEffect(() => {
    scrollMetricsRef.current = { viewportHeight, rowStep, rowCount }
    if (hasVirtualizedList) syncScroll()
  }, [viewportHeight, rowStep, rowCount, hasVirtualizedList, syncScroll])

  const startIndex = Math.min(images.length, visibleRows.startRow * columns)
  const endIndex = Math.min(images.length, Math.max(startIndex, visibleRows.endRow * columns))
  // The spacer carries the true total height so the scrollbar reflects it;
  // one row gap is subtracted because the last row has nothing after it.
  const spacerHeight = Math.max(0, rowCount * rowStep - GRID_GAP)

  // Report layout metrics through a stable callback whenever they change, so
  // App's global 2D keyboard handler knows the column count without owning
  // the layout math.
  const onLayoutChangeRef = useRef(onLayoutChange)
  useEffect(() => {
    onLayoutChangeRef.current = onLayoutChange
  })
  useEffect(() => {
    onLayoutChangeRef.current({ columns, rowStep, viewportHeight })
  }, [columns, rowStep, viewportHeight])

  // Scroll-to-selection. The key carries the geometry because a density
  // switch moves the selected row even when the index is unchanged. On the
  // first pass (mount / entering Grid View / content un-displacing) the
  // active row is centered; afterwards keyboard navigation scrolls the
  // minimum needed (`nearest`) and manual scrolling is never hijacked —
  // an unchanged key means no scroll at all.
  const lastScrolledKeyRef = useRef('')
  useEffect(() => {
    if (!hasVirtualizedList) {
      lastScrolledKeyRef.current = ''
      return
    }
    const el = scrollRef.current
    if (!el || selectedIndex < 0) return
    const key = `${selectedIndex}:${columns}:${rowStep}`
    if (key === lastScrolledKeyRef.current) return
    const wasEmpty = lastScrolledKeyRef.current === ''
    lastScrolledKeyRef.current = key
    const rowTop = Math.floor(selectedIndex / columns) * rowStep
    const rowBottom = rowTop + rowHeight
    if (wasEmpty) {
      el.scrollTop = Math.max(0, rowTop - (el.clientHeight - rowHeight) / 2)
      return
    }
    const viewTop = el.scrollTop
    const viewBottom = viewTop + el.clientHeight
    if (rowTop < viewTop) {
      el.scrollTop = rowTop
    } else if (rowBottom > viewBottom) {
      el.scrollTop = rowBottom - el.clientHeight
    }
  }, [hasVirtualizedList, selectedIndex, columns, rowStep, rowHeight])

  // Ctrl+wheel steps density (up = larger tiles, mirroring Loupe zoom).
  // Non-passive so preventDefault actually stops the page/browser zoom.
  const densityRef = useRef(density)
  useEffect(() => {
    densityRef.current = density
  }, [density])
  const onDensityChangeRef = useRef(onDensityChange)
  useEffect(() => {
    onDensityChangeRef.current = onDensityChange
  })

  useEffect(() => {
    if (!hasVirtualizedList) return
    const el = scrollRef.current
    if (!el) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const order = GRID_DENSITY_ORDER
      const current = order.indexOf(densityRef.current)
      const nextIndex = event.deltaY < 0 ? current + 1 : current - 1
      const clamped = Math.min(order.length - 1, Math.max(0, nextIndex))
      const next = order[clamped]
      if (next && next !== densityRef.current) {
        onDensityChangeRef.current(next)
      }
    }
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [hasVirtualizedList])

  // Inline subfolders (§4.2). The strip lives OUTSIDE .grid-scroll, between the
  // header and the scroll container, so the virtualization row math never
  // shifts; it hides during active search/filters and touch Select mode so
  // culling stays uncluttered. The card layout replaces the empty-state card
  // when the folder holds only subfolders.
  const showSubfolderStrip =
    !showSkeleton &&
    images.length > 0 &&
    subfolders.length > 0 &&
    !hasQuery &&
    !hasActiveFilters &&
    !isTouchSelectMode

  const totalCount = totalImageCount ?? images.length
  const statusText = hasQuery || hasActiveFilters
    ? `${images.length} of ${totalCount}`
    : `${images.length} ${images.length === 1 ? 'image' : 'images'}`

  return (
    <div className="grid-view">
      <div className="grid-header">
        <div className="grid-header-left">
          <span className="grid-status" aria-live="polite">
            {statusText}
          </span>
          {showSkeleton && onCancelLoad ? (
            <button
              type="button"
              className="grid-cancel-btn"
              onClick={onCancelLoad}
              aria-label="Cancel loading"
              title="Cancel the in-flight folder load"
            >
              Cancel
            </button>
          ) : null}
        </div>
        <div className="grid-header-right">
          <div className="grid-search-wrap">
            <Search size={13} strokeWidth={1.75} className="grid-search-icon" aria-hidden="true" />
            <input
              ref={gridSearchRef}
              type="text"
              className="grid-search-input"
              placeholder="Filter by filename…"
              value={searchQuery}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              aria-label="Filter by filename"
            />
            {searchQuery ? (
              <button
                type="button"
                className="grid-search-clear"
                onClick={() => onSearchQueryChange('')}
                aria-label="Clear filename filter"
                title="Clear filename filter"
              >
                <X size={13} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className="grid-density" role="radiogroup" aria-label="Grid size">
            {GRID_DENSITY_ORDER.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={density === option}
                aria-label={DENSITY_LABELS[option]}
                title={DENSITY_LABELS[option]}
                className={`grid-density-btn${density === option ? ' grid-density-btn-active' : ''}`}
                onClick={() => onDensityChange(option)}
              >
                {DENSITY_SHORT[option]}
              </button>
            ))}
          </div>
          {isTouch && !readOnly && onToggleTouchSelectMode ? (
            <button
              type="button"
              className={`grid-select-btn${isTouchSelectMode ? ' grid-select-btn-active' : ''}`}
              aria-pressed={isTouchSelectMode}
              aria-label={isTouchSelectMode ? 'Done selecting' : 'Select images'}
              title={isTouchSelectMode ? 'Done (exit multi-select)' : 'Select images'}
              onClick={onToggleTouchSelectMode}
            >
              {isTouchSelectMode ? 'Done' : 'Select'}
            </button>
          ) : null}
        </div>
      </div>
      {showSubfolderStrip ? (
        <nav className="grid-subfolder-strip" role="navigation" aria-label="Subfolders">
          {subfolders.map((dir) => (
            <button
              key={dir.path}
              type="button"
              className="grid-subfolder-pill"
              title={dir.path}
              onClick={() => onNavigateToFolder?.(dir.path)}
            >
              <Folder size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{dir.name}</span>
            </button>
          ))}
        </nav>
      ) : null}
      {showSkeleton ? (
        <div className="grid-scroll" aria-hidden="true">
          <div className="grid-spacer" style={{ height: spacerHeight }}>
            <div
              className="grid-window"
              style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: Math.max(6, columns * 2) }).map((_, i) => (
                <div key={i} className="grid-tile grid-tile-skeleton">
                  <div className="grid-tile-thumb-wrap skeleton" style={{ height: thumbHeight }} />
                  <div className="grid-tile-name">
                    <span className="skeleton skeleton-text-sm" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : filteredEmpty || (plainEmpty && !showSubfolderCards) ? (
        <div className="grid-empty">
          <div className="grid-empty-card">
            <h1>{filteredEmpty ? 'No matches' : 'No images'}</h1>
            <p>
              {filteredEmpty
                ? hasQuery
                  ? `Nothing in this folder matches “${searchQuery}”.`
                  : 'No images in this folder match the active filters.'
                : 'This folder contains no supported images.'}
            </p>
            {filteredEmpty ? (
              <button type="button" className="grid-empty-clear" onClick={onClearFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
        </div>
      ) : showSubfolderCards ? (
        <div className="grid-subfolder-cards">
          {parentFolder !== null && onNavigateToFolder ? (
            <button
              type="button"
              className="grid-subfolder-up"
              title={parentFolder}
              onClick={() => onNavigateToFolder(parentFolder)}
            >
              <CornerUpLeft size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Up one level</span>
            </button>
          ) : null}
          {subfolders.map((dir) => (
            <button
              key={dir.path}
              type="button"
              className="grid-subfolder-card"
              title={dir.path}
              onClick={() => onNavigateToFolder?.(dir.path)}
            >
              <Folder size={18} strokeWidth={1.75} aria-hidden="true" />
              <span className="grid-subfolder-card-name">{dir.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="grid-scroll"
          tabIndex={0}
          role="listbox"
          aria-label="Image grid"
          aria-activedescendant={
            selectedIndex >= 0 && selectedIndex < images.length
              ? `grid-tile-${selectedIndex}`
              : undefined
          }
        >
          <div className="grid-spacer" style={{ height: spacerHeight }}>
            <div
              className="grid-window"
              style={{
                transform: `translateY(${visibleRows.startRow * rowStep}px)`,
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              }}
            >
              {images.slice(startIndex, endIndex).map((image, offset) => {
                const index = startIndex + offset
                return (
                  <GridTile
                    key={image.path}
                    image={image}
                    index={index}
                    isSelected={index === selectedIndex}
                    isMultiSelected={selectedPaths.size > 1 && selectedPaths.has(image.path)}
                    thumbHeight={thumbHeight}
                    onSelect={onSelectImage}
                    onOpen={onOpenImage}
                    tagIndex={tagIndex}
                    isFavorite={favoriteNames.has(image.name)}
                    onContextMenu={onItemContextMenu}
                    onDragStart={onItemDragStart}
                    isTouch={isTouch}
                    isTouchSelectMode={isTouchSelectMode}
                  />
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Memoized: the root re-renders for unrelated state (toasts, dialogs, drag
// flags); the grid props are stable across those renders, so the contact
// sheet only re-renders when its real inputs change.
export default memo(GridView)
