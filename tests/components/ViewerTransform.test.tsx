import { beforeAll, afterAll, afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { useViewerTransform } from '../../src/hooks/useViewerTransform'
import Viewer from '../../src/components/Viewer'
import type { FitMode, ImageItem } from '../../src/types'
import type { RotationDegrees } from '../../src/utils/rotation'

beforeEach(() => {
  localStorage.clear()
})

function makeStage(overrides: Partial<HTMLDivElement> = {}) {
  const classes = new Set<string>()
  const captured = new Set<number>()
  const clientWidth = overrides.clientWidth ?? 800
  const clientHeight = overrides.clientHeight ?? 600
  const stage = {
    clientWidth,
    clientHeight,
    scrollWidth: 800,
    scrollHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name)
          } else {
            classes.add(name)
          }
        } else if (force) {
          classes.add(name)
        } else {
          classes.delete(name)
        }
      },
      contains: (name: string) => classes.has(name),
    },
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: clientWidth,
      height: clientHeight,
      right: clientWidth,
      bottom: clientHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    ...overrides,
  }
  return { stage: stage as unknown as HTMLDivElement, classes }
}

function setup(
  overrides: Partial<HTMLDivElement> = {},
  options: Partial<Parameters<typeof useViewerTransform>[0]> = {},
  imageElement: HTMLImageElement | null = null,
) {
  const { stage, classes } = makeStage(overrides)
  const stageRef = { current: stage }
  const imageRef = { current: imageElement }
  const renderedWidthRef = { current: 0 }
  const { result } = renderHook(() =>
    useViewerTransform({
      isPictureMode: false,
      naturalImageSize: { width: 4000, height: 3000 },
      selectedPath: '/a/1.jpg',
      selectedIndex: 0,
      viewerStageRef: stageRef,
      viewerImageRef: imageRef,
      renderedWidthRef,
      onNavigateNext: vi.fn(),
      onNavigatePrev: vi.fn(),
      ...options,
    }),
  )
  return { result, stage, classes, stageRef, renderedWidthRef }
}

function getWheelListener(stage: HTMLDivElement) {
  const calls = (stage.addEventListener as unknown as ReturnType<typeof vi.fn>).mock.calls
  const call = calls.find((entry) => entry[0] === 'wheel')
  if (!call) throw new Error('no wheel listener bound to the stage')
  return call[1] as (event: WheelEvent) => void
}

function stubImgRect(img: HTMLImageElement, size = { width: 800, height: 600 }) {
  Object.defineProperty(img, 'getBoundingClientRect', {
    value: () => ({
      left: 100,
      top: 50,
      width: size.width,
      height: size.height,
      right: 100 + size.width,
      bottom: 50 + size.height,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    }),
  })
  return size
}

function pointer(event: Record<string, unknown>) {
  return {
    pointerId: 1,
    button: 0,
    clientX: 0,
    clientY: 0,
    pointerType: 'touch',
    currentTarget: undefined,
    preventDefault: vi.fn(),
    ...event,
  } as unknown as React.PointerEvent<HTMLDivElement>
}

describe('useViewerTransform unified pointer pan', () => {
  it('one-finger touch drag pans an overflowing image', () => {
    const { result, stage } = setup({ scrollWidth: 2000, scrollHeight: 600 })
    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 500, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    expect(stage.scrollLeft).toBe(100)
    result.current.onPointerUp(pointer({ currentTarget: stage }))
    result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 300, clientY: 300 }))
    expect(stage.scrollLeft).toBe(100)
  })

  it('one-finger drag does nothing when the image fits', () => {
    const { result, stage } = setup()
    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 500, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    expect(stage.scrollLeft).toBe(0)
  })

  it('primary-button mouse drag pans via Pointer Events and releases capture', () => {
    const { result, stage, classes } = setup({ scrollWidth: 2000, scrollHeight: 600 })
    const downEvent = pointer({
      currentTarget: stage,
      pointerType: 'mouse',
      button: 0,
      clientX: 500,
      clientY: 300,
    })
    result.current.onPointerDown(downEvent)
    expect(downEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(classes.has('viewer-stage-dragging')).toBe(true)

    result.current.onPointerMove(
      pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 350, clientY: 300 }),
    )
    expect(stage.scrollLeft).toBe(150)

    result.current.onPointerUp(pointer({ currentTarget: stage, pointerType: 'mouse' }))
    expect(classes.has('viewer-stage-dragging')).toBe(false)
    expect(stage.releasePointerCapture).toHaveBeenCalledWith(1)
  })

  it('ignores non-primary mouse buttons', () => {
    const { result, stage, classes } = setup({ scrollWidth: 2000, scrollHeight: 600 })
    const downEvent = pointer({
      currentTarget: stage,
      pointerType: 'mouse',
      button: 2,
      clientX: 500,
      clientY: 300,
    })
    result.current.onPointerDown(downEvent)
    result.current.onPointerMove(
      pointer({ currentTarget: stage, pointerType: 'mouse', button: 2, clientX: 350, clientY: 300 }),
    )
    expect(stage.scrollLeft).toBe(0)
    expect(classes.has('viewer-stage-dragging')).toBe(false)
    expect(stage.setPointerCapture).not.toHaveBeenCalled()
    expect(downEvent.preventDefault).not.toHaveBeenCalled()
  })

  it('two-finger pinch zooms and cancels active drag cleanly', () => {
    const { result, stage, classes, renderedWidthRef } = setup({ scrollWidth: 2000, scrollHeight: 600 })
    renderedWidthRef.current = 800
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    act(() => {
      result.current.onPointerDown(pointer({ pointerId: 1, currentTarget: stage, clientX: 0, clientY: 0 }))
      expect(classes.has('viewer-stage-dragging')).toBe(true)
      result.current.onPointerDown(pointer({ pointerId: 2, currentTarget: stage, clientX: 100, clientY: 0 }))
      expect(classes.has('viewer-stage-dragging')).toBe(false)
      result.current.onPointerMove(pointer({ pointerId: 2, currentTarget: stage, clientX: 200, clientY: 0 }))
    })
    // Per-move pinch changes coalesce into one commit per frame.
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(16)
    })
    // Zoom percent is relative to the original pixels: a 4000px image fitted
    // into an 800px stage reads 20%, and doubling the finger distance doubles
    // it — the assertion is on the change, not on an absolute scale.
    expect(result.current.fitMode).toBe('custom')
    expect(result.current.customZoomPercent).toBeGreaterThan(20)

    // Lifting one finger and moving the remaining finger must not jump scrollLeft
    // from the cancelled drag.
    act(() => {
      result.current.onPointerUp(pointer({ pointerId: 2, currentTarget: stage }))
      result.current.onPointerMove(pointer({ pointerId: 1, currentTarget: stage, clientX: 300, clientY: 0 }))
    })
    expect(stage.scrollLeft).toBe(0)
  })

  it('swipes navigate when the image fits and cannot pan', () => {
    const onNavigateNext = vi.fn()
    const onNavigatePrev = vi.fn()
    const { result, stage } = setup({}, { onNavigateNext, onNavigatePrev })

    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 250, clientY: 305 }))
    result.current.onPointerUp(pointer({ currentTarget: stage, clientX: 250, clientY: 305 }))
    expect(onNavigateNext).toHaveBeenCalledTimes(1)
    expect(onNavigatePrev).not.toHaveBeenCalled()

    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 200, clientY: 300 }))
    result.current.onPointerUp(pointer({ currentTarget: stage, clientX: 240, clientY: 300 }))
    expect(onNavigateNext).toHaveBeenCalledTimes(1)

    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    result.current.onPointerUp(pointer({ currentTarget: stage, clientX: 380, clientY: 120 }))
    // Mostly-vertical movement is not a swipe.
    expect(onNavigatePrev).not.toHaveBeenCalled()
  })

  it('mouse drag on a fitted image does not swipe-navigate', () => {
    const onNavigateNext = vi.fn()
    const { result, stage } = setup({}, { onNavigateNext })
    result.current.onPointerDown(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 250, clientY: 305 }))
    result.current.onPointerUp(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 250, clientY: 305 }))
    expect(onNavigateNext).not.toHaveBeenCalled()
  })

  it('pinch clears the armed swipe', () => {
    const onNavigateNext = vi.fn()
    const { result, stage } = setup({}, { onNavigateNext })
    result.current.onPointerDown(pointer({ pointerId: 1, currentTarget: stage, clientX: 300, clientY: 300 }))
    result.current.onPointerDown(pointer({ pointerId: 2, currentTarget: stage, clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ pointerId: 2, currentTarget: stage, clientX: 460, clientY: 300 }))
    result.current.onPointerUp(pointer({ pointerId: 2, currentTarget: stage, clientX: 460, clientY: 300 }))
    result.current.onPointerUp(pointer({ pointerId: 1, currentTarget: stage, clientX: 300, clientY: 300 }))
    expect(onNavigateNext).not.toHaveBeenCalled()
  })

  it('picture-mode drag updates DOM transform via rAF and commits pan state on pointerup', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    const cancelRaf = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancelRaf)

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    // Switch to actual size so the image overflows and pan is non-zero.
    act(() => {
      result.current.changeFitMode('actual')
    })

    result.current.onPointerDown(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 350, clientY: 260 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 300, clientY: 220 }))

    // Coalesced to a single rAF; React state has NOT updated mid-drag.
    expect(rafCallbacks).toHaveLength(1)
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })

    // Running rAF writes the latest clamped transform directly to the DOM.
    rafCallbacks.shift()?.(16)
    expect(img.style.transform).toBe('translate(-100px, -80px)')
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })

    // Releasing commits the final pan position into React state once.
    act(() => {
      result.current.onPointerUp(pointer({ currentTarget: stage, pointerType: 'mouse' }))
    })
    expect(result.current.picturePan).toEqual({ x: -100, y: -80 })

    vi.unstubAllGlobals()
  })
})

describe('useViewerTransform anchored wheel zoom', () => {
  it('ctrl+wheel zoom anchors the cursor point and enters custom mode', () => {
    const img = document.createElement('img')
    const imgSize = stubImgRect(img)
    const { result, stage } = setup({ scrollWidth: 2000, scrollHeight: 2000 }, {}, img)
    const wheelListener = getWheelListener(stage)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    act(() => {
      wheelListener({
        ctrlKey: true,
        deltaY: -100,
        clientX: 500,
        clientY: 350,
        timeStamp: 1,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent)
    })
    // Coalesced: the gesture commits once per frame, not per wheel event —
    // nothing has committed before the frame runs.
    expect(result.current.fitMode).toBe('fit-screen')
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(16)
    })
    expect(result.current.fitMode).toBe('custom')
    expect(result.current.customZoomPercent).toBeGreaterThan(20)

    // Simulate the relayout the commit produces: the 30% render is 1200x900.
    imgSize.width = 1200
    imgSize.height = 900
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(16)
    })
    // Cursor sits at the image centre: the anchor keeps that point under
    // (500, 350), so scroll lands at 100 + 600 - 500 = 200 and 50 + 450 - 350
    // = 150.
    expect(stage.scrollLeft).toBe(200)
    expect(stage.scrollTop).toBe(150)
    vi.unstubAllGlobals()
  })

  it('coalesces multiple ctrl+wheel events in one frame into a single commit', () => {
    const img = document.createElement('img')
    stubImgRect(img)
    const { result, stage } = setup({ scrollWidth: 2000, scrollHeight: 2000 }, {}, img)
    const wheelListener = getWheelListener(stage)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    act(() => {
      for (let i = 0; i < 3; i++) {
        wheelListener({
          ctrlKey: true,
          deltaY: -100,
          clientX: 500,
          clientY: 350,
          timeStamp: i + 1,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent)
      }
    })
    // Three wheel events, one scheduled frame.
    expect(rafCallbacks).toHaveLength(1)
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(16)
    })
    // The 800px render of a 4000px image reads 20%; three notches of +10 land
    // at 50% in ONE commit.
    expect(result.current.customZoomPercent).toBe(50)
    vi.unstubAllGlobals()
  })

  it('ctrl+wheel in picture mode anchors the pan at the cursor', () => {
    const img = document.createElement('img')
    stubImgRect(img)
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true },
      img,
    )
    const wheelListener = getWheelListener(stage)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    // Custom mode first: a fit-mode change resets pan by contract, so the
    // anchor only survives while the mode is already custom.
    act(() => {
      result.current.changeFitMode('custom')
    })
    act(() => {
      wheelListener({
        ctrlKey: true,
        deltaY: -100,
        clientX: 500,
        clientY: 350,
        timeStamp: 1,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent)
    })
    // The gesture commits on the frame, not on the event.
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(16)
    })
    expect(result.current.fitMode).toBe('custom')
    // The cursor sits at the image centre, so the anchored pan lands at
    // (+100, +50) whatever the base zoom is.
    expect(result.current.picturePan).toEqual({ x: 100, y: 50 })
    vi.unstubAllGlobals()
  })
})

describe('useViewerTransform picture-mode wheel pan', () => {
  it('writes the transform via rAF during the gesture and commits on quiet', () => {
    vi.useFakeTimers()
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    // Switch to actual size so the image overflows and pan is non-zero.
    act(() => {
      result.current.changeFitMode('actual')
    })

    const wheelListener = getWheelListener(stage)
    act(() => {
      wheelListener({ deltaY: 120, timeStamp: 1, preventDefault: vi.fn() } as unknown as WheelEvent)
      wheelListener({ deltaY: 60, timeStamp: 2, preventDefault: vi.fn() } as unknown as WheelEvent)
    })
    // No React commit mid-gesture: the pan lives in the ref and the DOM.
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })
    // One rAF for the whole gesture.
    expect(rafCallbacks).toHaveLength(1)
    act(() => {
      rafCallbacks.shift()?.(16)
    })
    // 180px of downward wheel pans the image up by 180 — written directly.
    expect(img.style.transform).toBe('translate(0px, -180px)')
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })

    // The quiet period commits the final pan into React state once.
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(result.current.picturePan).toEqual({ x: 0, y: -180 })

    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a new wheel event within the quiet window extends the gesture', () => {
    vi.useFakeTimers()
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )
    act(() => {
      result.current.changeFitMode('actual')
    })

    const wheelListener = getWheelListener(stage)
    act(() => {
      wheelListener({ deltaY: 100, timeStamp: 1, preventDefault: vi.fn() } as unknown as WheelEvent)
    })
    act(() => {
      vi.advanceTimersByTime(100)
    })
    // Still inside the 150ms quiet window: the gesture extends, no commit yet.
    act(() => {
      wheelListener({ deltaY: 50, timeStamp: 2, preventDefault: vi.fn() } as unknown as WheelEvent)
    })
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })
    act(() => {
      rafCallbacks.shift()?.(16)
    })
    expect(img.style.transform).toBe('translate(0px, -150px)')
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(result.current.picturePan).toEqual({ x: 0, y: -150 })

    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})

describe('useViewerTransform window resize binding', () => {
  it('binds one resize listener for the hook lifetime and skips unchanged geometry', () => {
    const { stage } = makeStage({ scrollWidth: 2000, scrollHeight: 600 })
    const windowAdd = vi.spyOn(window, 'addEventListener')
    const windowRemove = vi.spyOn(window, 'removeEventListener')

    const stageRef = { current: stage }
    // Refs held outside the hook callback: the app passes useRef objects, and
    // fresh literals per render would churn the resize subscription itself.
    const imageRef = { current: null }
    const renderedWidthRef = { current: 0 }
    const { result, unmount } = renderHook(() =>
      useViewerTransform({
        isPictureMode: false,
        naturalImageSize: { width: 4000, height: 3000 },
        selectedPath: '/a/1.jpg',
        selectedIndex: 0,
        viewerStageRef: stageRef,
        viewerImageRef: imageRef,
        renderedWidthRef,
        onNavigateNext: vi.fn(),
        onNavigatePrev: vi.fn(),
      }),
    )

    // One resize listener bound once — not per state change.
    expect(windowAdd.mock.calls.filter((call) => call[0] === 'resize')).toHaveLength(1)

    // State churn must not re-bind the listener.
    act(() => {
      result.current.changeFitMode('actual')
    })
    act(() => {
      result.current.changeFitMode('fit-screen')
    })
    expect(windowAdd.mock.calls.filter((call) => call[0] === 'resize')).toHaveLength(1)

    const toggleSpy = vi.fn()
    stage.classList.toggle = toggleSpy as unknown as DOMTokenList['toggle']

    // First resize records the geometry and runs the updates.
    window.dispatchEvent(new Event('resize'))
    expect(toggleSpy).toHaveBeenCalledTimes(1)
    // Same geometry again: skipped — no layout read, no class churn.
    window.dispatchEvent(new Event('resize'))
    expect(toggleSpy).toHaveBeenCalledTimes(1)
    // Geometry changed: the updates run again.
    Object.defineProperty(stage, 'clientWidth', { value: 900, configurable: true })
    window.dispatchEvent(new Event('resize'))
    expect(toggleSpy).toHaveBeenCalledTimes(2)

    unmount()
    expect(windowRemove.mock.calls.filter((call) => call[0] === 'resize')).toHaveLength(1)
    windowAdd.mockRestore()
    windowRemove.mockRestore()
  })
})

describe('useViewerTransform stable gesture handlers', () => {
  it('returns stable handler identities across re-renders', () => {
    const { result, rerender } = renderHook(() =>
      useViewerTransform({
        isPictureMode: false,
        naturalImageSize: { width: 4000, height: 3000 },
        selectedPath: '/a/1.jpg',
        selectedIndex: 0,
        viewerStageRef: { current: makeStage().stage },
        viewerImageRef: { current: null },
        renderedWidthRef: { current: 0 },
        onNavigateNext: vi.fn(),
        onNavigatePrev: vi.fn(),
      }),
    )
    const first = {
      onDoubleClick: result.current.onDoubleClick,
      onPointerDown: result.current.onPointerDown,
      onPointerMove: result.current.onPointerMove,
      onPointerUp: result.current.onPointerUp,
      onPointerCancel: result.current.onPointerCancel,
    }
    rerender()
    expect(result.current.onDoubleClick).toBe(first.onDoubleClick)
    expect(result.current.onPointerDown).toBe(first.onPointerDown)
    expect(result.current.onPointerMove).toBe(first.onPointerMove)
    expect(result.current.onPointerUp).toBe(first.onPointerUp)
    expect(result.current.onPointerCancel).toBe(first.onPointerCancel)
  })
})
describe('useViewerTransform pannable affordance', () => {
  it('shows the grab cursor only while the image can pan', () => {
    const overflowing = setup({ scrollWidth: 2000, scrollHeight: 600 })
    expect(overflowing.classes.has('viewer-stage-pannable')).toBe(true)

    const fitting = setup()
    expect(fitting.classes.has('viewer-stage-pannable')).toBe(false)
  })
})

describe('useViewerTransform zoom steps and zoom-at-cursor double-click', () => {
  it('steps zoomPercent with zoomIn and zoomOut and enters custom fit mode', () => {
    const { result } = setup()

    act(() => {
      result.current.setCustomZoomPercent(100)
      result.current.changeFitMode('custom')
    })

    act(() => {
      result.current.zoomIn()
    })
    expect(result.current.fitMode).toBe('custom')
    expect(result.current.customZoomPercent).toBe(110)

    act(() => {
      result.current.zoomOut()
      result.current.zoomOut()
    })
    expect(result.current.fitMode).toBe('custom')
    expect(result.current.customZoomPercent).toBe(90)
  })

  it('zooms toward the clicked point in picture mode on double-click', () => {
    const img = document.createElement('img')
    img.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    const { result } = setup(
      {
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          right: 800,
          bottom: 600,
          width: 800,
          height: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      },
      { isPictureMode: true, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    // Click near the bottom-right quadrant (fracX=0.75, fracY=0.75, cursor=(600,450)):
    // targetPanX = (0.5 - 0.75) * 4000 + (600 - 400) = -1000 + 200 = -800
    // targetPanY = (0.5 - 0.75) * 3000 + (450 - 300) = -750 + 150 = -600
    act(() => {
      result.current.onDoubleClick({
        clientX: 600,
        clientY: 450,
      } as React.MouseEvent<HTMLDivElement>)
    })

    expect(result.current.fitMode).toBe('actual')
    expect(result.current.picturePan).toEqual({ x: -800, y: -600 })

    // Double-clicking again returns to fit-screen and resets pan.
    act(() => {
      result.current.onDoubleClick({
        clientX: 400,
        clientY: 300,
      } as React.MouseEvent<HTMLDivElement>)
    })
    expect(result.current.fitMode).toBe('fit-screen')
    expect(result.current.picturePan).toEqual({ x: 0, y: 0 })
  })

  it('scrolls normal-mode stage toward clicked point via rAF on double-click and cancels on unmount', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return 42 + rafCallbacks.length
    })
    const cancelRaf = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancelRaf)

    let currentImgWidth = 800
    let currentImgHeight = 600
    const img = document.createElement('img')
    img.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: currentImgWidth,
      bottom: currentImgHeight,
      width: currentImgWidth,
      height: currentImgHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    const { result, stage, unmount } = (() => {
      const { stage: s } = makeStage({
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          right: 800,
          bottom: 600,
          width: 800,
          height: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      })
      const stageRef = { current: s }
      const renderedWidthRef = { current: 0 }
      const hook = renderHook(() =>
        useViewerTransform({
          isPictureMode: false,
          naturalImageSize: { width: 4000, height: 3000 },
          selectedPath: '/a/1.jpg',
          selectedIndex: 0,
          viewerStageRef: stageRef,
          viewerImageRef: { current: img },
          renderedWidthRef,
          onNavigateNext: vi.fn(),
          onNavigatePrev: vi.fn(),
        }),
      )
      return { ...hook, stage: s }
    })()

    act(() => {
      result.current.onDoubleClick({
        clientX: 600,
        clientY: 450,
      } as React.MouseEvent<HTMLDivElement>)
    })

    expect(result.current.fitMode).toBe('actual')
    expect(rafCallbacks).toHaveLength(1)

    // After layout commits, image is now natural size (4000x3000).
    currentImgWidth = 4000
    currentImgHeight = 3000
    act(() => {
      rafCallbacks.shift()?.(16)
    })
    // fracX = 0.75, cursorX = 600 -> scrollLeft = 0.75 * 4000 - 600 = 2400
    // fracY = 0.75, cursorY = 450 -> scrollTop = 0.75 * 3000 - 450 = 1800
    expect(stage.scrollLeft).toBe(2400)
    expect(stage.scrollTop).toBe(1800)

    // Switch back to fit-screen, double-click again, and unmount before rAF runs.
    currentImgWidth = 800
    currentImgHeight = 600
    act(() => {
      result.current.changeFitMode('fit-screen')
    })
    act(() => {
      result.current.onDoubleClick({
        clientX: 200,
        clientY: 150,
      } as React.MouseEvent<HTMLDivElement>)
    })
    expect(rafCallbacks).toHaveLength(1)
    unmount()
    expect(cancelRaf).toHaveBeenCalled()

    vi.unstubAllGlobals()
  })
})

describe('useViewerTransform rotation transform preservation', () => {
  it('drag rAF writes preserve rotate(${deg}deg) on a rotated image', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, rotation: 90, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    act(() => {
      result.current.changeFitMode('actual')
    })

    result.current.onPointerDown(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 350, clientY: 260 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 300, clientY: 220 }))

    expect(rafCallbacks).toHaveLength(1)
    rafCallbacks.shift()?.(16)
    // The rotation survives the drag: translate first, rotate appended.
    expect(img.style.transform).toBe('translate(-100px, -80px) rotate(90deg)')

    vi.unstubAllGlobals()
  })

  it('wheel-pan rAF writes preserve rotate(${deg}deg) on a rotated image', () => {
    vi.useFakeTimers()
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, rotation: 270, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    act(() => {
      result.current.changeFitMode('actual')
    })

    const wheelListener = getWheelListener(stage)
    act(() => {
      wheelListener({ deltaY: 120, timeStamp: 1, preventDefault: vi.fn() } as unknown as WheelEvent)
      wheelListener({ deltaY: 60, timeStamp: 2, preventDefault: vi.fn() } as unknown as WheelEvent)
    })
    act(() => {
      rafCallbacks.shift()?.(16)
    })
    expect(img.style.transform).toBe('translate(0px, -180px) rotate(270deg)')

    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('rotation 0 writes the plain translate form byte-identically', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, rotation: 0, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    act(() => {
      result.current.changeFitMode('actual')
    })

    result.current.onPointerDown(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 300, clientY: 220 }))
    rafCallbacks.shift()?.(16)
    expect(img.style.transform).toBe('translate(-100px, -80px)')

    vi.unstubAllGlobals()
  })

  it('clamps the pan against the rotated visual box, not the unrotated one', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const img = document.createElement('img')
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, rotation: 90, naturalImageSize: { width: 4000, height: 3000 } },
      img,
    )

    act(() => {
      result.current.changeFitMode('actual')
    })

    // Rotated visual box is 3000x4000 in an 800x600 stage: maxPanY = 1700.
    // The unrotated box would clamp at 1200 — the assertion proves the clamp
    // reads the effective dimensions.
    result.current.onPointerDown(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, pointerType: 'mouse', clientX: 400, clientY: 2200 }))
    rafCallbacks.shift()?.(16)
    expect(img.style.transform).toBe('translate(0px, 1700px) rotate(90deg)')

    vi.unstubAllGlobals()
  })
})

describe('Viewer rotated geometry (Part 2.2)', () => {
  const sampleImage: ImageItem = {
    path: '/photos/DSC01234.JPG',
    name: 'DSC01234.JPG',
    size: 4_194_304,
    modifiedTime: 1704067200000,
    width: 4000,
    height: 3000,
    resolution: 12_000_000,
    mimeType: 'image/jpeg',
    isAnimated: false,
  }

  const ORIGINAL_INNER_WIDTH = window.innerWidth
  const ORIGINAL_INNER_HEIGHT = window.innerHeight

  beforeAll(() => {
    // The Viewer's stage mock reports clientWidth 0 in happy-dom, so
    // getRenderedImageSize falls back to the window dimensions — pin them.
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
  })

  afterAll(() => {
    Object.defineProperty(window, 'innerWidth', { value: ORIGINAL_INNER_WIDTH, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: ORIGINAL_INNER_HEIGHT, configurable: true })
  })

  function renderViewer(overrides: {
    fitMode?: FitMode
    customZoomPercent?: number
    rotation?: RotationDegrees
    onRotate?: (direction: 'cw' | 'ccw') => void
    isPictureMode?: boolean
    picturePan?: { x: number; y: number }
  } = {}) {
    return render(
      <Viewer
        selectedImage={sampleImage}
        fitMode={overrides.fitMode ?? 'fit-screen'}
        customZoomPercent={overrides.customZoomPercent ?? 100}
        isPictureMode={overrides.isPictureMode ?? false}
        picturePan={overrides.picturePan ?? { x: 0, y: 0 }}
        naturalImageSize={{ width: 4000, height: 3000 }}
        isImageLoading={false}
        imageLoadError={false}
        isSlideshowPlaying={false}
        slideshowTransition="none"
        slideshowTransitionMs={400}
        navigationDirection={1}
        onDoubleClick={() => {}}
        onPointerDown={() => {}}
        onPointerMove={() => {}}
        onPointerUp={() => {}}
        onPointerCancel={() => {}}
        onImageLoad={() => {}}
        onImageError={() => {}}
        viewerStageRef={{ current: null }}
        viewerImageRef={{ current: null }}
        rotation={overrides.rotation}
        onRotate={overrides.onRotate}
      />,
    )
  }

  function geometry(container: HTMLElement) {
    const canvas = container.querySelector('.viewer-canvas') as HTMLElement
    const img = container.querySelector('.viewer-image') as HTMLImageElement
    return { canvas, img }
  }

  it('fit-screen at 90° sizes the canvas to the rotated visual box and swaps the img axes', () => {
    const { container } = renderViewer({ rotation: 90 })
    const { canvas, img } = geometry(container)
    // eff 3000x4000 in 1024x768: scale = min(1024/3000, 768/4000) = 0.192 →
    // visual 576x768; the unrotated img box is 768x576.
    expect(canvas.style.width).toBe('576px')
    expect(canvas.style.height).toBe('768px')
    expect(canvas.style.display).toBe('flex')
    expect(canvas.style.alignItems).toBe('center')
    expect(canvas.style.justifyContent).toBe('center')
    expect(canvas.style.overflow).toBe('visible')
    expect(img.style.width).toBe('768px')
    expect(img.style.height).toBe('576px')
    expect(img.style.transform).toBe('rotate(90deg)')
  })

  it('actual at 90° renders the natural pixel box inside the rotated canvas', () => {
    const { container } = renderViewer({ fitMode: 'actual', rotation: 90 })
    const { canvas, img } = geometry(container)
    expect(canvas.style.width).toBe('3000px')
    expect(canvas.style.height).toBe('4000px')
    expect(img.style.width).toBe('4000px')
    expect(img.style.height).toBe('3000px')
    expect(img.style.transform).toBe('rotate(90deg)')
  })

  it('custom zoom at 90° scales the unrotated box by zoom/100', () => {
    const { container } = renderViewer({ fitMode: 'custom', customZoomPercent: 50, rotation: 90 })
    const { canvas, img } = geometry(container)
    expect(canvas.style.width).toBe('1500px')
    expect(canvas.style.height).toBe('2000px')
    expect(img.style.width).toBe('2000px')
    expect(img.style.height).toBe('1500px')
  })

  it('fit-width at 90° fills the stage width with the rotated box', () => {
    const { container } = renderViewer({ fitMode: 'fit-width', rotation: 90 })
    const { canvas, img } = geometry(container)
    // scale = 1024/3000; visual 1024 x 1365.33 → 1365; img box 1365x1024.
    expect(canvas.style.width).toBe('1024px')
    expect(canvas.style.height).toBe('1365px')
    expect(img.style.width).toBe('1365px')
    expect(img.style.height).toBe('1024px')
  })

  it('fit-height at 270° fills the stage height with the rotated box', () => {
    const { container } = renderViewer({ fitMode: 'fit-height', rotation: 270 })
    const { canvas, img } = geometry(container)
    // scale = 768/4000 = 0.192; visual 576x768; img box 768x576.
    expect(canvas.style.width).toBe('576px')
    expect(canvas.style.height).toBe('768px')
    expect(img.style.width).toBe('768px')
    expect(img.style.height).toBe('576px')
    expect(img.style.transform).toBe('rotate(270deg)')
  })

  it('180° keeps the visual orientation: no axis swap on a non-square photo', () => {
    const { container } = renderViewer({ rotation: 180 })
    const { canvas, img } = geometry(container)
    // fit-screen scale 0.256 -> visual 1024x768; at 180° the img box keeps
    // that orientation instead of being swapped into a portrait 768x1024.
    expect(canvas.style.width).toBe('1024px')
    expect(canvas.style.height).toBe('768px')
    expect(img.style.width).toBe('1024px')
    expect(img.style.height).toBe('768px')
    expect(img.style.transform).toContain('rotate(180deg)')
  })

  it('picture mode at 90° keeps the full-stage canvas and appends rotate to the pan', () => {
    const { container } = renderViewer({ rotation: 90, isPictureMode: true, picturePan: { x: 12, y: -8 } })
    const { canvas, img } = geometry(container)
    // Picture mode is edge-to-edge: the canvas keeps its 100% layout, the img
    // carries the pixel box plus translate+rotate.
    expect(canvas.getAttribute('style')).toBeNull()
    expect(img.style.width).toBe('768px')
    expect(img.style.height).toBe('576px')
    expect(img.style.transform).toBe('translate(12px, -8px) rotate(90deg)')
  })

  it('rotation 0 leaves the canvas and img layout untouched', () => {
    const { container } = renderViewer({ rotation: 0 })
    const { canvas, img } = geometry(container)
    expect(canvas.getAttribute('style')).toBeNull()
    expect(img.getAttribute('style')).toBeNull()
  })

  it('shows the quiet rotate button with active accent and tooltip when rotated', () => {
    const onRotate = vi.fn()
    const { container } = renderViewer({ rotation: 90, onRotate })
    const button = container.querySelector('.viewer-info-btn[title="Rotated 90° — click to rotate (R)"]')
    expect(button).not.toBeNull()
    expect(button?.classList.contains('viewer-info-btn-active')).toBe(true)
    fireEvent.click(button as Element)
    expect(onRotate).toHaveBeenCalledWith('cw')
  })

  it('shows the idle rotate button tooltip at rotation 0', () => {
    const onRotate = vi.fn()
    const { container } = renderViewer({ rotation: 0, onRotate })
    const button = container.querySelector('.viewer-info-btn[title="Rotate 90° (R)"]')
    expect(button).not.toBeNull()
    expect(button?.classList.contains('viewer-info-btn-active')).toBe(false)
    fireEvent.click(button as Element)
    expect(onRotate).toHaveBeenCalledWith('cw')
  })
})

describe('useViewerTransform touch tap layer', () => {
  // A controllable clock: the tap windows (350ms tap, 300ms double-tap, 260ms
  // single-tap debounce, 400ms synthetic-dblclick suppression) are all
  // performance.now() deltas, so the test drives time explicitly instead of
  // sleeping.
  function installClock() {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    return {
      advance(ms: number) {
        now += ms
        vi.advanceTimersByTime(ms)
      },
    }
  }

  function tap(
    result: ReturnType<typeof setup>['result'],
    stage: HTMLDivElement,
    options: { x?: number; y?: number; pointerId?: number; pointerType?: string; target?: Element } = {},
  ) {
    const { x = 400, y = 300, pointerId = 1, pointerType = 'touch', target } = options
    result.current.onPointerDown(
      pointer({ currentTarget: stage, clientX: x, clientY: y, pointerId, pointerType, target }),
    )
    result.current.onPointerUp(
      pointer({ currentTarget: stage, clientX: x, clientY: y, pointerId, pointerType, target }),
    )
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('fires onStageTap exactly once, 260ms after a clean single tap', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      tap(result, stage)
    })
    expect(onStageTap).not.toHaveBeenCalled()

    act(() => {
      clock.advance(259)
    })
    expect(onStageTap).not.toHaveBeenCalled()

    act(() => {
      clock.advance(1)
    })
    expect(onStageTap).toHaveBeenCalledTimes(1)
  })

  it('double-tap within 300ms toggles Fit ↔ 100%, skips onStageTap and swallows the synthetic dblclick', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      tap(result, stage, { x: 400, y: 300 })
      clock.advance(120)
      tap(result, stage, { x: 410, y: 305 })
    })
    // The second tap consumed the pair: zoom toggled, no single-tap fired.
    expect(result.current.fitMode).toBe('actual')
    expect(onStageTap).not.toHaveBeenCalled()

    // A browser that still emits a synthetic dblclick for the same gesture must
    // not toggle the zoom a second time.
    act(() => {
      result.current.onDoubleClick({ clientX: 400, clientY: 300 } as React.MouseEvent<HTMLDivElement>)
    })
    expect(result.current.fitMode).toBe('actual')

    // Past the 400ms suppression window the synthetic dblclick works again.
    act(() => {
      clock.advance(400)
      result.current.onDoubleClick({ clientX: 400, clientY: 300 } as React.MouseEvent<HTMLDivElement>)
    })
    expect(result.current.fitMode).toBe('fit-screen')
  })

  it('a second tap outside the 36px radius is a new single tap, not a double-tap', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      tap(result, stage, { x: 100, y: 100 })
      clock.advance(120)
      tap(result, stage, { x: 200, y: 100 })
    })
    expect(result.current.fitMode).toBe('fit-screen')
    act(() => {
      clock.advance(260)
    })
    expect(onStageTap).toHaveBeenCalledTimes(1)
  })

  it('a two-finger pinch never fires onStageTap', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      result.current.onPointerDown(pointer({ currentTarget: stage, pointerId: 1, clientX: 300, clientY: 300 }))
      result.current.onPointerDown(pointer({ currentTarget: stage, pointerId: 2, clientX: 400, clientY: 300 }))
      result.current.onPointerMove(pointer({ currentTarget: stage, pointerId: 2, clientX: 460, clientY: 300 }))
      result.current.onPointerUp(pointer({ currentTarget: stage, pointerId: 2, clientX: 460, clientY: 300 }))
      result.current.onPointerUp(pointer({ currentTarget: stage, pointerId: 1, clientX: 300, clientY: 300 }))
      clock.advance(400)
    })
    expect(onStageTap).not.toHaveBeenCalled()
  })

  it('a drag beyond 10px never fires onStageTap', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
      result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 430, clientY: 300 }))
      result.current.onPointerUp(pointer({ currentTarget: stage, clientX: 430, clientY: 300 }))
      clock.advance(400)
    })
    expect(onStageTap).not.toHaveBeenCalled()
  })

  it('taps inside .viewer-info-bar controls never fire onStageTap', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })
    const bar = document.createElement('div')
    bar.className = 'viewer-info-bar'
    const button = document.createElement('button')
    bar.appendChild(button)

    act(() => {
      tap(result, stage, { target: button })
      clock.advance(400)
    })
    expect(onStageTap).not.toHaveBeenCalled()
  })

  it('pointercancel drops the armed single-tap timer', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
      result.current.onPointerCancel(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
      clock.advance(400)
    })
    expect(onStageTap).not.toHaveBeenCalled()
  })

  it('mouse pointers never arm the tap timer (desktop behavior unchanged)', () => {
    vi.useFakeTimers()
    const clock = installClock()
    const onStageTap = vi.fn()
    const { result, stage } = setup({}, { onStageTap })

    act(() => {
      tap(result, stage, { pointerType: 'mouse' })
      clock.advance(400)
    })
    expect(onStageTap).not.toHaveBeenCalled()
  })

  // The gesturestart guard lives in Viewer.tsx (keyed on the stage mount) and
  // is asserted in Viewer.test.tsx; the hook harness below never mounts it.
})

describe('useViewerTransform stage mounting and stable callbacks', () => {
  it('keeps changeFitMode referentially stable across image navigation', () => {
    const { stage } = makeStage()
    const stageRef = { current: stage }
    const imageRef = { current: null }
    const renderedWidthRef = { current: 0 }
    const { result, rerender } = renderHook(
      (props: { selectedPath: string; naturalImageSize: { width: number; height: number } }) =>
        useViewerTransform({
          isPictureMode: false,
          naturalImageSize: props.naturalImageSize,
          selectedPath: props.selectedPath,
          selectedIndex: 0,
          viewerStageRef: stageRef,
          viewerImageRef: imageRef,
          renderedWidthRef,
          onNavigateNext: vi.fn(),
          onNavigatePrev: vi.fn(),
        }),
      { initialProps: { selectedPath: '/a/1.jpg', naturalImageSize: { width: 4000, height: 3000 } } },
    )
    const first = result.current.changeFitMode
    rerender({ selectedPath: '/a/2.jpg', naturalImageSize: { width: 2000, height: 1000 } })
    // Navigation must not re-create the callback memo(Toolbar) receives.
    expect(result.current.changeFitMode).toBe(first)
  })

  it('rebinds the wheel listener and stage classes when the stage remounts', () => {
    const stageRef = { current: null as HTMLDivElement | null }
    const imageRef = { current: null }
    const renderedWidthRef = { current: 0 }
    const { rerender } = renderHook(
      (props: { isStageMounted: boolean }) =>
        useViewerTransform({
          isPictureMode: false,
          naturalImageSize: { width: 4000, height: 3000 },
          selectedPath: '/a/1.jpg',
          selectedIndex: 0,
          viewerStageRef: stageRef,
          viewerImageRef: imageRef,
          renderedWidthRef,
          onNavigateNext: vi.fn(),
          onNavigatePrev: vi.fn(),
          isStageMounted: props.isStageMounted,
        }),
      { initialProps: { isStageMounted: false } },
    )
    // Unmounted stage: nothing bound.
    const mounted = makeStage({ scrollWidth: 2000 })
    act(() => {
      stageRef.current = mounted.stage
    })
    rerender({ isStageMounted: true })
    const wheelAdds = (mounted.stage.addEventListener as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => call[0] === 'wheel',
    )
    expect(wheelAdds).toHaveLength(1)
    // The pannable affordance lands on the newly mounted stage.
    expect(mounted.classes.has('viewer-stage-pannable')).toBe(true)

    // Unmount again, then remount onto a second node: the listener rebinds.
    act(() => {
      stageRef.current = null
    })
    rerender({ isStageMounted: false })
    const wheelRemoves = (mounted.stage.removeEventListener as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => call[0] === 'wheel',
    )
    expect(wheelRemoves).toHaveLength(1)
    const remounted = makeStage()
    act(() => {
      stageRef.current = remounted.stage
    })
    rerender({ isStageMounted: true })
    const wheelAdds2 = (remounted.stage.addEventListener as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => call[0] === 'wheel',
    )
    expect(wheelAdds2).toHaveLength(1)
    expect(remounted.classes.has('viewer-stage-pannable')).toBe(false)
  })

  it('picture-mode single-finger touch swipes to navigate when the image fits', () => {
    const onNavigateNext = vi.fn()
    const { result, stage } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, naturalImageSize: { width: 800, height: 600 }, onNavigateNext },
    )
    // fit-screen renders exactly inside the viewport: no overflow, so the
    // single finger swipes instead of being trapped in a dead drag-pan.
    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    result.current.onPointerMove(pointer({ currentTarget: stage, clientX: 250, clientY: 305 }))
    result.current.onPointerUp(pointer({ currentTarget: stage, clientX: 250, clientY: 305 }))
    expect(onNavigateNext).toHaveBeenCalledTimes(1)
  })

  it('picture-mode single-finger touch drags the pan when the image overflows', () => {
    const { result, stage, classes } = setup(
      { clientWidth: 800, clientHeight: 600 },
      { isPictureMode: true, naturalImageSize: { width: 4000, height: 3000 } },
    )
    act(() => {
      result.current.changeFitMode('actual')
    })
    result.current.onPointerDown(pointer({ currentTarget: stage, clientX: 400, clientY: 300 }))
    expect(classes.has('viewer-stage-dragging')).toBe(true)
  })
})
