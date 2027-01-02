import type { TagIndex, TagImageEntry } from './types.js'

export interface TagUpdateOptions {
  names: string[]
  add?: string[]
  remove?: string[]
  /** When set, marks (true) or clears (false) favorite on all target names.
   *  When undefined, preserves each entry's existing favorite state. */
  favorite?: boolean
}

// Pure, filesystem-free tag index operations. Key resolution follows the
// renderer's getTagEntry lookup contract: an exact filename key wins when
// present, otherwise the extensionless stem (the historical _tags.json
// convention, and a feature — photo.jpg and photo.png variants can share one
// entry). Pure so the rules are unit-testable without touching the filesystem.

export function updateTagsInIndex(existing: unknown, options: TagUpdateOptions): TagIndex {
  const base = isTagIndexShape(existing) ? existing : freshIndex()
  const images: Record<string, TagImageEntry> = {}
  for (const [key, entry] of Object.entries(base.images)) {
    images[key] = { ...entry, tags: [...entry.tags] }
  }
  const add = normalizeTags(options.add)
  const remove = normalizeTags(options.remove)
  const removeSet = new Set(remove)

  for (const name of options.names) {
    const key = resolveKey(images, name)
    const entry = images[key] ?? { tags: [], ext: extOf(name), sizeKb: 0 }
    const tags = entry.tags.filter((tag) => !removeSet.has(tag))
    for (const tag of add) {
      if (!tags.includes(tag)) {
        tags.push(tag)
      }
    }
    // favorite: undefined preserves the entry's existing state; true sets it;
    // false clears it by omitting the property (never favorite: false on disk).
    const favorite = options.favorite === undefined ? entry.favorite : options.favorite
    const next: TagImageEntry = { ...entry, tags }
    if (favorite === true) {
      next.favorite = true
    } else {
      delete next.favorite
    }
    if (tags.length === 0 && favorite !== true) {
      // An entry that lost every tag and is not favorited is deleted, not kept
      // empty: totalImages and the renderer's untagged counts stay truthful.
      // A starred-but-untagged photo survives as { tags: [], favorite: true }.
      delete images[key]
    } else {
      images[key] = next
    }
  }

  return {
    ...base,
    curatedTags: recomputeCuratedTags(base.curatedTags, images, add),
    images,
    totalImages: Object.keys(images).length,
  }
}

export function renameTagEntryInIndex(existing: unknown, oldName: string, newName: string): TagIndex | null {
  if (!isTagIndexShape(existing)) {
    return null
  }
  const images: Record<string, TagImageEntry> = {}
  for (const [key, entry] of Object.entries(existing.images)) {
    images[key] = { ...entry, tags: [...entry.tags] }
  }

  // Exact key first, then the stem — the same order getTagEntry uses, so the
  // migration finds whichever key style the folder actually keeps.
  let sourceKey: string | null = null
  if (images[oldName]) {
    sourceKey = oldName
  } else {
    const dot = oldName.lastIndexOf('.')
    const stem = dot > 0 ? oldName.slice(0, dot) : oldName
    if (images[stem]) {
      sourceKey = stem
    }
  }
  if (sourceKey === null) {
    return null
  }

  const entry = images[sourceKey]
  // The destination mirrors the matched key style: exact in, exact out; stem
  // in, stem out.
  const newDot = newName.lastIndexOf('.')
  const destKey = sourceKey === oldName ? newName : newDot > 0 ? newName.slice(0, newDot) : newName
  const moved: TagImageEntry = { ...entry, ext: extOf(newName) }

  if (destKey !== sourceKey) {
    const destination = images[destKey]
    if (destination) {
      // The destination key already carries tags: union them in insertion
      // order so neither file loses its tags. Non-tag metadata stays with the
      // surviving record.
      const tags = [...destination.tags]
      for (const tag of moved.tags) {
        if (!tags.includes(tag)) {
          tags.push(tag)
        }
      }
      moved.tags = tags
      moved.sizeKb = destination.sizeKb
      // Favorite unions across the merge: true when either side was
      // favorited, omitted otherwise (never favorite: false).
      if (destination.favorite === true || moved.favorite === true) {
        moved.favorite = true
      } else {
        delete moved.favorite
      }
    }
    delete images[sourceKey]
  }
  images[destKey] = moved

  // Tag sets only move or merge, so reference counts — and the curated list —
  // stay valid untouched.
  return { ...existing, images, totalImages: Object.keys(images).length }
}

// Backward-compatible wrapper: batch tagging is just an update with an add
// list, so both flows share one code path.
export function mergeTagsIntoIndex(existing: unknown, names: string[], tags: string[]): TagIndex {
  return updateTagsInIndex(existing, { names, add: tags })
}

function freshIndex(): TagIndex {
  return { version: 1, totalImages: 0, curatedTags: [], images: {} }
}

function resolveKey(images: Record<string, TagImageEntry>, fileName: string): string {
  if (images[fileName]) {
    return fileName
  }
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot) : ''
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) {
    return []
  }
  const out: string[] = []
  for (const tag of tags) {
    if (typeof tag !== 'string') {
      continue
    }
    const trimmed = tag.trim()
    if (trimmed.length === 0 || out.includes(trimmed)) {
      continue
    }
    out.push(trimmed)
  }
  return out
}

// Curated tags are recomputed from scratch on every update: existing order is
// preserved for tags still referenced by at least one image, newly added tags
// are appended, and tags with zero references are dropped. Uncurated tags that
// merely live on images are never pulled in — the curated list is the user's
// deliberate vocabulary, not a dump of every string on disk.
function recomputeCuratedTags(
  existingCurated: string[] | undefined,
  images: Record<string, TagImageEntry>,
  added: string[],
): string[] {
  const references = new Map<string, number>()
  for (const entry of Object.values(images)) {
    for (const tag of entry.tags) {
      references.set(tag, (references.get(tag) ?? 0) + 1)
    }
  }
  const curated: string[] = []
  for (const tag of existingCurated ?? []) {
    if ((references.get(tag) ?? 0) > 0 && !curated.includes(tag)) {
      curated.push(tag)
    }
  }
  for (const tag of added) {
    if (!curated.includes(tag)) {
      curated.push(tag)
    }
  }
  return curated
}

// The single canonical _tags.json shape guard, shared by the store's read and
// mutation paths: the strictest variant — it also rejects arrays, which the
// historical per-copy guards silently accepted.
export function isTagIndexShape(value: unknown): value is TagIndex {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const candidate = value as Record<string, unknown>
  if (typeof candidate.images !== 'object' || candidate.images === null || Array.isArray(candidate.images)) {
    return false
  }
  for (const entry of Object.values(candidate.images as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null || !Array.isArray((entry as { tags?: unknown }).tags)) {
      return false
    }
    // Old files simply lack favorite; corrupt non-boolean values are rejected.
    const favorite = (entry as { favorite?: unknown }).favorite
    if (favorite !== undefined && typeof favorite !== 'boolean') {
      return false
    }
  }
  if (candidate.curatedTags !== undefined && !Array.isArray(candidate.curatedTags)) {
    return false
  }
  return true
}
