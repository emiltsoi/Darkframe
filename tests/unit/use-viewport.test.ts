import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useViewport } from '../../src/hooks/useViewport'

type Listener = (event: { matches: boolean; media: string }) => void

const MOBILE = '(max-width: 768px)'
const TOUCH = '(pointer: coarse)'
const PORTRAIT = '(orientation: portrait)'

// A controllable MediaQueryList stand-in: happy-dom answers every query with
// matches:false and never fires change, so the hook's live posture flips have
// to be driven explicitly.
function installMatchMedia(initial: Record<string, boolean> = {}, legacy = false) {
  const state: Record<string, boolean> = { ...initial }
  const listeners = new Map<string, Set<Listener>>()

  const matchMedia = (query: string): MediaQueryList => {
    if (!listeners.has(query)) {
      listeners.set(query, new Set())
    }
    const set = listeners.get(query) as Set<Listener>
    const mql = {
      media: query,
      get matches() {
        return state[query] ?? false
      },
      addListener: (fn: Listener) => set.add(fn),
      removeListener: (fn: Listener) => set.delete(fn),
      onchange: null,
      dispatchEvent: () => true,
    }
    if (!legacy) {
      Object.assign(mql, {
        addEventListener: (_type: string, fn: Listener) => set.add(fn),
        removeEventListener: (_type: string, fn: Listener) => set.delete(fn),
      })
    }
    return mql as unknown as MediaQueryList
  }

  const original = window.matchMedia
  Object.defineProperty(window, 'matchMedia', { value: matchMedia, configurable: true, writable: true })

  return {
    set(query: string, matches: boolean) {
      state[query] = matches
      for (const fn of Array.from(listeners.get(query) ?? [])) {
        fn({ matches, media: query })
      }
    },
    listenerCount(query: string) {
      return listeners.get(query)?.size ?? 0
    },
    restore() {
      Object.defineProperty(window, 'matchMedia', {
        value: original,
        configurable: true,
        writable: true,
      })
    },
  }
}

describe('useViewport', () => {
  let media: ReturnType<typeof installMatchMedia> | null = null

  afterEach(() => {
    media?.restore()
    media = null
  })

  it('defaults every posture to false when matchMedia is absent', () => {
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true, writable: true })
    const { result } = renderHook(() => useViewport())
    expect(result.current).toEqual({ isMobile: false, isTouch: false, isPortrait: false })
  })

  it('reads the initial posture from the three media queries', () => {
    media = installMatchMedia({ [MOBILE]: true, [TOUCH]: true, [PORTRAIT]: false })
    const { result } = renderHook(() => useViewport())
    expect(result.current).toEqual({ isMobile: true, isTouch: true, isPortrait: false })
  })

  it('flips posture on matchMedia change events (folded → unfolded)', () => {
    media = installMatchMedia({ [MOBILE]: true, [TOUCH]: true, [PORTRAIT]: true })
    const { result } = renderHook(() => useViewport())
    expect(result.current).toEqual({ isMobile: true, isTouch: true, isPortrait: true })

    // Unfold: the cover-screen width query stops matching.
    act(() => {
      media?.set(MOBILE, false)
    })
    expect(result.current.isMobile).toBe(false)
    expect(result.current.isTouch).toBe(true)

    // Rotate to landscape.
    act(() => {
      media?.set(PORTRAIT, false)
    })
    expect(result.current).toEqual({ isMobile: false, isTouch: true, isPortrait: false })
  })

  it('subscribes to all three queries once and unsubscribes on unmount', () => {
    media = installMatchMedia()
    const { unmount } = renderHook(() => useViewport())
    expect(media.listenerCount(MOBILE)).toBe(1)
    expect(media.listenerCount(TOUCH)).toBe(1)
    expect(media.listenerCount(PORTRAIT)).toBe(1)

    unmount()
    expect(media.listenerCount(MOBILE)).toBe(0)
    expect(media.listenerCount(TOUCH)).toBe(0)
    expect(media.listenerCount(PORTRAIT)).toBe(0)
  })

  it('falls back to the legacy addListener path on old iOS Safari', () => {
    media = installMatchMedia({ [MOBILE]: true }, true)
    const { result } = renderHook(() => useViewport())
    expect(result.current.isMobile).toBe(true)

    act(() => {
      media?.set(MOBILE, false)
    })
    expect(result.current.isMobile).toBe(false)
  })
})