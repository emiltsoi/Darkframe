// Pure geometry for the contact-sheet grid (docs/DARKFRAME-GRID-VIEW-DESIGN.md
// §3.4). No DOM, no React: every function is deterministic so the unit tests
// can pin the virtualization contract exactly.

export type GridDensity = 'small' | 'medium' | 'large'

/**
 * Gap between tiles, in pixels. The CSS (.grid-window gap) must use the same
 * value — the virtualization math below assumes it.
 */
export const GRID_GAP = 8

/**
 * Height of the text column under the image well (the one-line filename row),
 * in pixels. The CSS must match: .grid-tile column gap 2px + .grid-tile-name
 * 16px line = 18px. Tiles keep this constant height whether or not they carry
 * tags — tag chips overlay the bottom of the image well instead of growing the
 * row — so row geometry never depends on tag presence.
 */
export const TILE_TEXT_HEIGHT = 18

interface DensityMetrics {
  /** Target minimum tile width. */
  minTile: number
  /** Thumbnail box height (4:3 aspect of minTile). */
  thumbHeight: number
}

/** Density table from the design doc §3.2. */
export const DENSITY_METRICS: Record<GridDensity, DensityMetrics> = {
  small: { minTile: 140, thumbHeight: 105 },
  medium: { minTile: 190, thumbHeight: 143 },
  large: { minTile: 260, thumbHeight: 195 },
}

/** Small -> medium -> large; Ctrl+wheel and the segmented toggle step along it. */
export const GRID_DENSITY_ORDER: readonly GridDensity[] = ['small', 'medium', 'large']

export interface GridMetrics {
  columns: number
  rowHeight: number
  rowStep: number
  rowCount: number
}

export interface GridVisibleRows {
  startRow: number
  endRow: number // exclusive
}

/**
 * Column count, row geometry and row count for a container width.
 *
 * columns = max(1, floor((width + GRID_GAP) / (minTile + GRID_GAP))) — the
 * classic "how many minTile+gap tracks fit" formula, floored and never below
 * one column so even a collapsed window still renders something usable.
 * rowHeight = thumbnail box height + the fixed text column; rowStep adds the
 * gap back so consecutive rows never collide.
 */
export function computeGridMetrics(
  containerWidth: number,
  density: GridDensity,
  itemCount: number,
): GridMetrics {
  const { minTile, thumbHeight } = DENSITY_METRICS[density]
  const columns = Math.max(1, Math.floor((containerWidth + GRID_GAP) / (minTile + GRID_GAP)))
  const rowHeight = thumbHeight + TILE_TEXT_HEIGHT
  const rowStep = rowHeight + GRID_GAP
  const rowCount = itemCount > 0 ? Math.ceil(itemCount / columns) : 0
  return { columns, rowHeight, rowStep, rowCount }
}

/**
 * Visible row window for a scroll position, with `overscanRows` extra rows
 * above and below the viewport so fast scrolling never shows bare gaps.
 * An empty list (or degenerate geometry) yields the empty window {0, 0}.
 * A zero-height viewport still renders the overscan window — that is the
 * one-frame state before the ResizeObserver reports real dimensions.
 */
export function computeVisibleRows(
  scrollTop: number,
  viewportHeight: number,
  rowStep: number,
  rowCount: number,
  overscanRows = 2,
): GridVisibleRows {
  if (rowCount <= 0 || rowStep <= 0) {
    return { startRow: 0, endRow: 0 }
  }
  const top = Math.max(0, scrollTop)
  const firstRow = Math.floor(top / rowStep)
  const lastRow = Math.ceil((top + Math.max(0, viewportHeight)) / rowStep)
  const startRow = Math.min(rowCount, Math.max(0, firstRow - overscanRows))
  const endRow = Math.min(rowCount, lastRow + overscanRows)
  return { startRow, endRow }
}

export type GridMoveDirection =
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'page-up'
  | 'page-down'
  | 'home'
  | 'end'

/**
 * 2D keyboard navigation over the grid. left/right clamp within
 * [0, itemCount - 1]; up/down move by whole columns; page-up/page-down move
 * by `pageRows` (default 1) whole pages of rows; home/end jump to the ends.
 *
 * Ragged last row: a down-move whose target index lands past the last row's
 * actual length clamps to itemCount - 1, exactly like the doc's example
 * (down from col 3 when the last row holds only 2 items).
 */
export function moveGridIndex(
  currentIndex: number,
  itemCount: number,
  columns: number,
  direction: GridMoveDirection,
  pageRows?: number,
): number {
  if (itemCount <= 0) {
    return 0
  }
  const cols = Math.max(1, columns)
  const last = itemCount - 1
  const clamp = (value: number): number => Math.min(Math.max(value, 0), last)
  switch (direction) {
    case 'left':
      return clamp(currentIndex - 1)
    case 'right':
      return clamp(currentIndex + 1)
    case 'up':
      return clamp(currentIndex - cols)
    case 'down':
      return clamp(currentIndex + cols)
    case 'page-up':
      return clamp(currentIndex - Math.max(1, pageRows ?? 1) * cols)
    case 'page-down':
      return clamp(currentIndex + Math.max(1, pageRows ?? 1) * cols)
    case 'home':
      return 0
    case 'end':
      return last
  }
}