import { describe, it, expect, vi, afterEach } from 'vitest'
import { type ComponentProps } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import CompareView from '../../src/components/CompareView'
import type { CompareViewHandle } from '../../src/components/CompareView'
import { ZOOM_STEP, getDisplayZoomPercent } from '../../src/utils/zoom'
import { computeAnchoredComparePan } from '../../src/utils/compare'
import type { ImageItem, TagIndex } from '../../src/types'

type CompareViewProps = ComponentProps<typeof CompareView>

// Both images exceed PREVIEW_LONG_EDGE (2560) so fit-screen serves the pbprev
// preview and zooming to actual hot-swaps to the pbimg original.
function makeImage(name: string, path: string): ImageItem {
  return {
    path,
    name,
    size: 8_400_000,
    modifiedTime: 1704067200000,
    width: 6000,
    height: 4000,
    resolution: 24_000_000,
    mimeType: 'image/jpeg',
    isAnimated: false,
  }
}

const leftImage = makeImage('left.jpg', '/test/left.jpg')
const rightImage = makeImage('right.jpg', '/test/right.jpg')

const tagIndex: TagIndex = {
  version: 1,
  totalImages: 2,
  curatedTags: ['nature', 'travel'],
  images: {
    'left.jpg': { tags: ['nature'], ext: '.jpg', sizeKb: 8200 },
    'right.jpg': { tags: ['travel', 'nature'], ext: '.jpg', sizeKb: 8200 },
  },
}

function defaultProps(overrides: Partial<CompareViewProps> = {}): CompareViewProps {
  return {
    leftImage,
    rightImage,
    leftPosition: '14 / 120',
    rightPosition: '15 / 120',
    activeSide: 'right',
    isSynced: true,
    isSharpened: false,
    tagIndex,
    selectedTags: new Set<string>(),
    onToggleSync: vi.fn(),
    onSwap: vi.fn(),
    onFocusSide: vi.fn(),
    onExit: vi.fn(),
    onPaneContextMenu: vi.fn(),
    onTagClick: vi.fn(),
    ...overrides,
  }
}

// happy-dom has no layout: give each pane stage a real viewport and give the
// image a real rect so the anchor math and clamping have something to read.
function stubPaneGeometry(container: HTMLElement) {
  const panes = container.querySelectorAll('.compare-pane')
  const stages = container.querySelectorAll('.compare-pane-stage')
  const imgs = container.querySelectorAll('.compare-pane-image')
  const rects = [
    { left: 0, top: 0, width: 400, height: 300 },
    { left: 400, top: 0, width: 400, height: 300 },
  ]
  panes.forEach((_, index) => {
    const rect = rects[index] ?? rects[0]
    Object.defineProperty(stages[index], 'clientWidth', { value: rect.width, configurable: true })
    Object.defineProperty(stages[index], 'clientHeight', { value: rect.height, configurable: true })
    Object.defineProperty(stages[index], 'getBoundingClientRect', {
      value: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) }),
      configurable: true,
    })
    Object.defineProperty(imgs[index], 'getBoundingClientRect', {
      value: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) }),
      configurable: true,
    })
  })
  return { panes, stages, imgs }
}

function mockImageConstructor() {
  const created: Array<{ src: string; onload: (() => void) | null; onerror: (() => void) | null }> = []
  class FakeImage {
    src = ''
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      created.push(this)
    }
  }
  vi.stubGlobal('Image', FakeImage)
  return created
}

function stubRaf() {
  const callbacks: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callbacks.push(cb)
    return callbacks.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  return callbacks
}

function pointer(event: Record<string, unknown>) {
  return {
    pointerId: 1,
    button: 0,
    clientX: 0,
    clientY: 0,
    pointerType: 'mouse',
    preventDefault: vi.fn(),
    ...event,
  } as unknown as React.PointerEvent<HTMLDivElement>
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CompareView', () => {
  it('renders both panes with filename, resolution, size, position, and tag chips', () => {
    const { container } = render(<CompareView {...defaultProps()} />)
    const panes = container.querySelectorAll('.compare-pane')
    expect(panes).toHaveLength(2)

    const leftBar = within(panes[0] as HTMLElement).getByRole('strong')
    expect(leftBar.textContent).toBe('left.jpg')
    expect(leftBar).toHaveAttribute('title', 'left.jpg')
    expect((panes[0] as HTMLElement).querySelector('.compare-pane-pos')?.textContent).toBe('14 / 120')
    expect((panes[0] as HTMLElement).querySelector('.compare-pane-res')?.textContent).toBe('6000 × 4000')
    expect((panes[0] as HTMLElement).querySelector('.compare-pane-size')?.textContent).toBe('8.0 MB')
    const leftTags = (panes[0] as HTMLElement).querySelectorAll('.compare-pane-tags .viewer-tag')
    expect(leftTags).toHaveLength(1)
    expect(leftTags[0].textContent).toBe('nature')

    const rightBar = within(panes[1] as HTMLElement).getByRole('strong')
    expect(rightBar.textContent).toBe('right.jpg')
    expect((panes[1] as HTMLElement).querySelector('.compare-pane-pos')?.textContent).toBe('15 / 120')
    const rightTags = (panes[1] as HTMLElement).querySelectorAll('.compare-pane-tags .viewer-tag')
    expect(rightTags).toHaveLength(2)
    expect(rightTags[1].textContent).toBe('nature')

    // Corner badges: A on Left, B on Right.
    expect((panes[0] as HTMLElement).querySelector('.compare-pane-badge')?.textContent).toBe('A')
    expect((panes[1] as HTMLElement).querySelector('.compare-pane-badge')?.textContent).toBe('B')
  })

  it('marks the active pane and its badge as active', () => {
    const { container } = render(<CompareView {...defaultProps({ activeSide: 'left' })} />)
    const panes = container.querySelectorAll('.compare-pane')
    expect(panes[0]).toHaveClass('compare-pane-active')
    expect(panes[1]).not.toHaveClass('compare-pane-active')
  })

  it('shows the Synced pill by default and flips to Independent on click', () => {
    const onToggleSync = vi.fn()
    const { container, rerender } = render(<CompareView {...defaultProps({ onToggleSync })} />)
    const pill = container.querySelector('.compare-sync-pill') as HTMLElement
    expect(pill).toHaveAttribute('aria-pressed', 'true')
    expect(pill).toHaveTextContent('Synced')
    expect(pill).toHaveClass('compare-sync-pill-synced')

    fireEvent.click(pill)
    expect(onToggleSync).toHaveBeenCalledTimes(1)

    rerender(<CompareView {...defaultProps({ isSynced: false, onToggleSync })} />)
    const unlocked = container.querySelector('.compare-sync-pill') as HTMLElement
    expect(unlocked).toHaveAttribute('aria-pressed', 'false')
    expect(unlocked).toHaveTextContent('Independent')
    expect(unlocked).toHaveClass('compare-sync-pill-independent')
  })

  it('clicking a pane focuses that side; tag chips call onTagClick without focusing', () => {
    const onFocusSide = vi.fn()
    const onTagClick = vi.fn()
    const { container } = render(<CompareView {...defaultProps({ onFocusSide, onTagClick })} />)
    const panes = container.querySelectorAll('.compare-pane')
    fireEvent.click(panes[0] as HTMLElement)
    expect(onFocusSide).toHaveBeenLastCalledWith('left')
    fireEvent.click(panes[1] as HTMLElement)
    expect(onFocusSide).toHaveBeenLastCalledWith('right')

    const chip = (panes[1] as HTMLElement).querySelector('.compare-pane-tags .viewer-tag') as HTMLElement
    fireEvent.click(chip)
    expect(onTagClick).toHaveBeenCalledWith('travel')
    // The chip click must not also bubble into the pane focus handler.
    expect(onFocusSide).toHaveBeenCalledTimes(2)
  })

  it('Swap and Done buttons invoke their callbacks', () => {
    const onSwap = vi.fn()
    const onExit = vi.fn()
    render(<CompareView {...defaultProps({ onSwap, onExit })} />)
    fireEvent.click(screen.getByTitle('Swap left & right (X)'))
    expect(onSwap).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('right-click on a pane invokes onPaneContextMenu with that pane’s image', () => {
    const onPaneContextMenu = vi.fn()
    const { container } = render(<CompareView {...defaultProps({ onPaneContextMenu })} />)
    const panes = container.querySelectorAll('.compare-pane')
    fireEvent.contextMenu(panes[1] as HTMLElement)
    expect(onPaneContextMenu).toHaveBeenCalledTimes(1)
    expect(onPaneContextMenu.mock.calls[0][0]).toEqual(rightImage)
  })

  it('applies the shared sharpened filter to both panes when isSharpened', () => {
    const { container } = render(<CompareView {...defaultProps({ isSharpened: true })} />)
    const imgs = container.querySelectorAll('.compare-pane-image')
    expect(imgs).toHaveLength(2)
    imgs.forEach((img) => expect(img).toHaveClass('viewer-image-sharpened'))
  })

  it('synced double-click zooms both panes to 100% and hot-swaps to pbimg://', async () => {
    const created = mockImageConstructor()
    const { container } = render(<CompareView {...defaultProps()} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll('.compare-pane-image')
    // fit-screen serves the preview.
    expect(imgs[0].getAttribute('src')).toContain('pbprev:')
    expect(imgs[1].getAttribute('src')).toContain('pbprev:')

    // Double-click the centre of the left pane.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })

    // Both panes are now at actual size; the original preloads but the preview
    // stays on screen until it decodes.
    expect(created).toHaveLength(2)
    expect(created[0].src).toContain('pbimg:')
    expect(created[1].src).toContain('pbimg:')
    expect(imgs[0].getAttribute('src')).toContain('pbprev:')
    expect(imgs[1].getAttribute('src')).toContain('pbprev:')

    await act(async () => {
      created[0].onload?.()
      created[1].onload?.()
    })
    expect(imgs[0].getAttribute('src')).toContain('pbimg:')
    expect(imgs[1].getAttribute('src')).toContain('pbimg:')
    vi.unstubAllGlobals()
  })

  it('a second synced double-click resets both panes to fit', () => {
    mockImageConstructor()
    const { container } = render(<CompareView {...defaultProps()} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll('.compare-pane-image')

    // First double-click zooms both panes to actual size.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).toHaveClass('compare-pane-image-zoomed')

    // Double-click again while zoomed: both panes snap back to fit-screen.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    expect(imgs[0]).not.toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).not.toHaveClass('compare-pane-image-zoomed')
    expect(imgs[0].getAttribute('src')).toContain('pbprev:')
    expect(imgs[1].getAttribute('src')).toContain('pbprev:')
    vi.unstubAllGlobals()
  })

  it('independent double-click zooms only the clicked pane', () => {
    const created = mockImageConstructor()
    const { container } = render(<CompareView {...defaultProps({ isSynced: false })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll('.compare-pane-image')

    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    // Only the left pane upgraded; its original preloads while the right stays
    // on the preview and un-zoomed.
    expect(created).toHaveLength(1)
    expect(created[0].src).toContain('pbimg:')
    expect(imgs[0].getAttribute('src')).toContain('pbprev:')
    expect(imgs[1].getAttribute('src')).toContain('pbprev:')
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).not.toHaveClass('compare-pane-image-zoomed')
    vi.unstubAllGlobals()
  })

  it('synced drag updates both panes’ style.transform via rAF, preserving relative offsets', () => {
    const callbacks = stubRaf()
    const { container, rerender } = render(<CompareView {...defaultProps({ isSynced: false })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    // Zoom both panes independently first so they are pannable.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    fireEvent.doubleClick(stages[1] as HTMLElement, { clientX: 600, clientY: 150 })
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    // Drag the left pane +100 on x while independent: only it moves.
    fireEvent.pointerDown(stages[0] as HTMLElement, pointer({ clientX: 100, clientY: 100 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, pointer({ clientX: 200, clientY: 100 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[0].style.transform).toBe('translate(100px, 0px)')
    expect(imgs[1].style.transform).toBe('translate(0px, 0px)')
    fireEvent.pointerUp(stages[0] as HTMLElement, pointer({ clientX: 200, clientY: 100 }))

    // Drag the right pane -50 on x while independent: only it moves.
    fireEvent.pointerDown(stages[1] as HTMLElement, pointer({ clientX: 500, clientY: 100 }))
    fireEvent.pointerMove(stages[1] as HTMLElement, pointer({ clientX: 450, clientY: 100 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[1].style.transform).toBe('translate(-50px, 0px)')
    fireEvent.pointerUp(stages[1] as HTMLElement, pointer({ clientX: 450, clientY: 100 }))

    // Re-lock and drag the left pane +30: both panes move together, keeping the
    // 150px relative offset created while unlocked.
    rerender(<CompareView {...defaultProps({ isSynced: true })} />)
    fireEvent.pointerDown(stages[0] as HTMLElement, pointer({ clientX: 100, clientY: 100 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, pointer({ clientX: 130, clientY: 100 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[0].style.transform).toBe('translate(130px, 0px)')
    expect(imgs[1].style.transform).toBe('translate(-20px, 0px)')
    fireEvent.pointerUp(stages[0] as HTMLElement, pointer({ clientX: 130, clientY: 100 }))
  })

  it('the imperative handle drives zoom, sync, and swap', () => {
    const onToggleSync = vi.fn()
    const onSwap = vi.fn()
    const ref = { current: null as CompareViewHandle | null }
    render(
      <CompareView
        {...defaultProps({ onToggleSync, onSwap })}
        ref={ref}
      />,
    )
    expect(ref.current).not.toBeNull()
    // applyZoom('actual') on both panes (synced) marks them zoomed.
    act(() => {
      ref.current?.applyZoom('actual')
    })
    const imgs = document.querySelectorAll('.compare-pane-image')
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).toHaveClass('compare-pane-image-zoomed')
    act(() => {
      ref.current?.toggleSync()
      ref.current?.swap()
    })
    expect(onToggleSync).toHaveBeenCalledTimes(1)
    expect(onSwap).toHaveBeenCalledTimes(1)
  })

  it('synced Ctrl+wheel anchors both panes at the cursor pane point, not each own rect', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps()} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    // Wheel over the LEFT pane near its right edge.
    const wheel = new Event('wheel', { bubbles: true, cancelable: true })
    Object.defineProperty(wheel, 'ctrlKey', { value: true })
    Object.defineProperty(wheel, 'deltaY', { value: -100 })
    Object.defineProperty(wheel, 'clientX', { value: 350 })
    Object.defineProperty(wheel, 'clientY', { value: 150 })
    stages[0].dispatchEvent(wheel)
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    // Both panes share the LEFT pane's anchor point. The old per-pane rect
    // read gave the right pane cursorX = 350 - 400 = -50 and slammed it to
    // its pan boundary on the first tick.
    const natural = { width: 6000, height: 4000 }
    const viewport = { width: 400, height: 300 }
    const baseZoom = getDisplayZoomPercent(natural, 'fit-screen', 100, false, natural.width, 400)
    const zoom = baseZoom + ZOOM_STEP
    const target = { width: (natural.width * zoom) / 100, height: (natural.height * zoom) / 100 }
    const expected = computeAnchoredComparePan(350 / 400, 150 / 300, 350, 150, target, viewport)
    const buggy = computeAnchoredComparePan(0, 0.5, 350 - 400, 150, target, viewport)
    const expectedTransform = `translate(${expected.x}px, ${expected.y}px)`
    expect(imgs[0].style.transform).toBe(expectedTransform)
    expect(imgs[1].style.transform).toBe(expectedTransform)
    expect(imgs[1].style.transform).not.toBe(`translate(${buggy.x}px, ${buggy.y}px)`)
  })

  it('pointer and double-click stay off the pane bar so tag chips work while zoomed', () => {
    const callbacks = stubRaf()
    const props = defaultProps()
    const { container } = render(<CompareView {...props} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')
    const panes = container.querySelectorAll('.compare-pane')

    // Zoom the left pane through its stage.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')

    // A tag chip click in the bar must reach onTagClick, not start a drag.
    const chip = within(panes[0] as HTMLElement).getByRole('button', { name: 'nature' })
    fireEvent.click(chip)
    expect(props.onTagClick).toHaveBeenCalledWith('nature')
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')

    // Double-clicking the bar must not toggle the zoom back to fit.
    const bar = (panes[0] as HTMLElement).querySelector('.compare-pane-bar') as HTMLElement
    fireEvent.doubleClick(bar)
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
  })
})

describe('CompareView favorite buttons', () => {
  it('renders a per-pane favorite button that toggles without stealing pane focus', () => {
    const onToggleFavorite = vi.fn()
    const onFocusSide = vi.fn()
    const { container } = render(
      <CompareView {...defaultProps({ onToggleFavorite, onFocusSide, leftIsFavorite: true })} />,
    )
    const panes = container.querySelectorAll('.compare-pane')
    const leftBtn = within(panes[0] as HTMLElement).getByRole('button', { name: 'Remove from favorites' })
    expect(leftBtn).toHaveAttribute('aria-pressed', 'true')
    expect(leftBtn).toHaveAttribute('title', 'Favorite (Shift+F)')
    expect(leftBtn).toHaveClass('compare-pane-favorite-active')

    fireEvent.click(leftBtn)
    expect(onToggleFavorite).toHaveBeenCalledWith('left')
    // The star click must not bubble into the pane focus handler.
    expect(onFocusSide).not.toHaveBeenCalled()

    const rightBtn = within(panes[1] as HTMLElement).getByRole('button', { name: 'Add to favorites' })
    expect(rightBtn).not.toHaveClass('compare-pane-favorite-active')
    fireEvent.click(rightBtn)
    expect(onToggleFavorite).toHaveBeenCalledWith('right')
    expect(onFocusSide).not.toHaveBeenCalled()
  })

  it('omits the favorite buttons when onToggleFavorite is absent', () => {
    const { container } = render(<CompareView {...defaultProps()} />)
    const panes = container.querySelectorAll('.compare-pane')
    expect((panes[0] as HTMLElement).querySelector('.compare-pane-favorite')).toBeNull()
    expect((panes[1] as HTMLElement).querySelector('.compare-pane-favorite')).toBeNull()
  })
})

describe('CompareView touch gestures', () => {
  // happy-dom answers every media query with matches:false, so the touch-only
  // chrome has to be simulated by replacing matchMedia for the duration.
  function stubMatchMedia(responses: Record<string, boolean>) {
    const original = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        media: query,
        matches: responses[query] ?? false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => true,
      }),
      configurable: true,
      writable: true,
    })
    return () => {
      Object.defineProperty(window, 'matchMedia', {
        value: original,
        configurable: true,
        writable: true,
      })
    }
  }

  function touchPointer(event: Record<string, unknown>) {
    return pointer({ pointerType: 'touch', ...event })
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('2-finger pinch scales both panes in lockstep while synced', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps({ isSynced: true })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 100, clientY: 150 }))
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 200, clientY: 150 }))
    // Distance doubles. The 400px fit-screen render of a 6000px photo reads
    // 6.67%, which the zoom clamp floors at the 10% minimum, so the pinch lands
    // on 20% → 1200px wide in BOTH panes.
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 300, clientY: 150 }))
    // The pinch is rAF-coalesced like the wheel zoom: nothing commits until
    // the frame runs.
    expect(imgs[0].style.width).toBe('')
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    expect(imgs[0].style.width).toBe('1200px')
    expect(imgs[1].style.width).toBe('1200px')
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).toHaveClass('compare-pane-image-zoomed')
  })

  it('2-finger pinch scales only the pinched pane while unlocked', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps({ isSynced: false })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 100, clientY: 150 }))
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 200, clientY: 150 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 300, clientY: 150 }))
    expect(imgs[0].style.width).toBe('')
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    expect(imgs[0].style.width).toBe('1200px')
    // The untouched pane keeps its fit-screen layout: no explicit pixel box.
    expect(imgs[1].style.width).toBe('')
    expect(imgs[1]).not.toHaveClass('compare-pane-image-zoomed')
  })

  it('coalesces repeated pinch moves into a single rAF commit', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps({ isSynced: false })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 100, clientY: 150 }))
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 200, clientY: 150 }))
    // Three samples inside one frame: one scheduled commit, latest sample wins.
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 250, clientY: 150 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 280, clientY: 150 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 300, clientY: 150 }))
    expect(callbacks).toHaveLength(1)
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    // Gap 200 against the initial 100 → 10% × 2 = 20% → 1200px wide.
    expect(imgs[0].style.width).toBe('1200px')
  })

  it('discards the queued pinch zoom when a pointercancel interrupts mid-pinch', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps({ isSynced: true })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 100, clientY: 150 }))
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 200, clientY: 150 }))
    // The pinch sample queues one rAF commit — without the cancel it would
    // land as 20% (1200px wide) in BOTH panes.
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 300, clientY: 150 }))
    expect(callbacks).toHaveLength(1)

    // A pointercancel mid-pinch discards the queued sample instead of
    // committing it, even when the scheduled frame still runs.
    fireEvent.pointerCancel(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 300, clientY: 150 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    expect(imgs[0].style.width).toBe('')
    expect(imgs[1].style.width).toBe('')
    expect(imgs[0]).not.toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).not.toHaveClass('compare-pane-image-zoomed')
  })

  it('touch double-tap toggles Fit ↔ 100% and swallows the synthetic dblclick', () => {
    const { container } = render(<CompareView {...defaultProps({ isSynced: true })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll('.compare-pane-image')

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 200, clientY: 150 }))
    fireEvent.pointerUp(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 200, clientY: 150 }))
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 206, clientY: 152 }))
    fireEvent.pointerUp(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 206, clientY: 152 }))

    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).toHaveClass('compare-pane-image-zoomed')

    // The synthetic dblclick a browser may still emit for the same gesture must
    // not toggle the panes back to fit.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    expect(imgs[0]).toHaveClass('compare-pane-image-zoomed')
    expect(imgs[1]).toHaveClass('compare-pane-image-zoomed')
  })

  it('single tap on an inactive pane focuses that pane', () => {
    const onFocusSide = vi.fn()
    const { container } = render(<CompareView {...defaultProps({ activeSide: 'right', onFocusSide })} />)
    const { stages } = stubPaneGeometry(container)

    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 200, clientY: 150 }))
    fireEvent.pointerUp(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 200, clientY: 150 }))
    expect(onFocusSide).toHaveBeenCalledWith('left')
  })

  it('cancels a live pan drag when a second finger lands', () => {
    const callbacks = stubRaf()
    const { container } = render(<CompareView {...defaultProps({ isSynced: false })} />)
    const { stages } = stubPaneGeometry(container)
    const imgs = container.querySelectorAll<HTMLImageElement>('.compare-pane-image')

    // Zoom the left pane so it is pannable.
    fireEvent.doubleClick(stages[0] as HTMLElement, { clientX: 200, clientY: 150 })
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })

    // One finger pans +60px.
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 100, clientY: 100 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 160, clientY: 100 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[0].style.transform).toBe('translate(60px, 0px)')

    // Second finger: the pan drag is cancelled and the pinch takes over, so the
    // +60px pan never commits and the zoom is rewritten at the midpoint. Finger 1
    // already sits at x=160, so the initial gap is 40px and the final gap 100px:
    // 10% (the clamped fit baseline) × 2.5 = 25% → 1500px.
    fireEvent.pointerDown(stages[0] as HTMLElement, touchPointer({ pointerId: 2, clientX: 200, clientY: 100 }))
    fireEvent.pointerMove(stages[0] as HTMLElement, touchPointer({ pointerId: 1, clientX: 300, clientY: 100 }))
    act(() => {
      for (const cb of callbacks.splice(0)) cb(16)
    })
    expect(imgs[0].style.width).toBe('1500px')
    expect(imgs[0].style.transform).not.toBe('translate(60px, 0px)')
  })

  it('binds a non-passive gesturestart guard on both pane stages', () => {
    const { container } = render(<CompareView {...defaultProps()} />)
    const { stages } = stubPaneGeometry(container)
    for (const stage of stages) {
      const event = new Event('gesturestart', { bubbles: true, cancelable: true })
      ;(stage as HTMLElement).dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
  })

  it('renders Prev/Next step buttons for the active pane on a coarse pointer', () => {
    const restore = stubMatchMedia({ '(pointer: coarse)': true })
    const onStepActivePane = vi.fn()
    const { container } = render(<CompareView {...defaultProps({ onStepActivePane })} />)
    const bar = container.querySelector('.compare-bar') as HTMLElement
    expect(bar).not.toBeNull()

    fireEvent.click(within(bar).getByRole('button', { name: 'Previous photo' }))
    expect(onStepActivePane).toHaveBeenLastCalledWith(-1)
    fireEvent.click(within(bar).getByRole('button', { name: 'Next photo' }))
    expect(onStepActivePane).toHaveBeenLastCalledWith(1)
    restore()
  })

  it('omits the step buttons on a fine pointer and when the callback is absent', () => {
    const restore = stubMatchMedia({})
    const { container } = render(<CompareView {...defaultProps({ onStepActivePane: vi.fn() })} />)
    expect(container.querySelector('.compare-bar')).toBeNull()
    restore()

    const touch = stubMatchMedia({ '(pointer: coarse)': true })
    const { container: noCallback } = render(<CompareView {...defaultProps()} />)
    expect(noCallback.querySelector('.compare-bar')).toBeNull()
    touch()
  })

  it('hides the pane Star buttons under readOnly and keeps them otherwise', () => {
    const { container: readOnly } = render(
      <CompareView {...defaultProps({ onToggleFavorite: vi.fn(), readOnly: true })} />,
    )
    expect(readOnly.querySelector('.compare-pane-favorite')).toBeNull()

    const { container: writable } = render(<CompareView {...defaultProps({ onToggleFavorite: vi.fn() })} />)
    expect(writable.querySelectorAll('.compare-pane-favorite')).toHaveLength(2)
  })
})
