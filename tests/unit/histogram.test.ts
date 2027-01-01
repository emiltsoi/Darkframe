import { describe, it, expect } from 'vitest'
import { buildHistogramPath, computeHistogramFromRgba } from '../../src/utils/histogram'

function rgba(pixels: Array<[number, number, number]>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length * 4)
  pixels.forEach(([r, g, b], i) => {
    out[i * 4] = r
    out[i * 4 + 1] = g
    out[i * 4 + 2] = b
    out[i * 4 + 3] = 255
  })
  return out
}

function solid(count: number, r: number, g: number, b: number): Uint8ClampedArray {
  return rgba(Array.from({ length: count }, () => [r, g, b] as [number, number, number]))
}

describe('computeHistogramFromRgba', () => {
  it('bins pure red, green and blue into their channel spikes', () => {
    const n = 64
    const red = computeHistogramFromRgba(solid(n, 255, 0, 0))
    expect(red.r[255]).toBe(n)
    expect(red.g[0]).toBe(n)
    expect(red.b[0]).toBe(n)
    expect(red.totalPixels).toBe(n)
    expect(red.maxChannel).toBe(n)

    const green = computeHistogramFromRgba(solid(n, 0, 255, 0))
    expect(green.g[255]).toBe(n)
    expect(green.r[0]).toBe(n)

    const blue = computeHistogramFromRgba(solid(n, 0, 0, 255))
    expect(blue.b[255]).toBe(n)
    expect(blue.r[0]).toBe(n)
    expect(blue.g[0]).toBe(n)
  })

  it('computes Rec.709 luma with rounding (54 / 182 / 18 / 255 / 0)', () => {
    const n = 32
    expect(computeHistogramFromRgba(solid(n, 255, 0, 0)).luma[54]).toBe(n)
    expect(computeHistogramFromRgba(solid(n, 0, 255, 0)).luma[182]).toBe(n)
    expect(computeHistogramFromRgba(solid(n, 0, 0, 255)).luma[18]).toBe(n)
    expect(computeHistogramFromRgba(solid(n, 255, 255, 255)).luma[255]).toBe(n)
    expect(computeHistogramFromRgba(solid(n, 0, 0, 0)).luma[0]).toBe(n)
  })

  it('produces 256-length bins for every channel', () => {
    const data = computeHistogramFromRgba(solid(4, 10, 20, 30))
    expect(data.r).toHaveLength(256)
    expect(data.g).toHaveLength(256)
    expect(data.b).toHaveLength(256)
    expect(data.luma).toHaveLength(256)
  })

  it('detects clipping strictly above the 1% threshold', () => {
    // 100 pixels: exactly 1% pure black is NOT clipped, 2% is.
    const oneBlack = rgba([
      ...Array.from({ length: 99 }, () => [128, 128, 128] as [number, number, number]),
      [0, 0, 0],
    ])
    const twoBlack = rgba([
      ...Array.from({ length: 98 }, () => [128, 128, 128] as [number, number, number]),
      [0, 0, 0],
      [0, 0, 0],
    ])
    expect(computeHistogramFromRgba(oneBlack).shadowsClipped).toBe(false)
    expect(computeHistogramFromRgba(twoBlack).shadowsClipped).toBe(true)

    const oneWhite = rgba([
      ...Array.from({ length: 99 }, () => [128, 128, 128] as [number, number, number]),
      [255, 255, 255],
    ])
    const twoWhite = rgba([
      ...Array.from({ length: 98 }, () => [128, 128, 128] as [number, number, number]),
      [255, 255, 255],
      [255, 255, 255],
    ])
    expect(computeHistogramFromRgba(oneWhite).highlightsClipped).toBe(false)
    expect(computeHistogramFromRgba(twoWhite).highlightsClipped).toBe(true)
  })

  it('does not flag clipping on a well-exposed image', () => {
    const data = computeHistogramFromRgba(
      rgba([
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255],
        [128, 128, 128],
        [200, 190, 180],
      ]),
    )
    expect(data.shadowsClipped).toBe(false)
    expect(data.highlightsClipped).toBe(false)
  })

  it('scales peaks from the interior max so solid borders do not crush midtones', () => {
    // Half pure-black border, half mid-gray: the interior max is 50, not 100,
    // so the gray spike still renders at full chart height.
    const data = computeHistogramFromRgba(
      rgba([
        ...Array.from({ length: 50 }, () => [0, 0, 0] as [number, number, number]),
        ...Array.from({ length: 50 }, () => [128, 128, 128] as [number, number, number]),
      ]),
    )
    expect(data.luma[0]).toBe(50)
    expect(data.luma[128]).toBe(50)
    expect(data.maxLuma).toBe(50)
    expect(data.maxChannel).toBe(50)
  })

  it('falls back to the full range for pure black and pure white images', () => {
    const black = computeHistogramFromRgba(solid(100, 0, 0, 0))
    expect(black.maxLuma).toBe(100)
    expect(black.shadowsClipped).toBe(true)

    const white = computeHistogramFromRgba(solid(100, 255, 255, 255))
    expect(white.maxLuma).toBe(100)
    expect(white.highlightsClipped).toBe(true)
  })

  it('handles an empty pixel buffer without dividing by zero', () => {
    const data = computeHistogramFromRgba(new Uint8ClampedArray(0))
    expect(data.totalPixels).toBe(0)
    expect(data.maxChannel).toBe(0)
    expect(data.maxLuma).toBe(0)
    expect(buildHistogramPath(data.luma, data.maxLuma, 256, 80)).toContain('M 0 80')
  })
})

describe('buildHistogramPath', () => {
  it('emits a closed area path with one point per bin', () => {
    const bins = new Uint32Array(256)
    bins[0] = 10
    bins[255] = 5
    const path = buildHistogramPath(bins, 10, 256, 80)
    // Baseline start, then one point per bin: the peak bin (10/10) plots at
    // y = 0 (top) and empty bins at y = 80 (baseline), then the closure.
    expect(path.startsWith('M 0 80 L 0 0 L 1 80')).toBe(true)
    expect(path.endsWith(' L 256 80 Z')).toBe(true)
    expect(path.match(/(?:M|L) /g)).toHaveLength(258)
  })

  it('plots empty bins at the baseline and peaks at the top, clamped', () => {
    const bins = new Uint32Array(256)
    bins[100] = 1000 // 10x the peak
    bins[101] = 50 // half the peak
    const path = buildHistogramPath(bins, 100, 256, 80)
    // y measures from the TOP: the spike clamps to y = 0, half peak to y = 40,
    // and every empty bin sits on the baseline at y = 80.
    expect(path).toContain('L 100 0')
    expect(path).toContain('L 101 40')
    expect(path).toContain('L 5 80')
  })

  it('emits an open polyline when closed is false', () => {
    const bins = new Uint32Array(256)
    bins[128] = 4
    const path = buildHistogramPath(bins, 4, 256, 80, false)
    expect(path.startsWith('M 0 80')).toBe(true)
    expect(path).not.toContain('Z')
    expect(path).toContain('L 128 0')
    expect(path.match(/(?:M|L) /g)).toHaveLength(256)
  })
})
