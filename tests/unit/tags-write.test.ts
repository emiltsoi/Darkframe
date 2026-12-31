import { describe, it, expect } from 'vitest'
import { mergeTagsIntoIndex, renameTagEntryInIndex, updateTagsInIndex } from '../../electron/tags-write'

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

describe('updateTagsInIndex', () => {
  it('adds tags to new and existing entries and curates the new tags', () => {
    const existing = {
      version: 1,
      curatedTags: ['nature'],
      totalImages: 1,
      images: { photo: { tags: ['nature'], ext: '.jpg', sizeKb: 7 } },
    }
    const index = updateTagsInIndex(existing, { names: ['photo.jpg', 'new.webp'], add: [' sunset ', 'sunset', ''] })
    expect(index.images.photo.tags).toEqual(['nature', 'sunset'])
    expect(index.images.new).toEqual({ tags: ['sunset'], ext: '.webp', sizeKb: 0 })
    expect(index.curatedTags).toEqual(['nature', 'sunset'])
    expect(index.totalImages).toBe(2)
  })

  it('removes tags and deletes entries whose tags become empty', () => {
    const existing = {
      version: 1,
      curatedTags: ['alpha', 'beta'],
      totalImages: 2,
      images: {
        one: { tags: ['alpha', 'beta'], ext: '.jpg', sizeKb: 3 },
        two: { tags: ['beta'], ext: '.png', sizeKb: 4 },
      },
    }
    const index = updateTagsInIndex(existing, { names: ['one.jpg', 'two.png'], remove: ['alpha', 'beta'] })
    expect(index.images).toEqual({})
    expect(index.curatedTags).toEqual([])
    expect(index.totalImages).toBe(0)
  })

  it('prunes 0-count curated tags but keeps tags still referenced', () => {
    const existing = {
      version: 1,
      curatedTags: ['keep', 'gone', 'shared'],
      totalImages: 2,
      images: {
        a: { tags: ['keep', 'shared'], ext: '.jpg', sizeKb: 1 },
        b: { tags: ['shared'], ext: '.jpg', sizeKb: 2 },
      },
    }
    const index = updateTagsInIndex(existing, { names: ['a.jpg'], remove: ['keep'] })
    expect(index.images.a.tags).toEqual(['shared'])
    expect(index.images.b).toEqual({ tags: ['shared'], ext: '.jpg', sizeKb: 2 })
    expect(index.curatedTags).toEqual(['shared'])
    expect(index.totalImages).toBe(2)
  })

  it('never pulls uncurated image tags into curatedTags', () => {
    const existing = {
      version: 1,
      curatedTags: [],
      totalImages: 1,
      images: { photo: { tags: ['uncurated'], ext: '.jpg', sizeKb: 1 } },
    }
    const index = updateTagsInIndex(existing, { names: ['photo.jpg'], add: ['fresh'] })
    expect(index.curatedTags).toEqual(['fresh'])
    expect(index.images.photo.tags).toEqual(['uncurated', 'fresh'])
  })

  it('preserves exact keys when present and falls back to stems otherwise', () => {
    const existing = {
      version: 1,
      curatedTags: [],
      totalImages: 2,
      images: {
        'photo.jpg': { tags: ['exact'], ext: '.jpg', sizeKb: 1 },
        stem: { tags: ['stem'], ext: '.png', sizeKb: 2 },
      },
    }
    const index = updateTagsInIndex(existing, { names: ['photo.jpg', 'other.webp'], add: ['t'] })
    expect(index.images['photo.jpg'].tags).toEqual(['exact', 't'])
    expect(index.images.stem.tags).toEqual(['stem'])
    expect(index.images.other).toEqual({ tags: ['t'], ext: '.webp', sizeKb: 0 })
    expect(Object.keys(index.images)).toEqual(['photo.jpg', 'stem', 'other'])
    expect(index.totalImages).toBe(3)
  })

  it('falls back to the extensionless stem when the exact key is absent', () => {
    const existing = {
      version: 1,
      curatedTags: [],
      totalImages: 1,
      images: { photo: { tags: ['a'], ext: '.jpg', sizeKb: 1 } },
    }
    const index = updateTagsInIndex(existing, { names: ['photo.png'], add: ['b'] })
    expect(index.images.photo.tags).toEqual(['a', 'b'])
    expect(index.images['photo.png']).toBeUndefined()
    expect(index.totalImages).toBe(1)
  })

  it('trims, discards empties and deduplicates added tags', () => {
    const index = updateTagsInIndex(null, { names: ['a.jpg'], add: ['  t  ', 't', '', 'u'] })
    expect(index.images.a.tags).toEqual(['t', 'u'])
    expect(index.curatedTags).toEqual(['t', 'u'])
  })

  it('treats a corrupt index as fresh instead of throwing', () => {
    const index = updateTagsInIndex({ images: 'not-an-object' }, { names: ['x.jpg'], add: ['t'] })
    expect(index).toEqual({
      version: 1,
      totalImages: 1,
      curatedTags: ['t'],
      images: { x: { tags: ['t'], ext: '.jpg', sizeKb: 0 } },
    })
  })
})

describe('renameTagEntryInIndex', () => {
  it('migrates a stem-keyed entry and updates ext', () => {
    const existing = {
      version: 1,
      curatedTags: ['nature'],
      totalImages: 1,
      images: { photo: { tags: ['nature'], ext: '.jpg', sizeKb: 7 } },
    }
    const index = renameTagEntryInIndex(existing, 'photo.jpg', 'photo.png')
    expect(index?.images.photo).toEqual({ tags: ['nature'], ext: '.png', sizeKb: 7 })
    expect(index?.totalImages).toBe(1)
  })

  it('migrates an exact-keyed entry to the exact new name', () => {
    const existing = {
      version: 1,
      curatedTags: [],
      totalImages: 1,
      images: { 'shot.jpg': { tags: ['a'], ext: '.jpg', sizeKb: 2 } },
    }
    const index = renameTagEntryInIndex(existing, 'shot.jpg', 'final.jpg')
    expect(index?.images['final.jpg']).toEqual({ tags: ['a'], ext: '.jpg', sizeKb: 2 })
    expect(index?.images['shot.jpg']).toBeUndefined()
  })

  it('merges tags when the destination key already exists', () => {
    const existing = {
      version: 1,
      curatedTags: ['a', 'b'],
      totalImages: 2,
      images: {
        'first.jpg': { tags: ['a'], ext: '.jpg', sizeKb: 1 },
        'second.jpg': { tags: ['b'], ext: '.jpg', sizeKb: 2 },
      },
    }
    const index = renameTagEntryInIndex(existing, 'first.jpg', 'second.jpg')
    expect(index?.images['second.jpg'].tags).toEqual(['b', 'a'])
    expect(index?.images['first.jpg']).toBeUndefined()
    expect(index?.totalImages).toBe(1)
  })

  it('returns null when the source has no entry', () => {
    const existing = {
      version: 1,
      curatedTags: [],
      totalImages: 1,
      images: { photo: { tags: ['a'], ext: '.jpg', sizeKb: 1 } },
    }
    expect(renameTagEntryInIndex(existing, 'missing.jpg', 'new.jpg')).toBeNull()
  })

  it('returns null for an invalid index', () => {
    expect(renameTagEntryInIndex(null, 'a.jpg', 'b.jpg')).toBeNull()
    expect(renameTagEntryInIndex({ images: 'nope' }, 'a.jpg', 'b.jpg')).toBeNull()
  })
})
