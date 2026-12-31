import { describe, it, expect } from 'vitest'
import {
  MIN_SHARPEN_STRENGTH,
  MAX_SHARPEN_STRENGTH,
  DEFAULT_SHARPEN_STRENGTH,
  clampSharpenStrength,
  normalizePersistedSharpenStrength,
  buildSharpenKernelMatrix,
} from '../../src/utils/sharpen'

function kernelWeights(matrix: string): number[] {
  return matrix.split(' ').map(Number)
}

describe('sharpen utilities', () => {
  describe('constants', () => {
    it('exposes the slider domain', () => {
      expect(MIN_SHARPEN_STRENGTH).toBe(0)
      expect(MAX_SHARPEN_STRENGTH).toBe(200)
      expect(DEFAULT_SHARPEN_STRENGTH).toBe(50)
    })
  })

  describe('buildSharpenKernelMatrix', () => {
    it('returns the identity kernel at 0%', () => {
      expect(buildSharpenKernelMatrix(0)).toBe('0 0 0 0 1 0 0 0 0')
    })

    it('returns the 7509c35 kernel at the 50% default', () => {
      expect(buildSharpenKernelMatrix(50)).toBe('0 -0.5 0 -0.5 3 -0.5 0 -0.5 0')
    })

    it('returns the 100% kernel', () => {
      expect(buildSharpenKernelMatrix(100)).toBe('0 -1 0 -1 5 -1 0 -1 0')
    })

    it('returns the 200% kernel', () => {
      expect(buildSharpenKernelMatrix(200)).toBe('0 -2 0 -2 9 -2 0 -2 0')
    })

    it('formats fractional strengths to at most 4 decimals without trailing zeros', () => {
      expect(buildSharpenKernelMatrix(33)).toBe('0 -0.33 0 -0.33 2.32 -0.33 0 -0.33 0')
      expect(buildSharpenKernelMatrix(1)).toBe('0 -0.01 0 -0.01 1.04 -0.01 0 -0.01 0')
    })

    it('keeps weights summing to 1 across the whole integer range', () => {
      for (let strength = MIN_SHARPEN_STRENGTH; strength <= MAX_SHARPEN_STRENGTH; strength += 1) {
        const weights = kernelWeights(buildSharpenKernelMatrix(strength))
        expect(weights).toHaveLength(9)
        const sum = weights.reduce((total, weight) => total + weight, 0)
        expect(sum).toBeCloseTo(1, 10)
      }
    })

    it('keeps weights summing to 1 for fractional strengths', () => {
      for (const strength of [12.5, 33.5, 99.9, 150.25, 199.99]) {
        const sum = kernelWeights(buildSharpenKernelMatrix(strength)).reduce(
          (total, weight) => total + weight,
          0,
        )
        expect(sum).toBeCloseTo(1, 10)
      }
    })
  })

  describe('clampSharpenStrength', () => {
    it('passes valid integers through', () => {
      expect(clampSharpenStrength(0)).toBe(0)
      expect(clampSharpenStrength(50)).toBe(50)
      expect(clampSharpenStrength(137)).toBe(137)
      expect(clampSharpenStrength(200)).toBe(200)
    })

    it('clamps values below the minimum', () => {
      expect(clampSharpenStrength(-1)).toBe(0)
      expect(clampSharpenStrength(-100)).toBe(0)
      expect(clampSharpenStrength(-0.4)).toBe(0)
    })

    it('clamps values above the maximum', () => {
      expect(clampSharpenStrength(201)).toBe(200)
      expect(clampSharpenStrength(999)).toBe(200)
    })

    it('rounds floats to the nearest integer', () => {
      expect(clampSharpenStrength(0.4)).toBe(0)
      expect(clampSharpenStrength(0.6)).toBe(1)
      expect(clampSharpenStrength(49.6)).toBe(50)
      expect(clampSharpenStrength(199.6)).toBe(200)
    })

    it('falls back to the default for non-finite input', () => {
      expect(clampSharpenStrength(NaN)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(clampSharpenStrength(Infinity)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(clampSharpenStrength(-Infinity)).toBe(DEFAULT_SHARPEN_STRENGTH)
    })

    it('always returns an integer in [0, 200] and never -0', () => {
      for (const value of [-0, -3.2, 0, 0.5, 17.5, 200.4, NaN]) {
        const result = clampSharpenStrength(value)
        expect(Number.isInteger(result)).toBe(true)
        expect(result).toBeGreaterThanOrEqual(MIN_SHARPEN_STRENGTH)
        expect(result).toBeLessThanOrEqual(MAX_SHARPEN_STRENGTH)
        expect(Object.is(result, -0)).toBe(false)
      }
    })
  })

  describe('normalizePersistedSharpenStrength', () => {
    it('passes valid persisted integers through', () => {
      expect(normalizePersistedSharpenStrength(1)).toBe(1)
      expect(normalizePersistedSharpenStrength(50)).toBe(50)
      expect(normalizePersistedSharpenStrength(137)).toBe(137)
      expect(normalizePersistedSharpenStrength(200)).toBe(200)
    })

    it('rounds persisted floats to integers', () => {
      expect(normalizePersistedSharpenStrength(1.4)).toBe(1)
      expect(normalizePersistedSharpenStrength(49.6)).toBe(50)
      expect(normalizePersistedSharpenStrength(199.7)).toBe(200)
    })

    it('clamps persisted values above the maximum', () => {
      expect(normalizePersistedSharpenStrength(201)).toBe(200)
      expect(normalizePersistedSharpenStrength(999)).toBe(200)
    })

    it('falls back to the default for 0 and other values below 1', () => {
      // 0 is the transient "disabled" slider state and is never persisted.
      expect(normalizePersistedSharpenStrength(0)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(0.5)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(-1)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(-50)).toBe(DEFAULT_SHARPEN_STRENGTH)
    })

    it('falls back to the default for non-finite numbers', () => {
      expect(normalizePersistedSharpenStrength(NaN)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(Infinity)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(-Infinity)).toBe(DEFAULT_SHARPEN_STRENGTH)
    })

    it('falls back to the default for non-number garbage', () => {
      expect(normalizePersistedSharpenStrength('50')).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength('')).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(null)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(undefined)).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength({})).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength([])).toBe(DEFAULT_SHARPEN_STRENGTH)
      expect(normalizePersistedSharpenStrength(true)).toBe(DEFAULT_SHARPEN_STRENGTH)
    })

    it('never returns 0 or an out-of-domain value', () => {
      const garbage: unknown[] = [
        NaN,
        Infinity,
        -Infinity,
        -1,
        0,
        0.5,
        201,
        'x',
        null,
        undefined,
        {},
        true,
      ]
      for (const raw of garbage) {
        const result = normalizePersistedSharpenStrength(raw)
        expect(Number.isInteger(result)).toBe(true)
        expect(result).toBeGreaterThanOrEqual(1)
        expect(result).toBeLessThanOrEqual(MAX_SHARPEN_STRENGTH)
      }
    })
  })
})
