import type { ImageItem } from '../types'

export function formatFileSize(value: number): string {
  if (value < 1024) {
    return `${value} B`
  }

  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let index = 0

  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }

  return `${size.toFixed(size >= 100 ? 0 : 1)} ${units[index]}`
}

export function formatResolution(item: ImageItem): string {
  if (!item.width || !item.height) {
    return 'Unknown'
  }

  return `${item.width} × ${item.height}`
}

const FORMAT_DATE_CACHE_LIMIT = 4096
const formatDateCache = new Map<number, string>()

export function formatDate(value: number): string {
  // Memoised per modifiedTime: the viewer info bar and EXIF panel format the
  // same handful of timestamps on every render, and toLocaleString is not
  // cheap. Bounded cache — a long session across many albums must not grow
  // without limit.
  const cached = formatDateCache.get(value)
  if (cached !== undefined) {
    return cached
  }
  const formatted = new Date(value).toLocaleString()
  if (formatDateCache.size >= FORMAT_DATE_CACHE_LIMIT) {
    formatDateCache.clear()
  }
  formatDateCache.set(value, formatted)
  return formatted
}
