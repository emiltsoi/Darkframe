import type { ImageItem, TagIndex } from '../types'
import { memo, useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Search, Star, X } from 'lucide-react'
import { formatFileSize, formatResolution } from '../utils/format'
import { getTagEntry } from '../utils/tags'
import { getThumbnailUrl } from '../utils/urls'

// Card height is pinned in CSS to the thumbnail height plus 8px padding top
// and bottom and 1px borders; the list adds --spacing-sm between rows.
const CARD_VERTICAL_EXTRA = 18
const ROW_GAP = 8
const OVERSCAN_ROWS = 8
const MIN_SIDEBAR_WIDTH = 220
const MAX_SIDEBAR_WIDTH = 480
const DEFAULT_SIDEBAR_WIDTH = 280
// Stable empty default: a fresh Set per render would break memo(Sidebar) and
// every memoized ThumbnailItem.
const EMPTY_FAVORITE_NAMES: Set<string> = new Set()

function clampSidebarWidth(value: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)))
}

interface VisibleRange {
  startIndex: number
  endIndex: number
}

function computeVisibleRange(
  scrollTop: number,
  viewportHeight: number,
  rowStep: number,
  itemCount: number,
): VisibleRange {
  const startIndex = Math.max(0, Math.floor(scrollTop / rowStep) - OVERSCAN_ROWS)
  const endIndex = Math.min(itemCount, Math.ceil((scrollTop + viewportHeight) / rowStep) + OVERSCAN_ROWS)
  return { startIndex, endIndex }
}

interface SidebarProps {
  images: ImageItem[]
  selectedIndex: number
  onImageSelect: (index: number, event?: ReactMouseEvent<HTMLButtonElement>) => void
  thumbnailSize: { width: number; height: number }
  statusText: string
  isLoading: boolean
  // True only when the in-flight load is for a DIFFERENT folder — the
  // content on screen belongs elsewhere, so skeletons replace it. False
  // for same-folder reloads: the content stays truthful and visible.
  contentStale?: boolean
  isHidden: boolean
  tagIndex?: TagIndex | null
  searchQuery?: string
  onSearchQueryChange?: (query: string) => void
  searchInputRef?: React.RefObject<HTMLInputElement>
  width?: number
  onResizeWidth?: (width: number) => void
  onCancelLoad?: () => void
  selectedPaths?: Set<string>
  onItemContextMenu?: (image: ImageItem, event: ReactMouseEvent<HTMLButtonElement>) => void
  onItemDragStart?: (image: ImageItem) => void
  /** Favorited image NAMES (fileName), matched per filmstrip image
   *  (docs/FAVORITES-DESIGN.md §5). Empty by default. */
  favoriteNames?: Set<string>
}

interface ThumbnailItemProps {
  image: ImageItem
  index: number
  isSelected: boolean
  isMultiSelected: boolean
  onSelect: (index: number, event: ReactMouseEvent<HTMLButtonElement>) => void
  tagIndex?: TagIndex | null
  onContextMenu?: (image: ImageItem, event: ReactMouseEvent<HTMLButtonElement>) => void
  onDragStart?: (image: ImageItem) => void
  isFavorite: boolean
}

const ThumbnailItem = memo(function ThumbnailItem({
  image,
  index,
  isSelected,
  isMultiSelected,
  onSelect,
  tagIndex,
  onContextMenu,
  onDragStart,
  isFavorite,
}: ThumbnailItemProps) {
  const tagEntry = getTagEntry(tagIndex?.images, image.name)
  const tags = tagEntry?.tags ?? []
  // Computed inside the memoized item from its `image` prop: the URL used to
  // be rebuilt per visible item per Sidebar render, even when nothing about
  // the item changed.
  const thumbnailUrl = getThumbnailUrl(image)

  return (
    <button
      className={`thumbnail-card${isSelected ? ' thumbnail-card-selected' : ''}${isMultiSelected ? ' thumbnail-card-multi-selected' : ''}`}
      id={`thumbnail-option-${index}`}
      tabIndex={-1}
      onClick={(event) => onSelect(index, event)}
      onContextMenu={onContextMenu ? (event) => onContextMenu(image, event) : undefined}
      draggable={Boolean(onDragStart)}
      onDragStart={
        onDragStart
          ? (event) => {
              event.preventDefault()
              onDragStart(image)
            }
          : undefined
      }
      title={image.name}
      role="option"
      aria-selected={isSelected}
      aria-label={`${image.name} - ${formatResolution(image)}`}
    >
      <img className="thumbnail-image" src={thumbnailUrl} alt={image.name} loading="lazy" decoding="async" />
      {isFavorite ? (
        // Absolute on the already-positioned card: never shifts card height
        // or the virtualization row math.
        <span className="thumbnail-favorite-badge" aria-hidden="true">
          <Star size={9} strokeWidth={2.25} fill="currentColor" />
        </span>
      ) : null}
      <div className="thumbnail-meta">
        <strong>{image.name}</strong>
        {image.metadataPending ? (
          // Streaming feedback: shimmer lines say "loading" — rendering
          // "0 B" / "Unknown" here would be lying about the file.
          <>
            <span className="skeleton skeleton-text-sm" aria-hidden="true" />
            <span className="skeleton skeleton-text-sm" aria-hidden="true" />
          </>
        ) : (
          <div className="thumbnail-meta-stats">
            <span>{formatResolution(image)}</span>
            <span>{formatFileSize(image.size)}</span>
          </div>
        )}
        {tags.length > 0 && (
          <div className="thumbnail-tags">
            {tags.slice(0, 3).map((tag) => (
              <span key={tag} className="thumbnail-tag">
                {tag}
              </span>
            ))}
            {tags.length > 3 && <span className="thumbnail-tag-more">+{tags.length - 3}</span>}
          </div>
        )}
      </div>
    </button>
  )
})

function Sidebar({
  images,
  selectedIndex,
  onImageSelect,
  thumbnailSize,
  statusText,
  isLoading,
  contentStale = true,
  isHidden,
  tagIndex,
  searchQuery,
  onSearchQueryChange,
  searchInputRef,
  width,
  onResizeWidth,
  onCancelLoad,
  selectedPaths,
  onItemContextMenu,
  onItemDragStart,
  favoriteNames = EMPTY_FAVORITE_NAMES,
}: SidebarProps) {
  const sidebarRef = useRef<HTMLElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const resizeDragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  // Resize-drag width lives locally: the root re-renders once on release, not
  // once per pointer move. rAF-batched so pointer moves faster than frames
  // coalesce into one width commit per frame.
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const dragWidthRafRef = useRef<number | null>(null)
  const pendingDragWidthRef = useRef<number | null>(null)
  const typeaheadRef = useRef('')
  const typeaheadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [typeaheadText, setTypeaheadText] = useState('')
  // Roving focus index for arrow navigation: mirrors the selection but keeps
  // moving even when the parent has not re-rendered with the new index yet.
  // A ref, not state: the mirror exists only for keyboard navigation, so a
  // parent selection change must not re-render the whole filmstrip for it.
  const navIndexRef = useRef(selectedIndex)
  useEffect(() => {
    navIndexRef.current = selectedIndex
  }, [selectedIndex])
  const rowHeight = thumbnailSize.height + CARD_VERTICAL_EXTRA
  const rowStep = rowHeight + ROW_GAP
  const effectiveWidth = dragWidth ?? width
  // The metadata column needs room to stay readable. When the sidebar is too
  // narrow for the chosen thumbnail plus that column, shrink the thumbnail
  // and eventually drop the metadata entirely instead of clipping it to zero.
  const metaColumn = 132
  const effectiveThumbWidth = effectiveWidth
    ? Math.min(thumbnailSize.width, Math.max(64, effectiveWidth - metaColumn))
    : thumbnailSize.width
  const showMeta = !effectiveWidth || effectiveWidth - effectiveThumbWidth >= metaColumn
  // Skeletons, content hiding, and centering invalidation only apply when
  // the content is actually displaced — a different folder loading. A
  // same-folder reload leaves everything on screen truthful and untouched.
  const disruptContent = isLoading && contentStale

  const [visibleRange, setVisibleRange] = useState<VisibleRange>(() =>
    computeVisibleRange(0, 0, rowStep, images.length),
  )
  const visibleRangeRef = useRef(visibleRange)
  const metricsRef = useRef({ rowStep, itemCount: images.length })

  const syncVisibleRange = useCallback(() => {
    const list = listRef.current
    if (!list) return
    const { rowStep: step, itemCount } = metricsRef.current
    const next = computeVisibleRange(list.scrollTop, list.clientHeight, step, itemCount)
    const prev = visibleRangeRef.current
    if (prev.startIndex === next.startIndex && prev.endIndex === next.endIndex) {
      return
    }
    visibleRangeRef.current = next
    setVisibleRange(next)
  }, [])

  // Keep refs and visible slice accurate when row geometry or list length changes.
  useEffect(() => {
    metricsRef.current = { rowStep, itemCount: images.length }
    if (!isHidden && !disruptContent) {
      syncVisibleRange()
    }
  }, [rowStep, images.length, isHidden, disruptContent, syncVisibleRange])

  useEffect(() => {
    if (isHidden || disruptContent) return
    const list = listRef.current
    if (!list) return
    syncVisibleRange()
    list.addEventListener('scroll', syncVisibleRange, { passive: true })
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncVisibleRange) : null
    observer?.observe(list)
    return () => {
      list.removeEventListener('scroll', syncVisibleRange)
      observer?.disconnect()
    }
  }, [isHidden, disruptContent, syncVisibleRange])

  // Keep the selected thumbnail in view — but ONLY when the selection or
  // the layout geometry changes. Depending on scroll state here made the
  // effect fire on every user scroll and immediately reverse it: the list
  // was impossible to scroll away from the selection. The selected card may
  // not be mounted when it's outside the virtualized window, so fall back
  // to scroll math against the list's live geometry (read, not subscribed).
  //
  // Geometry participates in the key because changing thumbnail size alters
  // rowStep/rowHeight under an unchanged selection — without it the
  // selection could sit outside the viewport after a resize. The list also
  // unmounts entirely while hidden (picture mode) or reloading; the fresh
  // element starts at scrollTop 0, so hiding invalidates the key and the
  // next visible render re-centers. One effect, so no declaration-order
  // coupling between reset and centering.
  const lastCenteredKeyRef = useRef('')
  useEffect(() => {
    if (isHidden || disruptContent) {
      lastCenteredKeyRef.current = ''
      return
    }
    const list = listRef.current
    if (!list || selectedIndex < 0) return
    const key = `${selectedIndex}:${rowStep}:${rowHeight}`
    if (key === lastCenteredKeyRef.current) return
    lastCenteredKeyRef.current = key
    const card = list.querySelector<HTMLElement>('.thumbnail-card-selected')
    if (card) {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return
    }
    const liveScrollTop = list.scrollTop
    const liveViewportHeight = list.clientHeight
    const itemTop = selectedIndex * rowStep
    const itemBottom = itemTop + rowHeight
    if (itemTop < liveScrollTop || itemBottom > liveScrollTop + liveViewportHeight) {
      list.scrollTop = Math.max(0, itemTop - (liveViewportHeight - rowHeight) / 2)
    }
  }, [selectedIndex, rowStep, rowHeight, isHidden, disruptContent])

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!onResizeWidth || event.button !== 0) return
      event.preventDefault()
      const measuredWidth = effectiveWidth ?? sidebarRef.current?.getBoundingClientRect().width ?? DEFAULT_SIDEBAR_WIDTH
      const startWidth = measuredWidth > 0 ? measuredWidth : DEFAULT_SIDEBAR_WIDTH
      resizeDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth,
      }
      pendingDragWidthRef.current = null
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    [onResizeWidth, effectiveWidth],
  )

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = resizeDragRef.current
      if (!drag || drag.pointerId !== event.pointerId || !onResizeWidth) return
      const nextWidth = clampSidebarWidth(drag.startWidth + (event.clientX - drag.startX))
      pendingDragWidthRef.current = nextWidth
      if (dragWidthRafRef.current === null) {
        dragWidthRafRef.current = requestAnimationFrame(() => {
          dragWidthRafRef.current = null
          const pending = pendingDragWidthRef.current
          if (pending !== null) {
            setDragWidth(pending)
          }
        })
      }
    },
    [onResizeWidth],
  )

  const handleResizePointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    } catch {
      // Ignore if pointer capture was already released.
    }
    resizeDragRef.current = null
    if (dragWidthRafRef.current !== null) {
      cancelAnimationFrame(dragWidthRafRef.current)
      dragWidthRafRef.current = null
    }
    const finalWidth = pendingDragWidthRef.current
    pendingDragWidthRef.current = null
    setDragWidth(null)
    // The root learns the final width once, on release — the drag itself
    // stays local to the Sidebar.
    if (finalWidth !== null && finalWidth !== width) {
      onResizeWidth?.(finalWidth)
    }
  }, [onResizeWidth, width])

  useEffect(() => {
    return () => {
      if (dragWidthRafRef.current !== null) {
        cancelAnimationFrame(dragWidthRafRef.current)
      }
      if (typeaheadTimerRef.current !== null) {
        clearTimeout(typeaheadTimerRef.current)
      }
    }
  }, [])

  const handleListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // Roving arrows inside the listbox: the global handler owns Left/Right
      // for image navigation, so the list owns Up/Down/Home/End.
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        event.preventDefault()
        event.stopPropagation()
        const count = images.length
        if (count === 0) return
        let next = navIndexRef.current
        if (event.key === 'ArrowDown') {
          next = Math.min(count - 1, navIndexRef.current + 1)
        } else if (event.key === 'ArrowUp') {
          next = Math.max(0, navIndexRef.current - 1)
        } else if (event.key === 'Home') {
          next = 0
        } else {
          next = count - 1
        }
        if (next !== navIndexRef.current) {
          navIndexRef.current = next
          onImageSelect(next)
        }
        return
      }
      // Shift+<letter> belongs to the global shortcuts (Shift+F favorites,
      // Shift+T tag filter, Shift+R rotate) — never the filmstrip typeahead,
      // which would otherwise jump the selection and flash the typeahead pill.
      // Underscore still types through for dsc_001-style names.
      if (event.shiftKey && /^[a-z]$/i.test(event.key)) {
        return
      }
      if (
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.key.length !== 1 ||
        event.key === ' '
      ) {
        return
      }
      event.stopPropagation()

      const nextQuery = `${typeaheadRef.current}${event.key}`
      typeaheadRef.current = nextQuery
      setTypeaheadText(nextQuery)

      if (typeaheadTimerRef.current !== null) {
        clearTimeout(typeaheadTimerRef.current)
      }
      typeaheadTimerRef.current = setTimeout(() => {
        typeaheadRef.current = ''
        setTypeaheadText('')
        typeaheadTimerRef.current = null
      }, 1000)

      const normalized = nextQuery.toLowerCase()
      // Single pass: the first startsWith match wins, falling back to the
      // first includes match. Two findIndex passes used to scan the list
      // twice for every keystroke.
      let firstStarts = -1
      let firstIncludes = -1
      for (let i = 0; i < images.length; i += 1) {
        const name = images[i].name.toLowerCase()
        if (firstStarts === -1 && name.startsWith(normalized)) firstStarts = i
        if (firstIncludes === -1 && name.includes(normalized)) firstIncludes = i
        if (firstStarts !== -1 && firstIncludes !== -1) break
      }
      const matchIndex = firstStarts !== -1 ? firstStarts : firstIncludes
      if (matchIndex !== -1) {
        onImageSelect(matchIndex)
      }
    },
    [images, onImageSelect],
  )

  if (isHidden) {
    return null
  }

  const startIndex = Math.min(visibleRange.startIndex, images.length)
  const endIndex = Math.min(images.length, Math.max(startIndex, visibleRange.endIndex))
  const visibleImages = images.slice(startIndex, endIndex)
  // Spacer heights subtract one row gap because flex `gap` already inserts it
  // between the spacer and its adjacent card.
  const topSpacerHeight = startIndex > 0 ? startIndex * rowStep - ROW_GAP : 0
  const bottomSpacerHeight =
    endIndex < images.length ? (images.length - endIndex) * rowStep - ROW_GAP : 0

  return (
    <aside
      ref={sidebarRef}
      className="sidebar"
      style={effectiveWidth ? { width: `${effectiveWidth}px` } : undefined}
      role="complementary"
      aria-label="Image thumbnail list"
    >
      <div className="sidebar-header">
        <div className="sidebar-header-top">
          <span className="sidebar-status" aria-live="polite">{statusText}</span>
          {typeaheadText ? (
            <span className="sidebar-typeahead-pill" role="status" aria-live="polite">
              {typeaheadText}
            </span>
          ) : null}
          {isLoading ? (
            <>
              <span className="sidebar-loading">Loading...</span>
              {onCancelLoad ? (
                <button
                  type="button"
                  className="sidebar-cancel-btn"
                  onClick={onCancelLoad}
                  aria-label="Cancel loading"
                  title="Cancel the in-flight folder load"
                >
                  Cancel
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        {onSearchQueryChange ? (
          <div className="sidebar-search-wrap">
            <Search size={13} strokeWidth={1.75} className="sidebar-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              className="sidebar-search-input"
              placeholder="Filter by filename…"
              value={searchQuery ?? ''}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              aria-label="Filter by filename"
            />
            {searchQuery ? (
              <button
                type="button"
                className="sidebar-search-clear"
                onClick={() => onSearchQueryChange('')}
                aria-label="Clear filename filter"
                title="Clear filename filter"
              >
                <X size={13} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {disruptContent ? (
        <div
          className="thumbnail-list"
          style={{
            '--thumbnail-width': `${effectiveThumbWidth}px`,
            '--thumbnail-height': `${thumbnailSize.height}px`,
          } as React.CSSProperties}
        >
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="thumbnail-card" style={{ pointerEvents: 'none' }}>
              <div className="skeleton skeleton-thumbnail" />
              <div className="thumbnail-meta">
                <div className="skeleton skeleton-text" />
                <div className="skeleton skeleton-text-sm" />
                <div className="skeleton skeleton-text-sm" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div
          ref={listRef}
          className={`thumbnail-list${showMeta ? '' : ' thumbnail-list-compact'}`}
          tabIndex={0}
          aria-activedescendant={
            selectedIndex >= 0 && selectedIndex < images.length
              ? `thumbnail-option-${selectedIndex}`
              : undefined
          }
          style={{
            '--thumbnail-width': `${effectiveThumbWidth}px`,
            '--thumbnail-height': `${thumbnailSize.height}px`,
          } as React.CSSProperties}
          role="listbox"
          aria-label="Thumbnails"
          onKeyDown={handleListKeyDown}
        >
          {topSpacerHeight > 0 ? <div style={{ height: topSpacerHeight, flexShrink: 0 }} /> : null}
          {visibleImages.map((image, index) => (
            <ThumbnailItem
              key={image.path}
              image={image}
              index={startIndex + index}
              isSelected={startIndex + index === selectedIndex}
              isMultiSelected={Boolean(selectedPaths && selectedPaths.size > 1 && selectedPaths.has(image.path))}
              onSelect={onImageSelect}
              tagIndex={tagIndex}
              isFavorite={favoriteNames.has(image.name)}
              onContextMenu={onItemContextMenu}
              onDragStart={onItemDragStart}
            />
          ))}
          {bottomSpacerHeight > 0 ? <div style={{ height: bottomSpacerHeight, flexShrink: 0 }} /> : null}
        </div>
      )}
      {onResizeWidth ? (
        <div
          className="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuenow={effectiveWidth}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
        />
      ) : null}
    </aside>
  )
}

// Memoized: the root re-renders for unrelated state (toasts, dialogs, drag
// flags); the list props are stable across those renders, so the filmstrip
// only re-renders when its real inputs change.
export default memo(Sidebar)
