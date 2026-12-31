import { describe, it, expect } from 'vitest'
import {
  computeGridMetrics,
  computeVisibleRows,
  moveGridIndex,
  DENSITY_METRICS,
  GRID_DENSITY_ORDER,
  GRID_GAP,
  TILE_TEXT_HEIGHT,
  type GridDensity,
} from '../../src/utils/grid'

const densities: GridDensity[] = ['small', 'medium', 'large']

describe('computeGridMetrics', () => {
  it('computes column counts across narrow and wide viewports for every density', () => {
    // Narrow (300px): two small columns fit (2 * 148 - 8 = 288 <= 300),
    // medium and large collapse to the single-column floor.
    expect(computeGridMetrics(300, 'small', 10).columns).toBe(2)
    expect(computeGridMetrics(300, 'medium', 10).columns).toBe(1)
    expect(computeGridMetrics(300, 'large', 10).columns).toBe(1)
    // Wide (2000px): floor((2000 + 8) / (minTile + 8)).
    expect(computeGridMetrics(2000, 'small', 10).columns).toBe(13) // 2008 / 148 = 13.56
    expect(computeGridMetrics(2000, 'medium', 10).columns).toBe(10) // 2008 / 198 = 10.14
    expect(computeGridMetrics(2000, 'large', 10).columns).toBe(7) // 2008 / 268 = 7.49
  })

  it('never drops below one column, even on tiny viewports', () => {
    for (const density of densities) {
      expect(computeGridMetrics(0, density, 50).columns).toBe(1)
      expect(computeGridMetrics(40, density, 50).columns).toBe(1)
      expect(computeGridMetrics(139, density, 50).columns).toBe(1)
    }
  })

  it('derives rowHeight, rowStep and rowCount per density', () => {
    expect(GRID_GAP).toBe(8)
    expect(GRID_DENSITY_ORDER).toEqual(['small', 'medium', 'large'])
    for (const density of densities) {
      const { thumbHeight } = DENSITY_METRICS[density]
      const metrics = computeGridMetrics(1000, density, 25)
      // The text column keeps tiles a constant height regardless of tags.
      expect(metrics.rowHeight).toBe(thumbHeight + TILE_TEXT_HEIGHT)
      expect(metrics.rowStep).toBe(metrics.rowHeight + GRID_GAP)
      expect(metrics.rowCount).toBe(Math.ceil(25 / metrics.columns))
    }
    // Doc table: 105/143/195 thumbnail boxes -> 123/161/213 row heights.
    expect(computeGridMetrics(1000, 'small', 1).rowHeight).toBe(123)
    expect(computeGridMetrics(1000, 'medium', 1).rowHeight).toBe(161)
    expect(computeGridMetrics(1000, 'large', 1).rowHeight).toBe(213)
    expect(computeGridMetrics(1000, 'small', 1).rowStep).toBe(131)
    expect(computeGridMetrics(1000, 'medium', 1).rowStep).toBe(169)
    expect(computeGridMetrics(1000, 'large', 1).rowStep).toBe(221)
  })

  it('reports zero rows for an empty list', () => {
    expect(computeGridMetrics(1000, 'medium', 0).rowCount).toBe(0)
  })
})

describe('computeVisibleRows', () => {
  const rowStep = 169 // medium: 143 thumbnail + 18 text + 8 gap

  it('handles top, mid-scroll and bottom clamping', () => {
    // Top: ceil(500 / 169) = 3 visible rows + 2 overscan.
    expect(computeVisibleRows(0, 500, rowStep, 100)).toEqual({ startRow: 0, endRow: 5 })
    // Mid: first = floor(1000/169) = 5, last = ceil(1500/169) = 9, +/- 2.
    expect(computeVisibleRows(1000, 500, rowStep, 100)).toEqual({ startRow: 3, endRow: 11 })
    // Bottom: content height 40 * 169 - 8 = 6752, max scrollTop 6252.
    // first = floor(6252/169) = 36, last = ceil(6752/169) = 40 -> {34, 40}.
    expect(computeVisibleRows(6252, 500, rowStep, 40)).toEqual({ startRow: 34, endRow: 40 })
    // Past-the-end scroll positions clamp instead of running away.
    expect(computeVisibleRows(100000, 500, rowStep, 40)).toEqual({ startRow: 40, endRow: 40 })
  })

  it('returns the empty window for an empty list', () => {
    expect(computeVisibleRows(0, 500, rowStep, 0)).toEqual({ startRow: 0, endRow: 0 })
    expect(computeVisibleRows(1200, 500, rowStep, 0)).toEqual({ startRow: 0, endRow: 0 })
  })

  it('still renders the overscan window before the viewport has a height', () => {
    // The one-frame state before the ResizeObserver reports dimensions.
    expect(computeVisibleRows(0, 0, rowStep, 10)).toEqual({ startRow: 0, endRow: 2 })
  })

  it('honours a custom overscan and negative scroll positions', () => {
    expect(computeVisibleRows(1000, 500, rowStep, 100, 0)).toEqual({ startRow: 5, endRow: 9 })
    expect(computeVisibleRows(0, 500, rowStep, 100, 5)).toEqual({ startRow: 0, endRow: 8 })
    expect(computeVisibleRows(-500, 500, rowStep, 100)).toEqual({ startRow: 0, endRow: 5 })
  })
})

describe('moveGridIndex', () => {
  it('clamps left/right within the list', () => {
    expect(moveGridIndex(0, 25, 5, 'left')).toBe(0)
    expect(moveGridIndex(3, 25, 5, 'left')).toBe(2)
    expect(moveGridIndex(24, 25, 5, 'right')).toBe(24)
    expect(moveGridIndex(23, 25, 5, 'right')).toBe(24)
  })

  it('moves up/down by whole columns', () => {
    expect(moveGridIndex(2, 25, 5, 'up')).toBe(0)
    expect(moveGridIndex(7, 25, 5, 'up')).toBe(2)
    expect(moveGridIndex(7, 25, 5, 'down')).toBe(12)
    expect(moveGridIndex(24, 25, 5, 'down')).toBe(24)
  })

  it('jumps whole pages, defaulting pageRows to 1', () => {
    expect(moveGridIndex(12, 25, 5, 'page-down', 2)).toBe(22)
    expect(moveGridIndex(22, 25, 5, 'page-down', 2)).toBe(24)
    expect(moveGridIndex(12, 25, 5, 'page-up', 2)).toBe(2)
    expect(moveGridIndex(2, 25, 5, 'page-up', 2)).toBe(0)
    expect(moveGridIndex(12, 25, 5, 'page-down')).toBe(17)
    expect(moveGridIndex(12, 25, 5, 'page-up')).toBe(7)
  })

  it('jumps to the ends', () => {
    expect(moveGridIndex(10, 25, 5, 'home')).toBe(0)
    expect(moveGridIndex(10, 25, 5, 'end')).toBe(24)
  })

  it('clamps a ragged last row down-move to the final item', () => {
    // 12 items in 5 columns: the last row holds only 2 (indices 10-11).
    // Down from index 8 (row 1, col 3) would land past the ragged row.
    expect(moveGridIndex(8, 12, 5, 'down')).toBe(11)
    // Down from the last row itself stays put.
    expect(moveGridIndex(11, 12, 5, 'down')).toBe(11)
    // Up from the ragged row lands on a real index.
    expect(moveGridIndex(10, 12, 5, 'up')).toBe(5)
  })

  it('handles single-column grids and empty lists', () => {
    expect(moveGridIndex(1, 5, 1, 'down')).toBe(2)
    expect(moveGridIndex(3, 5, 1, 'up')).toBe(2)
    expect(moveGridIndex(0, 0, 5, 'down')).toBe(0)
    expect(moveGridIndex(0, 0, 5, 'end')).toBe(0)
    expect(moveGridIndex(0, 0, 5, 'page-down', 3)).toBe(0)
  })
})