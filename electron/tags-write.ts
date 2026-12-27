import type { TagIndex } from './types.js'

// Merges tags into an existing _tags.json index. Keys are extension-less
// filenames, matching the renderer's lookup (App.getTagSet). Pure so the
// merge rules are unit-testable without touching the filesystem.
export function mergeTagsIntoIndex(existing: unknown, names: string[], tags: string[]): TagIndex {
  const base = isTagIndexShape(existing)
    ? existing
    : { version: 1, totalImages: 0, curatedTags: [], images: {} }
  const images: Record<string, TagIndex['images'][string]> = { ...base.images }
  for (const name of names) {
    const dot = name.lastIndexOf('.')
    const key = dot > 0 ? name.slice(0, dot) : name
    const entry = images[key] ?? { tags: [], ext: dot > 0 ? name.slice(dot) : '', sizeKb: 0 }
    const merged = new Set(entry.tags)
    for (const tag of tags) {
      merged.add(tag)
    }
    images[key] = { ...entry, tags: [...merged] }
  }
  // Newly added tags must also join the curated list, or the Tag Filter
  // modal (which reads curatedTags first) shows nothing after a batch tag.
  const curated = new Set(base.curatedTags ?? [])
  for (const tag of tags) {
    curated.add(tag)
  }
  return { ...base, curatedTags: [...curated], images, totalImages: Object.keys(images).length }
}

function isTagIndexShape(value: unknown): value is TagIndex {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const candidate = value as Record<string, unknown>
  return typeof candidate.images === 'object' && candidate.images !== null && !Array.isArray(candidate.images)
}
