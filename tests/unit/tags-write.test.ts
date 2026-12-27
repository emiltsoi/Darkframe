import { describe, it, expect } from 'vitest'
import { mergeTagsIntoIndex } from '../../electron/tags-write'

describe('mergeTagsIntoIndex', () => {
  it('creates an index when none exists', () => {
    const index = mergeTagsIntoIndex(null, ['photo.jpg'], ['nature'])
    expect(index).toEqual({
      version: 1,
      totalImages: 1,
      curatedTags: ['nature'],
      images: { photo: { tags: ['nature'], ext: '.jpg', sizeKb: 0 } },
    })
  })

  it('merges into an existing index, keeping other entries and curated tags', () => {
    const existing = {
      version: 1,
      curatedTags: ['nature'],
      totalImages: 1,
      images: {
        other: { tags: ['keep'], ext: '.png', sizeKb: 42 },
        photo: { tags: ['nature'], ext: '.jpg', sizeKb: 7 },
      },
    }
    const index = mergeTagsIntoIndex(existing, ['photo.jpg', 'new.webp'], ['sunset'])
    expect(index.curatedTags).toEqual(['nature', 'sunset'])
    expect(index.images.other).toEqual({ tags: ['keep'], ext: '.png', sizeKb: 42 })
    expect(index.images.photo).toEqual({ tags: ['nature', 'sunset'], ext: '.jpg', sizeKb: 7 })
    expect(index.images.new).toEqual({ tags: ['sunset'], ext: '.webp', sizeKb: 0 })
    expect(index.totalImages).toBe(3)
  })

  it('deduplicates tags and tolerates extension-less names', () => {
    const existing = { version: 1, curatedTags: [], totalImages: 1, images: { photo: { tags: ['a'], ext: '.jpg', sizeKb: 1 } } }
    const index = mergeTagsIntoIndex(existing, ['photo.jpg', 'photo'], ['a', 'b'])
    expect(index.images.photo.tags).toEqual(['a', 'b'])
  })

  it('treats a corrupt index as empty instead of throwing', () => {
    const index = mergeTagsIntoIndex({ images: 'not-an-object' }, ['x.jpg'], ['t'])
    expect(index.images.x).toEqual({ tags: ['t'], ext: '.jpg', sizeKb: 0 })
  })
})