import { describe, it, expect, vi, afterEach, type Mock } from 'vitest'
import { createRef, type ComponentProps } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import GridView from '../../src/components/GridView'
import type { ImageItem, TagIndex } from '../../src/types'
import type { GridDensity } from '../../src/utils/grid'

type GridViewProps = ComponentProps<typeof GridView>

function makeImage(i: number): ImageItem {
  return {
    path: `/test/img${i}.jpg`,
    name: `img${i}.jpg`,
    size: 1024000,
    modifiedTime: 1704067200000,
    width: 1920,
    height: 1080,
    resolution: 2073600,
    mimeType: 'image/jpeg',
    isAnimated: false,
  }
}

const images = Array.from({ length: 500 }, (_, i) => makeImage(i))

function defaultProps(overrides: Partial<GridViewProps> = {}): GridViewProps {
  return {
    images,
    selectedIndex: 0,
    selectedPaths: new Set<string>(),
    tagIndex: null,
    density: 'medium' as GridDensity,
    searchQuery: '',
    onSearchQueryChange: vi.fn(),
    gridSearchRef: createRef<HTMLInputElement>(),
    isLoading: false,
    contentStale: false,
    onSelectImage: vi.fn(),
    onOpenImage: vi.fn(),
    onItemContextMenu: vi.fn(),
    onItemDragStart: vi.fn(),
    onDensityChange: vi.fn(),
    onClearFilters: vi.fn(),
    onLayoutChange: vi.fn(),
    ...overrides,
  }
}

// medium density: rowHeight 161, rowStep 169 (see src/utils/grid.ts).
const ROW_STEP = 169

// happy-dom's WheelEvent does not reliably carry init properties, so build a
// plain cancellable wheel event and stamp the fields the handler reads.
function wheelEvent(ctrlKey: boolean, deltaY: number): Event {
  const event = new Event('wheel', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'ctrlKey', { value: ctrlKey })
  Object.defineProperty(event, 'deltaY', { value: deltaY })
  return event
}

describe('GridView', () => {
  it('renders only the virtualized window of tiles for a large list', () => {
    const { container } = render(<GridView {...defaultProps()} />)
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles.length).toBeGreaterThan(0)
    expect(tiles.length).toBeLessThan(20)
    // The spacer carries the true total height: 500 rows of 169px minus the
    // trailing gap.
    const spacer = container.querySelector('.grid-spacer') as HTMLElement
    expect(spacer.style.height).toBe(`${500 * ROW_STEP - 8}px`)
  })

  it('re-windows on scroll and keeps the window small', () => {
    const { container } = render(<GridView {...defaultProps()} />)
    const scroll = container.querySelector('.grid-scroll') as HTMLElement
    act(() => {
      scroll.scrollTop = 1000
      scroll.dispatchEvent(new Event('scroll'))
    })
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles.length).toBeGreaterThan(0)
    expect(tiles.length).toBeLessThan(20)
    // The window shifted: the first rendered tile is no longer img0.
    const firstName = container.querySelector('.grid-tile .grid-tile-name')
    expect(firstName?.textContent).not.toBe('img0.jpg')
  })

  it('single click selects and passes ctrl/shift modifier flags', () => {
    const props = defaultProps()
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[0] as HTMLElement
    fireEvent.click(tile)
    expect(props.onSelectImage).toHaveBeenLastCalledWith(0, { ctrlKey: false, metaKey: false, shiftKey: false })
    fireEvent.click(tile, { ctrlKey: true })
    expect(props.onSelectImage).toHaveBeenLastCalledWith(0, { ctrlKey: true, metaKey: false, shiftKey: false })
    fireEvent.click(tile, { shiftKey: true })
    expect(props.onSelectImage).toHaveBeenLastCalledWith(0, { ctrlKey: false, metaKey: false, shiftKey: true })
  })

  it('double click opens the image', () => {
    const props = defaultProps()
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[1] as HTMLElement
    fireEvent.doubleClick(tile)
    expect(props.onOpenImage).toHaveBeenCalledWith(1)
  })

  it('right click reports the image under the cursor', () => {
    const props = defaultProps()
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[0] as HTMLElement
    fireEvent.contextMenu(tile)
    const onItemContextMenu = props.onItemContextMenu as Mock
    expect(onItemContextMenu).toHaveBeenCalledTimes(1)
    expect(onItemContextMenu.mock.calls[0][0]).toEqual(images[0])
  })

  it('invokes onItemDragStart on drag start', () => {
    const props = defaultProps()
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[0] as HTMLElement
    expect(tile).toHaveAttribute('draggable', 'true')
    fireEvent.dragStart(tile)
    expect(props.onItemDragStart).toHaveBeenCalledWith(images[0])
  })

  it('density segmented control calls onDensityChange and reflects the active option', () => {
    // One shared mock across renders: a rerender with a fresh defaultProps()
    // would install a new mock and the click would land on it.
    const onDensityChange = vi.fn()
    const { rerender } = render(<GridView {...defaultProps({ onDensityChange })} />)
    const group = screen.getByRole('radiogroup', { name: 'Grid size' })
    fireEvent.click(within(group).getByText('L'))
    expect(onDensityChange).toHaveBeenCalledWith('large')
    rerender(<GridView {...defaultProps({ density: 'large', onDensityChange })} />)
    expect(within(group).getByText('L')).toHaveAttribute('aria-checked', 'true')
    expect(within(group).getByText('M')).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(within(group).getByText('S'))
    expect(onDensityChange).toHaveBeenLastCalledWith('small')
  })

  it('filename search input updates the query and clears', () => {
    const onSearchQueryChange = vi.fn()
    const { rerender } = render(<GridView {...defaultProps({ onSearchQueryChange })} />)
    const input = screen.getByRole('textbox', { name: 'Filter by filename' })
    fireEvent.change(input, { target: { value: 'sunset' } })
    expect(onSearchQueryChange).toHaveBeenCalledWith('sunset')
    expect(screen.queryByRole('button', { name: 'Clear filename filter' })).not.toBeInTheDocument()
    rerender(<GridView {...defaultProps({ searchQuery: 'sunset', onSearchQueryChange })} />)
    const clear = screen.getByRole('button', { name: 'Clear filename filter' })
    fireEvent.click(clear)
    expect(onSearchQueryChange).toHaveBeenLastCalledWith('')
  })

  it('forwards gridSearchRef to the filename filter input', () => {
    const ref = createRef<HTMLInputElement>()
    render(<GridView {...defaultProps({ gridSearchRef: ref })} />)
    expect(ref.current).toBe(screen.getByRole('textbox', { name: 'Filter by filename' }))
  })

  it('filtered-empty shows the empty-state card with a working Clear filters button', () => {
    const props = defaultProps({ images: [], searchQuery: 'zzz' })
    render(<GridView {...props} />)
    expect(screen.getByRole('heading', { name: 'No matches' })).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Clear filters' })
    fireEvent.click(button)
    expect(props.onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('recovers from an empty list to a populated grid, reattaching scroll and wheel listeners', () => {
    const onDensityChange = vi.fn()
    const { container, rerender } = render(
      <GridView {...defaultProps({ images: [], onDensityChange })} />,
    )
    // Empty state: the virtualized container is not mounted at all.
    expect(screen.getByRole('heading', { name: 'No images' })).toBeInTheDocument()
    expect(container.querySelector('.grid-scroll')).toBeNull()

    rerender(<GridView {...defaultProps({ onDensityChange })} />)
    const scroll = container.querySelector('.grid-scroll') as HTMLElement
    expect(scroll).not.toBeNull()
    expect(container.querySelectorAll('.grid-tile').length).toBeGreaterThan(0)

    // The passive scroll listener reattached: scrolling re-windows the rows.
    act(() => {
      scroll.scrollTop = 1000
      scroll.dispatchEvent(new Event('scroll'))
    })
    expect(container.querySelector('.grid-tile .grid-tile-name')?.textContent).not.toBe('img0.jpg')

    // The non-passive wheel listener reattached: Ctrl+wheel steps density.
    scroll.dispatchEvent(wheelEvent(true, -100))
    expect(onDensityChange).toHaveBeenCalledWith('large')
  })

  it('shows the image count and the filtered of-total form', () => {
    const { rerender } = render(<GridView {...defaultProps()} />)
    expect(screen.getByText('500 images')).toBeInTheDocument()
    rerender(
      <GridView
        {...defaultProps({
          images: images.slice(0, 12),
          searchQuery: 'sun',
          totalImageCount: 500,
        })}
      />,
    )
    expect(screen.getByText('12 of 500')).toBeInTheDocument()
  })

  it('multi-selected tiles show the inset ring and the check badge', () => {
    // The zero-height happy-dom viewport renders two rows; img2 is selected
    // but off-window, so tile 1 is the rendered non-multi control.
    const selectedPaths = new Set([images[0].path, images[2].path])
    const { container } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), selectedPaths })} />,
    )
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles).toHaveLength(2)
    expect(tiles[0]).toHaveClass('grid-tile-multi-selected')
    expect(tiles[0].querySelector('.grid-tile-check')).not.toBeNull()
    expect(tiles[1]).not.toHaveClass('grid-tile-multi-selected')
    expect(tiles[1].querySelector('.grid-tile-check')).toBeNull()
  })

  it('shows up to two tag chips plus an overflow badge when tagIndex is present', () => {
    const tagIndex: TagIndex = {
      version: 1,
      totalImages: 2,
      curatedTags: ['nature', 'landscape', 'travel'],
      images: {
        img0: { tags: ['nature', 'landscape', 'travel'], ext: '.jpg', sizeKb: 10 },
      },
    }
    const { container } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), tagIndex })} />,
    )
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles[0].querySelectorAll('.thumbnail-tag')).toHaveLength(2)
    expect(tiles[0].querySelector('.thumbnail-tag-more')?.textContent).toBe('+1')
    // Untagged tiles carry no tag row at all.
    expect(tiles[1].querySelector('.grid-tile-tags')).toBeNull()
  })

  it('renders lazy, async-decoded, contain-fit thumbnails with the tile-computed URL', () => {
    const { container } = render(<GridView {...defaultProps({ images: images.slice(0, 2) })} />)
    const img = container.querySelector('.grid-tile-image') as HTMLImageElement
    expect(img.getAttribute('src')).toContain('pbthumb://local/?path=%2Ftest%2Fimg0.jpg')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('decoding', 'async')
    expect(img).toHaveAttribute('alt', 'img0.jpg')
  })

  it('renders skeleton tiles while loading with stale content', () => {
    const { container } = render(
      <GridView {...defaultProps({ isLoading: true, contentStale: true })} />,
    )
    expect(container.querySelectorAll('.grid-tile-skeleton').length).toBeGreaterThan(0)
    expect(container.querySelector('.grid-tile-image')).toBeNull()
    expect(screen.queryByRole('listbox', { name: 'Image grid' })).not.toBeInTheDocument()
  })

  it('shows Cancel while loading and stale when a cancel handler is wired', () => {
    const onCancelLoad = vi.fn()
    render(
      <GridView {...defaultProps({ isLoading: true, contentStale: true, onCancelLoad })} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel loading' }))
    expect(onCancelLoad).toHaveBeenCalledTimes(1)
  })

  it('scrolls minimally when the selection changes and never hijacks manual scrolls', () => {
    const { container, rerender } = render(<GridView {...defaultProps()} />)
    const scroll = container.querySelector('.grid-scroll') as HTMLElement
    Object.defineProperty(scroll, 'clientHeight', { value: 500, configurable: true })
    // Manual scroll survives when the selection does not change.
    act(() => {
      scroll.scrollTop = 5000
      scroll.dispatchEvent(new Event('scroll'))
    })
    rerender(<GridView {...defaultProps()} />)
    expect(scroll.scrollTop).toBe(5000)
    // Selection change scrolls the minimum needed (nearest), not a re-center:
    // row 100 bottom = 16900 + 161 = 17061 -> scrollTop 17061 - 500 = 16561.
    rerender(<GridView {...defaultProps({ selectedIndex: 100 })} />)
    expect(scroll.scrollTop).toBe(16561)
  })

  it('centers the active row when the grid mounts', () => {
    // happy-dom has no layout: give every element a viewport height so the
    // mount effect can center. Row 100 top = 16900; centered ->
    // 16900 - (500 - 161) / 2 = 16730.5.
    let owner: object | null = HTMLElement.prototype
    let descriptor: PropertyDescriptor | undefined
    while (owner) {
      descriptor = Object.getOwnPropertyDescriptor(owner, 'clientHeight')
      if (descriptor) break
      owner = Object.getPrototypeOf(owner)
    }
    expect(owner).not.toBeNull()
    Object.defineProperty(owner as object, 'clientHeight', { value: 500, configurable: true })
    try {
      const { container } = render(<GridView {...defaultProps({ selectedIndex: 100 })} />)
      const scroll = container.querySelector('.grid-scroll') as HTMLElement
      expect(scroll.scrollTop).toBeGreaterThan(16000)
    } finally {
      if (descriptor) {
        Object.defineProperty(owner as object, 'clientHeight', descriptor)
      }
    }
  })

  it('re-centers the selected row when recovering from filtered-empty with the same selection', () => {
    // happy-dom has no layout: give every element a viewport height so the
    // centering math has something to read (same stub as the mount test).
    let owner: object | null = HTMLElement.prototype
    let descriptor: PropertyDescriptor | undefined
    while (owner) {
      descriptor = Object.getOwnPropertyDescriptor(owner, 'clientHeight')
      if (descriptor) break
      owner = Object.getPrototypeOf(owner)
    }
    expect(owner).not.toBeNull()
    Object.defineProperty(owner as object, 'clientHeight', { value: 500, configurable: true })
    try {
      const { container, rerender } = render(<GridView {...defaultProps({ selectedIndex: 100 })} />)
      const scroll = container.querySelector('.grid-scroll') as HTMLElement
      expect(scroll.scrollTop).toBeGreaterThan(16000)

      // Filters narrow the folder to nothing: the virtualized container is
      // replaced by the empty card and the scroll-to-selection key resets.
      rerender(<GridView {...defaultProps({ images: [], hasActiveFilters: true, selectedIndex: 100 })} />)
      expect(screen.getByRole('heading', { name: 'No matches' })).toBeInTheDocument()

      // The browser clamps the displaced scroll container to 0; happy-dom has
      // no layout to do that, so simulate the clamp by hand.
      scroll.scrollTop = 0

      // The filters clear and the SAME selection returns: the effect must
      // re-center the selected row instead of stranding the view at the top.
      // Row 100 top = 16900; centered -> 16900 - (500 - 161) / 2 = 16730.5.
      rerender(<GridView {...defaultProps({ selectedIndex: 100 })} />)
      const recovered = container.querySelector('.grid-scroll') as HTMLElement
      expect(recovered).toBe(scroll)
      expect(recovered.scrollTop).toBeGreaterThan(16000)
    } finally {
      if (descriptor) {
        Object.defineProperty(owner as object, 'clientHeight', descriptor)
      }
    }
  })

  it('steps density on Ctrl+wheel over the grid and ignores plain wheel', () => {
    const onDensityChange = vi.fn()
    const { container, rerender } = render(
      <GridView {...defaultProps({ onDensityChange })} />,
    )
    const scroll = container.querySelector('.grid-scroll') as HTMLElement
    scroll.dispatchEvent(wheelEvent(true, -100))
    expect(onDensityChange).toHaveBeenCalledWith('large')
    // At the top of the scale, Ctrl+wheel up is a no-op.
    rerender(<GridView {...defaultProps({ density: 'large', onDensityChange })} />)
    scroll.dispatchEvent(wheelEvent(true, -100))
    expect(onDensityChange).toHaveBeenCalledTimes(1)
    // Ctrl+wheel down steps back down the scale.
    scroll.dispatchEvent(wheelEvent(true, 100))
    expect(onDensityChange).toHaveBeenLastCalledWith('medium')
    // Plain wheel never touches density.
    scroll.dispatchEvent(wheelEvent(false, -100))
    expect(onDensityChange).toHaveBeenCalledTimes(2)
  })

  it('treats an empty list under active tag filters as filtered-empty, not plain-empty', () => {
    const onClearFilters = vi.fn()
    const { container } = render(
      <GridView {...defaultProps({ images: [], hasActiveFilters: true, totalImageCount: 142, onClearFilters })} />,
    )
    expect(screen.getByRole('heading', { name: 'No matches' })).toBeTruthy()
    expect(screen.getByText('No images in this folder match the active filters.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onClearFilters).toHaveBeenCalled()
    expect(within(container).getByText('0 of 142')).toBeTruthy()
  })

  it('passes metaKey through on click so macOS Cmd+click selects', () => {
    const onSelectImage = vi.fn()
    const { container } = render(<GridView {...defaultProps({ onSelectImage })} />)
    const tile = container.querySelectorAll('.grid-tile')[1] as HTMLElement
    fireEvent.click(tile, { metaKey: true })
    expect(onSelectImage).toHaveBeenCalledWith(1, { ctrlKey: false, metaKey: true, shiftKey: false })
  })

  it('reports layout metrics to the root', () => {
    const props = defaultProps()
    render(<GridView {...props} />)
    const onLayoutChange = props.onLayoutChange as Mock
    expect(onLayoutChange).toHaveBeenCalled()
    const [layout] = onLayoutChange.mock.calls[0]
    expect(layout).toHaveProperty('columns')
    expect(layout).toHaveProperty('rowStep')
    expect(layout).toHaveProperty('viewportHeight')
  })
})

describe('GridView favorite badges', () => {
  it('renders the favorite badge only on favorited tiles, inside the thumb well', () => {
    const { container } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), favoriteNames: new Set(['img0.jpg']) })} />,
    )
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles).toHaveLength(2)
    const badge = tiles[0].querySelector('.grid-tile-favorite')
    expect(badge).not.toBeNull()
    expect(badge?.parentElement).toBe(tiles[0].querySelector('.grid-tile-thumb-wrap'))
    expect(tiles[1].querySelector('.grid-tile-favorite')).toBeNull()
  })

  it('keeps the favorite badge and the multi-select checkmark on the same tile', () => {
    const selectedPaths = new Set([images[0].path, images[1].path])
    const { container } = render(
      <GridView
        {...defaultProps({
          images: images.slice(0, 2),
          selectedPaths,
          favoriteNames: new Set(['img0.jpg']),
        })}
      />,
    )
    const tiles = container.querySelectorAll('.grid-tile')
    expect(tiles[0].querySelector('.grid-tile-favorite')).not.toBeNull()
    expect(tiles[0].querySelector('.grid-tile-check')).not.toBeNull()
    expect(tiles[1].querySelector('.grid-tile-favorite')).toBeNull()
    expect(tiles[1].querySelector('.grid-tile-check')).not.toBeNull()
  })
})

// --- Touch & mobile density (docs/MOBILE-SAFARI-DESIGN.md §5.6) -------------

// happy-dom ships no ResizeObserver, so the grid never measures its container
// and every layout test would read columns = 1. This stub reports a fixed box
// the moment observe() lands, which is all the metrics memo needs.
function stubResizeObserver(width: number, height: number): void {
  class StubResizeObserver {
    private callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(): void {
      this.callback(
        [{ contentRect: { width, height, top: 0, left: 0, bottom: height, right: width } }] as ResizeObserverEntry[],
        this as unknown as ResizeObserver,
      )
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(window, 'ResizeObserver', {
    value: StubResizeObserver,
    configurable: true,
    writable: true,
  })
}

function restoreResizeObserver(): void {
  delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver
}

function readColumnCount(container: HTMLElement): number {
  const gridWindow = container.querySelector('.grid-window') as HTMLElement | null
  const match = /repeat\((\d+)/.exec(gridWindow?.style.gridTemplateColumns ?? '')
  return match ? Number(match[1]) : 0
}

describe('GridView touch behaviour', () => {
  afterEach(() => {
    restoreResizeObserver()
  })

  it('opens the Loupe on a single tap when isTouch and Select mode is off', () => {
    const props = defaultProps({ isTouch: true })
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[1] as HTMLElement
    fireEvent.click(tile)
    expect(props.onOpenImage).toHaveBeenCalledWith(1)
    // The tap opened the photo; it never also ran the select handler.
    expect(props.onSelectImage).not.toHaveBeenCalled()
  })

  it('keeps single-click-select and double-click-open on a fine pointer', () => {
    const props = defaultProps()
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[0] as HTMLElement
    fireEvent.click(tile)
    expect(props.onSelectImage).toHaveBeenCalledWith(0, { ctrlKey: false, metaKey: false, shiftKey: false })
    expect(props.onOpenImage).not.toHaveBeenCalled()
    fireEvent.doubleClick(tile)
    expect(props.onOpenImage).toHaveBeenCalledWith(0)
  })

  it('renders the Select toggle only on touch and only when writable', () => {
    const onToggleTouchSelectMode = vi.fn()
    const { unmount } = render(<GridView {...defaultProps()} />)
    expect(screen.queryByRole('button', { name: 'Select images' })).toBeNull()
    unmount()

    const { rerender } = render(
      <GridView {...defaultProps({ isTouch: true, onToggleTouchSelectMode })} />,
    )
    expect(screen.getByRole('button', { name: 'Select images' })).toBeInTheDocument()
    rerender(
      <GridView {...defaultProps({ isTouch: true, readOnly: true, onToggleTouchSelectMode })} />,
    )
    expect(screen.queryByRole('button', { name: 'Select images' })).toBeNull()
  })

  it('flips the Select button to Done and reports the toggle', () => {
    const onToggleTouchSelectMode = vi.fn()
    const { rerender } = render(
      <GridView {...defaultProps({ isTouch: true, onToggleTouchSelectMode })} />,
    )
    const button = screen.getByRole('button', { name: 'Select images' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)
    expect(onToggleTouchSelectMode).toHaveBeenCalledTimes(1)

    rerender(
      <GridView
        {...defaultProps({ isTouch: true, isTouchSelectMode: true, onToggleTouchSelectMode })}
      />,
    )
    const done = screen.getByRole('button', { name: 'Done selecting' })
    expect(done).toHaveAttribute('aria-pressed', 'true')
    expect(done).toHaveClass('grid-select-btn-active')
  })

  it('toggles selection instead of opening the Loupe while Select mode is active', () => {
    const props = defaultProps({ isTouch: true, isTouchSelectMode: true })
    const { container } = render(<GridView {...props} />)
    const tile = container.querySelectorAll('.grid-tile')[1] as HTMLElement
    fireEvent.click(tile)
    // Routed through the ctrl-click toggle path so the anchor rules stay shared.
    expect(props.onSelectImage).toHaveBeenCalledWith(1, { ctrlKey: true, metaKey: false, shiftKey: false })
    expect(props.onOpenImage).not.toHaveBeenCalled()
  })
})

describe('GridView mobile density', () => {
  afterEach(() => {
    restoreResizeObserver()
  })

  it('fits 3-up at a 380px folded cover screen on small tiles', () => {
    stubResizeObserver(380, 700)
    const { container } = render(
      <GridView {...defaultProps({ isMobile: true, density: 'small', images: images.slice(0, 30) })} />,
    )
    expect(readColumnCount(container)).toBe(3)
  })

  it('fits 2-up on medium tiles and 1-up on large tiles at the same width', () => {
    stubResizeObserver(380, 700)
    const { container, rerender } = render(
      <GridView {...defaultProps({ isMobile: true, density: 'medium', images: images.slice(0, 30) })} />,
    )
    expect(readColumnCount(container)).toBe(2)
    rerender(
      <GridView {...defaultProps({ isMobile: true, density: 'large', images: images.slice(0, 30) })} />,
    )
    expect(readColumnCount(container)).toBe(1)
  })

  it('leaves the desktop geometry untouched when isMobile is false', () => {
    stubResizeObserver(1400, 900)
    const { container } = render(<GridView {...defaultProps({ density: 'medium' })} />)
    // Desktop medium: minTile 190 + gap 8 → floor(1408 / 198) = 7 columns.
    expect(readColumnCount(container)).toBe(7)
  })
})

// --- Inline subfolders (docs/IPHONE-DUO-POLISH-AND-SUBFOLDERS-DESIGN.md §4.2) --

describe('GridView subfolders', () => {
  const subfolders = [
    { name: '2026', path: '/2026' },
    { name: '2025', path: '/2025' },
  ]

  it('renders folder cards instead of the empty card when the folder has only subfolders', () => {
    const onNavigateToFolder = vi.fn()
    const { container } = render(
      <GridView {...defaultProps({ images: [], subfolders, onNavigateToFolder })} />,
    )
    // The "No images in this folder" card is replaced by the tile grid.
    expect(screen.queryByRole('heading', { name: 'No images' })).toBeNull()
    const cards = container.querySelectorAll('.grid-subfolder-card')
    expect(cards).toHaveLength(2)
    fireEvent.click(cards[0])
    expect(onNavigateToFolder).toHaveBeenCalledWith('/2026')
    fireEvent.click(cards[1])
    expect(onNavigateToFolder).toHaveBeenCalledWith('/2025')
  })

  it('shows the up-one-level pill and navigates to the parent when parentFolder is set', () => {
    const onNavigateToFolder = vi.fn()
    const { container } = render(
      <GridView {...defaultProps({ images: [], subfolders, parentFolder: '/', onNavigateToFolder })} />,
    )
    const up = container.querySelector('.grid-subfolder-up') as HTMLElement
    expect(up).not.toBeNull()
    expect(up.textContent).toContain('Up one level')
    fireEvent.click(up)
    expect(onNavigateToFolder).toHaveBeenCalledWith('/')
  })

  it('omits the up-one-level pill when parentFolder is null', () => {
    const { container } = render(
      <GridView {...defaultProps({ images: [], subfolders, parentFolder: null })} />,
    )
    expect(container.querySelector('.grid-subfolder-up')).toBeNull()
  })

  it('keeps the existing empty-state card when plainEmpty and subfolders are absent', () => {
    render(<GridView {...defaultProps({ images: [] })} />)
    expect(screen.getByRole('heading', { name: 'No images' })).toBeInTheDocument()
    expect(screen.getByText('This folder contains no supported images.')).toBeInTheDocument()
  })

  it('renders the strip above .grid-scroll with a purely photo-based count', () => {
    const onNavigateToFolder = vi.fn()
    const { container } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders, onNavigateToFolder })} />,
    )
    const gridView = container.querySelector('.grid-view') as HTMLElement
    const strip = container.querySelector('.grid-subfolder-strip') as HTMLElement
    const scroll = container.querySelector('.grid-scroll') as HTMLElement
    expect(strip).not.toBeNull()
    expect(scroll).not.toBeNull()
    // The strip is a direct child of .grid-view between the header and the
    // scroll container — outside the scroll container, so the virtualization
    // math never shifts.
    expect(strip.parentElement).toBe(gridView)
    expect(scroll.parentElement).toBe(gridView)
    expect(strip.parentElement?.querySelector('.grid-header')).toBeTruthy()
    expect(strip.compareDocumentPosition(scroll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The strip carries role=navigation and the Subfolders label.
    expect(strip).toHaveAttribute('role', 'navigation')
    expect(strip).toHaveAttribute('aria-label', 'Subfolders')
    // The count stays purely photo-based: two photos, two pills, no mixing.
    expect(screen.getByText('2 images')).toBeInTheDocument()
    // Each pill is a compact Folder-icon button whose click navigates.
    const pills = strip.querySelectorAll('.grid-subfolder-pill')
    expect(pills).toHaveLength(2)
    expect(pills[0].querySelector('svg')).not.toBeNull()
    fireEvent.click(pills[1])
    expect(onNavigateToFolder).toHaveBeenCalledWith('/2025')
  })

  it('hides the strip during active filters, search, and touch Select mode', () => {
    const { rerender } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders })} />,
    )
    expect(document.querySelector('.grid-subfolder-strip')).not.toBeNull()
    rerender(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders, hasActiveFilters: true })} />,
    )
    expect(document.querySelector('.grid-subfolder-strip')).toBeNull()
    rerender(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders, isTouchSelectMode: true })} />,
    )
    expect(document.querySelector('.grid-subfolder-strip')).toBeNull()
    rerender(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders, searchQuery: 'zzz' })} />,
    )
    expect(document.querySelector('.grid-subfolder-strip')).toBeNull()
  })

  it('keeps the filtered-empty card and hides the strip while filters narrow the folder', () => {
    const { container } = render(
      <GridView {...defaultProps({ images: [], subfolders, hasActiveFilters: true, totalImageCount: 2 })} />,
    )
    expect(screen.getByRole('heading', { name: 'No matches' })).toBeInTheDocument()
    expect(container.querySelector('.grid-subfolder-strip')).toBeNull()
    expect(container.querySelector('.grid-subfolder-cards')).toBeNull()
  })

  it('hides the strip while a different folder loads (skeleton state)', () => {
    const { container } = render(
      <GridView {...defaultProps({ isLoading: true, contentStale: true, subfolders })} />,
    )
    expect(container.querySelector('.grid-subfolder-strip')).toBeNull()
    expect(container.querySelector('.grid-subfolder-cards')).toBeNull()
  })

  it('renders nothing when subfolders are empty', () => {
    const { container } = render(
      <GridView {...defaultProps({ images: images.slice(0, 2), subfolders: [] })} />,
    )
    expect(container.querySelector('.grid-subfolder-strip')).toBeNull()
    expect(container.querySelector('.grid-subfolder-cards')).toBeNull()
  })
})
