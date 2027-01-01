import { describe, it, expect } from 'vitest'
import {
  rotateClockwise,
  rotateCounterClockwise,
  getEffectiveDimensions,
  type RotationDegrees,
} from '../../src/utils/rotation'

const ALL_ANGLES: RotationDegrees[] = [0, 90, 180, 270]

describe('rotateClockwise', () => {
  it('walks 0 -> 90 -> 180 -> 270 -> 0', () => {
    expect(rotateClockwise(0)).toBe(90)
    expect(rotateClockwise(90)).toBe(180)
    expect(rotateClockwise(180)).toBe(270)
    expect(rotateClockwise(270)).toBe(0)
  })

  it('stays within the rotation domain for every angle', () => {
    for (const deg of ALL_ANGLES) {
      expect(ALL_ANGLES).toContain(rotateClockwise(deg))
    }
  })
})

describe('rotateCounterClockwise', () => {
  it('walks 0 <- 90 <- 180 <- 270 <- 0', () => {
    expect(rotateCounterClockwise(90)).toBe(0)
    expect(rotateCounterClockwise(180)).toBe(90)
    expect(rotateCounterClockwise(270)).toBe(180)
    expect(rotateCounterClockwise(0)).toBe(270)
  })

  it('is the exact inverse of clockwise for every angle', () => {
    for (const deg of ALL_ANGLES) {
      expect(rotateCounterClockwise(rotateClockwise(deg))).toBe(deg)
      expect(rotateClockwise(rotateCounterClockwise(deg))).toBe(deg)
    }
  })
})

describe('getEffectiveDimensions', () => {
  it('returns the size as-is at 0 and 180', () => {
    expect(getEffectiveDimensions({ width: 4000, height: 3000 }, 0)).toEqual({
      width: 4000,
      height: 3000,
    })
    expect(getEffectiveDimensions({ width: 4000, height: 3000 }, 180)).toEqual({
      width: 4000,
      height: 3000,
    })
  })

  it('swaps width and height at 90 and 270', () => {
    expect(getEffectiveDimensions({ width: 4000, height: 3000 }, 90)).toEqual({
      width: 3000,
      height: 4000,
    })
    expect(getEffectiveDimensions({ width: 4000, height: 3000 }, 270)).toEqual({
      width: 3000,
      height: 4000,
    })
  })

  it('handles portrait and square sources at every angle', () => {
    expect(getEffectiveDimensions({ width: 3000, height: 4000 }, 90)).toEqual({
      width: 4000,
      height: 3000,
    })
    expect(getEffectiveDimensions({ width: 1000, height: 1000 }, 270)).toEqual({
      width: 1000,
      height: 1000,
    })
  })
})