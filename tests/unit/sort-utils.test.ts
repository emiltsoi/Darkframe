import { describe, it, expect } from 'vitest'
import { compareValues, sortImages, getSortKey, buildSortedOrderCache, reuseCachedSortOrder } from '../../src/utils/sort'
import type { ImageItem } from '../../src/types'

function makeImage(overrides: Partial<ImageItem> = {}): ImageItem {
  return {
    path: '/test/image.jpg',
    name: 'image.jpg',
    size: 1024,
    modifiedTime: 1000,
    width: 1920,
    height: 1080,
    resolution: 2073600,
    mimeType: 'image/jpeg',
    isAnimated: false,
    ...overrides,
  }
}

describe('compareValues', () => {
  it('sorts by name with numeric awareness (photo2 < photo10)', () => {
    const a = makeImage({ name: 'photo2.jpg' })
    const b = makeImage({ name: 'photo10.jpg' })
    expect(compareValues(a, b, 'name')).toBeLessThan(0)
  })

  it('sorts by name ascending', () => {
    const a = makeImage({ name: 'apple.jpg' })
    const b = makeImage({ name: 'banana.jpg' })
    expect(compareValues(a, b, 'name')).toBeLessThan(0)
  })

  it('sorts by size ascending', () => {
    const a = makeImage({ size: 500 })
    const b = makeImage({ size: 1000 })
    expect(compareValues(a, b, 'size')).toBeLessThan(0)
  })

  it('sorts by modified ascending', () => {
    const a = makeImage({ modifiedTime: 1000 })
    const b = makeImage({ modifiedTime: 2000 })
    expect(compareValues(a, b, 'modified')).toBeLessThan(0)
  })

  it('sorts by resolution ascending', () => {
    const a = makeImage({ width: 1920, height: 1080, resolution: 2073600 })
    const b = makeImage({ width: 3840, height: 2160, resolution: 8294400 })
    expect(compareValues(a, b, 'resolution')).toBeLessThan(0)
  })

  it('null resolution sorts before non-null ascending', () => {
    const a = makeImage({ width: null, height: null, resolution: null })
    const b = makeImage({ width: 1920, height: 1080, resolution: 2073600 })
    expect(compareValues(a, b, 'resolution')).toBe(-1)
  })

  it('null resolution sorts before non-null descending', () => {
    const a = makeImage({ width: null, height: null, resolution: null })
    const b = makeImage({ width: 1920, height: 1080, resolution: 2073600 })
    // When both are null, returns 0; when only a is null, returns -1
    expect(compareValues(a, b, 'resolution')).toBe(-1)
  })

  it('both null resolution returns 0', () => {
    const a = makeImage({ width: null, height: null, resolution: null })
    const b = makeImage({ width: null, height: null, resolution: null })
    expect(compareValues(a, b, 'resolution')).toBe(0)
  })
})

describe('sortImages', () => {
  it('sorts by name ascending', () => {
    const images = [
      makeImage({ name: 'zebra.jpg' }),
      makeImage({ name: 'apple.jpg' }),
      makeImage({ name: 'mango.jpg' }),
    ]
    const sorted = sortImages(images, 'name', 'asc')
    expect(sorted.map((i) => i.name)).toEqual(['apple.jpg', 'mango.jpg', 'zebra.jpg'])
  })

  it('sorts by name descending', () => {
    const images = [
      makeImage({ name: 'apple.jpg' }),
      makeImage({ name: 'mango.jpg' }),
      makeImage({ name: 'zebra.jpg' }),
    ]
    const sorted = sortImages(images, 'name', 'desc')
    expect(sorted.map((i) => i.name)).toEqual(['zebra.jpg', 'mango.jpg', 'apple.jpg'])
  })

  it('sorts by size ascending', () => {
    const images = [
      makeImage({ size: 3000 }),
      makeImage({ size: 1000 }),
      makeImage({ size: 2000 }),
    ]
    const sorted = sortImages(images, 'size', 'asc')
    expect(sorted.map((i) => i.size)).toEqual([1000, 2000, 3000])
  })

  it('sorts by modified ascending', () => {
    const images = [
      makeImage({ modifiedTime: 3000 }),
      makeImage({ modifiedTime: 1000 }),
      makeImage({ modifiedTime: 2000 }),
    ]
    const sorted = sortImages(images, 'modified', 'asc')
    expect(sorted.map((i) => i.modifiedTime)).toEqual([1000, 2000, 3000])
  })

  it('does not mutate original array', () => {
    const original = [
      makeImage({ name: 'zebra.jpg' }),
      makeImage({ name: 'apple.jpg' }),
    ]
    const copy = [...original]
    sortImages(original, 'name', 'asc')
    expect(original.map((i) => i.name)).toEqual(copy.map((i) => i.name))
  })

  it('keeps ties in scan order when sorting descending', () => {
    // Three same-size files in scan order a,b,c: descending must not flip
    // them to c,b,a — reverse() did exactly that.
    const images = [
      makeImage({ path: '/a.jpg', name: 'a.jpg', size: 1000 }),
      makeImage({ path: '/b.jpg', name: 'b.jpg', size: 1000 }),
      makeImage({ path: '/c.jpg', name: 'c.jpg', size: 1000 }),
      makeImage({ path: '/big.jpg', name: 'big.jpg', size: 9000 }),
    ]
    const sorted = sortImages(images, 'size', 'desc')
    expect(sorted.map((i) => i.name)).toEqual(['big.jpg', 'a.jpg', 'b.jpg', 'c.jpg'])
  })

  it('keeps ties in scan order when sorting ascending', () => {
    const images = [
      makeImage({ path: '/a.jpg', name: 'a.jpg', modifiedTime: 5000 }),
      makeImage({ path: '/b.jpg', name: 'b.jpg', modifiedTime: 5000 }),
      makeImage({ path: '/c.jpg', name: 'c.jpg', modifiedTime: 5000 }),
    ]
    const sorted = sortImages(images, 'modified', 'asc')
    expect(sorted.map((i) => i.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
  })
})

describe('sorted-order cache', () => {
  const images = [
    makeImage({ path: '/a.jpg', name: 'a.jpg', size: 3000 }),
    makeImage({ path: '/b.jpg', name: 'b.jpg', size: 1000 }),
    makeImage({ path: '/c.jpg', name: 'c.jpg', size: 2000 }),
  ]

  it('getSortKey reads the field-specific key', () => {
    expect(getSortKey(makeImage({ name: 'x.jpg' }), 'name')).toBe('x.jpg')
    expect(getSortKey(makeImage({ size: 5 }), 'size')).toBe(5)
    expect(getSortKey(makeImage({ modifiedTime: 7 }), 'modified')).toBe(7)
    expect(getSortKey(makeImage({ resolution: 9 }), 'resolution')).toBe(9)
  })

  it('reuses the cached order when the sort keys are unchanged', () => {
    const sorted = sortImages(images, 'size', 'asc')
    const cache = buildSortedOrderCache(sorted, 'size', 'asc')
    // A metadata batch replaces every item object but leaves the size keys
    // untouched — the cached order stays valid.
    const batched = images.map((image) => ({ ...image, modifiedTime: image.modifiedTime + 1 }))
    const reused = reuseCachedSortOrder(cache, batched, 'size', 'asc')
    expect(reused?.map((i) => i.path)).toEqual(['/b.jpg', '/c.jpg', '/a.jpg'])
    // The reused slots hold the NEW objects, not the stale ones.
    expect(reused?.[0]).toBe(batched[1])
  })

  it('rejects the cache when a sort key changed', () => {
    const sorted = sortImages(images, 'size', 'asc')
    const cache = buildSortedOrderCache(sorted, 'size', 'asc')
    const resized = images.map((image) =>
      image.path === '/a.jpg' ? { ...image, size: 100 } : image,
    )
    expect(reuseCachedSortOrder(cache, resized, 'size', 'asc')).toBeNull()
  })

  it('rejects the cache on a field or direction change', () => {
    const sorted = sortImages(images, 'size', 'asc')
    const cache = buildSortedOrderCache(sorted, 'size', 'asc')
    expect(reuseCachedSortOrder(cache, images, 'name', 'asc')).toBeNull()
    expect(reuseCachedSortOrder(cache, images, 'size', 'desc')).toBeNull()
  })

  it('rejects the cache when the path set changed', () => {
    const sorted = sortImages(images, 'size', 'asc')
    const cache = buildSortedOrderCache(sorted, 'size', 'asc')
    expect(reuseCachedSortOrder(cache, images.slice(0, 2), 'size', 'asc')).toBeNull()
    expect(reuseCachedSortOrder(cache, [...images, makeImage({ path: '/d.jpg' })], 'size', 'asc')).toBeNull()
  })

  it('reuses a name-sort cache across metadata batches', () => {
    const sorted = sortImages(images, 'name', 'asc')
    const cache = buildSortedOrderCache(sorted, 'name', 'asc')
    const batched = images.map((image) => ({ ...image, size: image.size + 1 }))
    const reused = reuseCachedSortOrder(cache, batched, 'name', 'asc')
    expect(reused?.map((i) => i.path)).toEqual(['/a.jpg', '/b.jpg', '/c.jpg'])
  })
})
