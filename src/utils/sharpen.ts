// Sharpen strength utilities shared by the toolbar popover, the App state
// layer, and the SVG kernel writer — see docs/SHARPEN-SLIDER-DESIGN.md §2.
//
// Kernel math: for strength s in [0, 200] and a = s / 100, the 3x3
// unsharp-mask kernel is
//
//   0      -a       0
//  -a    1 + 4a    -a
//   0      -a       0
//
// whose weights always sum to 1 (1 + 4a - 4a), keeping overall luminance
// invariant across the whole 0–200% range.

export const MIN_SHARPEN_STRENGTH = 0
export const MAX_SHARPEN_STRENGTH = 200
export const DEFAULT_SHARPEN_STRENGTH = 50

/**
 * Clamps a slider value to an integer in [0, 200].
 * Non-finite input (NaN, +/-Infinity) falls back to the default strength.
 */
export function clampSharpenStrength(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SHARPEN_STRENGTH
  const clamped = Math.min(MAX_SHARPEN_STRENGTH, Math.max(MIN_SHARPEN_STRENGTH, value))
  const rounded = Math.round(clamped)
  // Normalize -0 to +0 so a formatted kernel never carries a stray sign.
  return rounded === 0 ? 0 : rounded
}

/**
 * Validates a strength read from localStorage (the persisted domain is
 * [1, 200]).
 *
 * 0 is only a transient "disabled" slider state — dragging to 0 disables
 * sharpening without committing — so a value that ever reaches storage is
 * always >= 1. Anything non-finite, below 1, or not a number at all falls
 * back to the default; values above the maximum clamp to it.
 */
export function normalizePersistedSharpenStrength(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SHARPEN_STRENGTH
  if (raw < 1) return DEFAULT_SHARPEN_STRENGTH
  return Math.min(MAX_SHARPEN_STRENGTH, Math.round(raw))
}

/**
 * Builds the SVG `kernelMatrix` attribute for a strength in [0, 200]
 * (callers pass an already-clamped value): "0 -a 0 -a (1+4a) -a 0 -a 0"
 * with a = strength / 100, each component formatted to at most 4 decimals
 * without trailing zeros.
 */
export function buildSharpenKernelMatrix(strength: number): string {
  const a = strength / 100
  const negA = formatKernelComponent(-a)
  const center = formatKernelComponent(1 + 4 * a)
  return `0 ${negA} 0 ${negA} ${center} ${negA} 0 ${negA} 0`
}

function formatKernelComponent(value: number): string {
  const trimmed = value.toFixed(4).replace(/\.?0+$/, '')
  return trimmed === '-0' ? '0' : trimmed
}
