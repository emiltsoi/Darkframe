// Pure histogram math for the Darkroom Inspector. No DOM, no Electron: every
// function here is deterministic over its inputs so the unit tests can pin the
// binning, the Rec.709 luma, the clipping threshold and the peak-scaling rule
// without a browser.

export interface HistogramData {
  /** Per-channel red bin counts, length 256. */
  r: Uint32Array
  /** Per-channel green bin counts, length 256. */
  g: Uint32Array
  /** Per-channel blue bin counts, length 256. */
  b: Uint32Array
  /** Rec.709 luma bin counts, length 256: round(0.2126r + 0.7152g + 0.0722b). */
  luma: Uint32Array
  /** Peak height used to scale the chart: interior max across r/g/b, falling
   *  back to the full 0..255 range for pure black/white images. */
  maxChannel: number
  /** Peak height used to scale the luma curve (same interior-max rule). */
  maxLuma: number
  totalPixels: number
  /** True when more than 1% of pixels sit at luma 0. */
  shadowsClipped: boolean
  /** True when more than 1% of pixels sit at luma 255. */
  highlightsClipped: boolean
}

const BINS = 256
// Strictly-greater-than threshold: exactly 1% of pixels clipped is NOT clipped.
const CLIP_FRACTION = 0.01

function emptyBins(): Uint32Array {
  return new Uint32Array(BINS)
}

function maxOf(bins: Uint32Array, from: number, to: number): number {
  let max = 0
  for (let i = from; i <= to; i++) {
    if (bins[i] > max) max = bins[i]
  }
  return max
}

// Peak scaling: the interior max (bins 1..254) so a solid black border or a
// blown-out white background — spikes pinned at the extremes — cannot crush
// the whole midtone curve down to a couple of pixels tall. Pure black/white
// images have an empty interior, so they fall back to the full range.
function peakOf(bins: Uint32Array): number {
  const interior = maxOf(bins, 1, BINS - 2)
  return interior > 0 ? interior : maxOf(bins, 0, BINS - 1)
}

export function computeHistogramFromRgba(rgba: Uint8ClampedArray): HistogramData {
  const r = emptyBins()
  const g = emptyBins()
  const b = emptyBins()
  const luma = emptyBins()
  const totalPixels = Math.floor(rgba.length / 4)
  let shadows = 0
  let highlights = 0

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const rv = rgba[i]
    const gv = rgba[i + 1]
    const bv = rgba[i + 2]
    r[rv]++
    g[gv]++
    b[bv]++
    const lv = Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv)
    luma[lv]++
    if (lv === 0) shadows++
    else if (lv === 255) highlights++
  }

  return {
    r,
    g,
    b,
    luma,
    maxChannel: Math.max(peakOf(r), peakOf(g), peakOf(b)),
    maxLuma: peakOf(luma),
    totalPixels,
    shadowsClipped: shadows > totalPixels * CLIP_FRACTION,
    highlightsClipped: highlights > totalPixels * CLIP_FRACTION,
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

// Emits an SVG area path over `width` x `height`: one point per bin, each
// plotted bin clamped to `height` so an over-scaled spike never escapes the
// chart box. With `closed` (default) the path closes along the baseline for a
// filled area; an open polyline is used for the luminance hairline stroke.
export function buildHistogramPath(
  bins: Uint32Array,
  maxVal: number,
  width: number,
  height: number,
  closed = true,
): string {
  const step = width / BINS
  const scale = maxVal > 0 ? height / maxVal : 0
  const segments: string[] = []
  for (let i = 0; i < BINS; i++) {
    const x = round2(i * step)
    // SVG y=0 is the TOP edge: empty bins sit on the baseline (y = height)
    // and peak bins reach the top (y = 0). Measuring from the top instead
    // would draw the whole chart upside down.
    const y = round2(height - Math.min(height, bins[i] * scale))
    segments.push(`L ${x} ${y}`)
  }
  if (!closed) {
    // Open polyline for the luminance hairline stroke: first point is the
    // move, the rest are line segments, no baseline closure.
    return `M ${segments[0].slice(2)} ${segments.slice(1).join(' ')}`
  }
  return `M 0 ${height} ${segments.join(' ')} L ${width} ${height} Z`
}
