import { getClampedPicturePan } from './zoom'

// Pure compare-mode logic (docs/COMPARE-MODE-DESIGN.md section 3). Everything
// here is side-effect free and unit-tested: navigation stepping, pair
// reconciliation after a removal, and the anchored-pan math the synchronized
// zoom/pan gestures share.

export type CompareSide = 'left' | 'right'
export type CompareFitMode = 'fit-screen' | 'actual' | 'custom'

export interface ComparePaneTransform {
  fitMode: CompareFitMode
  zoomPercent: number
  pan: { x: number; y: number }
}

export const COMPARE_ZOOM_MIN = 10
export const COMPARE_ZOOM_MAX = 800

// Walk from currentIndex + delta in the delta direction, skipping otherIndex.
// If no valid index exists in that direction within [0, itemCount - 1], the
// current index is returned unchanged — the walk never collapses onto
// otherIndex and never wraps.
export function stepCompareIndex(
  currentIndex: number,
  otherIndex: number,
  itemCount: number,
  delta: 1 | -1,
): number {
  if (itemCount <= 0) {
    return currentIndex
  }
  let index = currentIndex + delta
  while (index >= 0 && index < itemCount) {
    if (index !== otherIndex) {
      return index
    }
    index += delta
  }
  return currentIndex
}

// The nearest surviving index to previousIndex that is not in `excluded`.
// Ties break toward the lower index so the choice is deterministic.
function nearestDistinctIndex(
  filteredPaths: string[],
  previousIndex: number,
  excluded: ReadonlySet<number>,
): number {
  let best = -1
  let bestDistance = Infinity
  for (let index = 0; index < filteredPaths.length; index += 1) {
    if (excluded.has(index)) {
      continue
    }
    const distance = Math.abs(index - previousIndex)
    if (distance < bestDistance || (distance === bestDistance && (best === -1 || index < best))) {
      best = index
      bestDistance = distance
    }
  }
  return best
}

// Reconcile the compare pair after the folder's filtered list changed (a
// removal, a filter, a watcher refresh). Returns null when fewer than 2
// images survive; otherwise keeps whichever side still points at a surviving
// path and fills a missing side with the nearest distinct index to
// previousIndex. The preferred side is filled first when both are missing, so
// the pane the user was working in lands on the closest replacement.
export function resolveComparePairAfterRemoval(
  filteredPaths: string[],
  leftPath: string | null,
  rightPath: string | null,
  preferredSide: CompareSide,
  previousIndex: number,
): { leftPath: string; rightPath: string } | null {
  if (filteredPaths.length < 2) {
    return null
  }

  const leftIndex = leftPath !== null ? filteredPaths.indexOf(leftPath) : -1
  const rightIndex = rightPath !== null ? filteredPaths.indexOf(rightPath) : -1

  let nextLeft = leftIndex >= 0 ? (leftPath as string) : null
  let nextRight = rightIndex >= 0 ? (rightPath as string) : null

  const excluded = new Set<number>()
  if (leftIndex >= 0) excluded.add(leftIndex)
  if (rightIndex >= 0) excluded.add(rightIndex)

  const fillOrder: CompareSide[] = preferredSide === 'left' ? ['left', 'right'] : ['right', 'left']
  for (const side of fillOrder) {
    if (side === 'left' && nextLeft !== null) continue
    if (side === 'right' && nextRight !== null) continue
    const index = nearestDistinctIndex(filteredPaths, previousIndex, excluded)
    if (index < 0) {
      // Can only happen when the surviving list has no distinct slot left,
      // which the length >= 2 guard above already excludes.
      return null
    }
    excluded.add(index)
    if (side === 'left') {
      nextLeft = filteredPaths[index]
    } else {
      nextRight = filteredPaths[index]
    }
  }

  if (nextLeft === null || nextRight === null) {
    return null
  }
  return { leftPath: nextLeft, rightPath: nextRight }
}

// The clamped center-relative pan that places the normalized image point
// (fracX, fracY) at (cursorX, cursorY) inside a pane of the given viewport,
// with the image rendered at targetSize. Same anchor contract the viewer's
// picture mode honors: pan = cursor - viewport/2 - (frac - 0.5) * target,
// clamped to the pane's overflow bounds.
export function computeAnchoredComparePan(
  fracX: number,
  fracY: number,
  cursorX: number,
  cursorY: number,
  targetSize: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const target = {
    x: cursorX - viewport.width / 2 - (fracX - 0.5) * targetSize.width,
    y: cursorY - viewport.height / 2 - (fracY - 0.5) * targetSize.height,
  }
  return getClampedPicturePan(target, targetSize, viewport)
}