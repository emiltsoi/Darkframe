import { describe, it, expect } from 'vitest'
import {
  stepCompareIndex,
  resolveComparePairAfterRemoval,
  computeAnchoredComparePan,
} from '../../src/utils/compare'

describe('stepCompareIndex', () => {
  it('walks forward skipping the opposite pane', () => {
    // From 0 forward, index 1 is the opposite pane — land on 2.
    expect(stepCompareIndex(0, 1, 5, 1)).toBe(2)
    // From 1 forward, 2 is free.
    expect(stepCompareIndex(1, 2, 5, 1)).toBe(3)
  })

  it('walks backward skipping the opposite pane', () => {
    // From 2 backward, index 1 is the opposite pane — land on 0.
    expect(stepCompareIndex(2, 1, 5, -1)).toBe(0)
    // From 3 backward, 2 is free.
    expect(stepCompareIndex(3, 2, 5, -1)).toBe(1)
  })

  it('never collapses onto otherIndex', () => {
    // The step immediately past current is the opposite pane; keep walking.
    expect(stepCompareIndex(1, 2, 5, 1)).toBe(3)
    expect(stepCompareIndex(3, 2, 5, -1)).toBe(1)
  })

  it('clamps cleanly at boundaries without wrapping or collapsing', () => {
    // At the top edge stepping forward has nowhere to go.
    expect(stepCompareIndex(4, 3, 5, 1)).toBe(4)
    // At the bottom edge stepping backward has nowhere to go.
    expect(stepCompareIndex(0, 1, 5, -1)).toBe(0)
    // A two-item list whose only other index is the opposite pane stays put.
    expect(stepCompareIndex(0, 1, 2, 1)).toBe(0)
    expect(stepCompareIndex(1, 0, 2, -1)).toBe(1)
  })

  it('returns the current index for an empty list', () => {
    expect(stepCompareIndex(0, 0, 0, 1)).toBe(0)
  })
})

describe('resolveComparePairAfterRemoval', () => {
  it('returns null when fewer than two images survive', () => {
    expect(resolveComparePairAfterRemoval([], 'a', 'b', 'left', 0)).toBeNull()
    expect(resolveComparePairAfterRemoval(['a'], 'a', 'b', 'left', 0)).toBeNull()
  })

  it('preserves both intact sides unchanged', () => {
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], 'a', 'b', 'left', 0),
    ).toEqual({ leftPath: 'a', rightPath: 'b' })
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], 'c', 'a', 'right', 2),
    ).toEqual({ leftPath: 'c', rightPath: 'a' })
  })

  it('fills a removed Left with the nearest distinct index to previousIndex', () => {
    // 'a' is gone; the right pane keeps 'b' at index 0. The nearest surviving
    // index to previousIndex 0 that is not index 0 is index 1 ('c').
    expect(
      resolveComparePairAfterRemoval(['b', 'c', 'd'], 'a', 'b', 'left', 0),
    ).toEqual({ leftPath: 'c', rightPath: 'b' })
  })

  it('fills a removed Right with the nearest distinct index to previousIndex', () => {
    // 'z' is gone; the left pane keeps 'a' at index 0. previousIndex 2 maps to
    // surviving index 2 ('c'), the closest distinct slot.
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], 'a', 'z', 'right', 2),
    ).toEqual({ leftPath: 'a', rightPath: 'c' })
  })

  it('fills both missing sides, preferred side first, nearest distinct each', () => {
    // Both panes point at gone paths. previousIndex 1: the preferred (left)
    // side takes index 1 ('b'); the right side then takes the nearest distinct
    // slot, index 0 ('a') on the tie with index 2.
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], 'x', 'y', 'left', 1),
    ).toEqual({ leftPath: 'b', rightPath: 'a' })
    // With the right preferred, it takes index 1 first and left takes index 0.
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], 'x', 'y', 'right', 1),
    ).toEqual({ leftPath: 'a', rightPath: 'b' })
  })

  it('treats a null side as missing and fills it', () => {
    expect(
      resolveComparePairAfterRemoval(['a', 'b', 'c'], null, 'b', 'left', 0),
    ).toEqual({ leftPath: 'a', rightPath: 'b' })
  })
})

describe('computeAnchoredComparePan', () => {
  it('places the normalized point at the cursor exactly when unclamped', () => {
    // A 2000x1000 target inside an 800x600 viewport overflows by 1200x400, so
    // the pan has ±600/±200 of room and the anchor math is exact:
    // pan = cursor - viewport/2 - (frac - 0.5) * target.
    const target = { width: 2000, height: 1000 }
    const viewport = { width: 800, height: 600 }
    // Centre point at the viewport centre → no pan.
    expect(computeAnchoredComparePan(0.5, 0.5, 400, 300, target, viewport)).toEqual({ x: 0, y: 0 })
    // Quarter-across point at (200, 300): pan.x = 200 - 400 - (0.25 - 0.5) * 2000 = 300.
    expect(computeAnchoredComparePan(0.25, 0.5, 200, 300, target, viewport)).toEqual({ x: 300, y: 0 })
    // Three-quarters down at (400, 450): pan.y = 450 - 300 - (0.75 - 0.5) * 1000 = -100.
    expect(computeAnchoredComparePan(0.5, 0.75, 400, 450, target, viewport)).toEqual({ x: 0, y: -100 })
  })

  it('clamps to the pane overflow bounds', () => {
    // A 2000x1000 target in an 800x600 viewport overflows by 1200x400, so the
    // pan is bounded to ±600 on x and ±200 on y.
    const target = { width: 2000, height: 1000 }
    const viewport = { width: 800, height: 600 }
    // A cursor far outside pushes the raw anchor well past both bounds.
    expect(computeAnchoredComparePan(0.5, 0.5, 5000, 5000, target, viewport)).toEqual({ x: 600, y: 200 })
    // The mirrored extreme clamps to the negative bounds.
    expect(computeAnchoredComparePan(0.5, 0.5, -5000, -5000, target, viewport)).toEqual({ x: -600, y: -200 })
  })

  it('clamps a corner anchor to the nearest bound', () => {
    // frac (1, 1) at the bottom-right corner of an overflowing target: the raw
    // anchor lands exactly on the negative bounds, which must be preserved.
    const target = { width: 2000, height: 1000 }
    const viewport = { width: 800, height: 600 }
    expect(computeAnchoredComparePan(1, 1, 800, 600, target, viewport)).toEqual({ x: -600, y: -200 })
  })

  it('returns zero pan when the target fits and the point is centred', () => {
    const target = { width: 400, height: 300 }
    const viewport = { width: 800, height: 600 }
    expect(computeAnchoredComparePan(0.5, 0.5, 400, 300, target, viewport)).toEqual({ x: 0, y: 0 })
  })
})