import type { SortField, SortDirection, ImageItem } from '../types'

// Hoisted single collator: String.prototype.localeCompare with options builds
// a fresh collator internally on every call — measured 21x slower than reusing
// one (4.3ms vs 0.2ms per 1000-item sort), with identical semantics. During
// scan streaming every batch re-sorts, so this turns real churn into noise.
const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function compareValues(a: ImageItem, b: ImageItem, field: SortField) {
  if (field === 'name') {
    return nameCollator.compare(a.name, b.name)
  }

  if (field === 'size') {
    return a.size - b.size
  }

  if (field === 'modified') {
    return a.modifiedTime - b.modifiedTime
  }

  if (a.resolution === null && b.resolution === null) {
    return 0
  }
  if (a.resolution === null) {
    return -1
  }
  if (b.resolution === null) {
    return 1
  }
  return a.resolution - b.resolution
}

export function sortImages(images: ImageItem[], field: SortField, direction: SortDirection) {
  // Negate the comparator rather than reversing the sorted array: reverse()
  // inverts EVERYTHING, including the scan order of items that compare equal
  // — descending size sort showed same-size files backwards. A stable sort
  // with a negated comparator keeps ties in their original order in both
  // directions.
  const sign = direction === 'asc' ? 1 : -1
  return [...images].sort((a, b) => sign * compareValues(a, b, field))
}

// Sorted-order cache for the App's `sortedImages` memo. The cache stores the
// comparator key of every sorted item alongside its path; a new `images`
// array can reuse the cached order when the path set is identical AND every
// item's sort key is unchanged. That is what stops a metadata batch from
// re-sorting O(N log N) when the sort field's keys did not move (a dimension
// fill under a size sort, for example) — only the reorder map runs.
export interface SortedOrderCache {
  field: SortField
  direction: SortDirection
  paths: string[]
  keys: Array<string | number | null>
}

export function getSortKey(image: ImageItem, field: SortField): string | number | null {
  switch (field) {
    case 'name':
      return image.name
    case 'size':
      return image.size
    case 'modified':
      return image.modifiedTime
    default:
      return image.resolution
  }
}

// Returns the reordered array when the cached order is still valid for the
// new images (same path set, same keys in the same order), else null — the
// caller then re-sorts and rebuilds the cache.
export function reuseCachedSortOrder(
  cache: SortedOrderCache | null,
  images: ImageItem[],
  field: SortField,
  direction: SortDirection,
): ImageItem[] | null {
  if (!cache || cache.field !== field || cache.direction !== direction) {
    return null
  }
  if (cache.paths.length !== images.length) {
    return null
  }
  const byPath = new Map<string, ImageItem>()
  for (const image of images) {
    byPath.set(image.path, image)
  }
  if (byPath.size !== images.length) {
    return null
  }
  const reordered: ImageItem[] = new Array(cache.paths.length)
  for (let i = 0; i < cache.paths.length; i++) {
    const item = byPath.get(cache.paths[i])
    if (!item) {
      return null
    }
    if (getSortKey(item, field) !== cache.keys[i]) {
      return null
    }
    reordered[i] = item
  }
  return reordered
}

export function buildSortedOrderCache(
  sorted: ImageItem[],
  field: SortField,
  direction: SortDirection,
): SortedOrderCache {
  return {
    field,
    direction,
    paths: sorted.map((image) => image.path),
    keys: sorted.map((image) => getSortKey(image, field)),
  }
}
