import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isTagIndexShape, updateTagsInIndex, type TagUpdateOptions } from './tags-write.js'
import { writeFileAtomic } from './fs-utils.js'
import { normaliseCachePath } from './utils.js'
import type { TagIndex } from './types.js'

// The single _tags.json store, shared byte-for-byte by the Electron main
// process and the headless web server: one per-directory serialized queue,
// one ENOENT-only fresh-index rule, one suppress-before-write, one atomic
// write, one result shape — so a tag save over HTTP behaves identically to a
// desktop one. The queue is per-directory so rapid chip clicks chain instead
// of racing. Pure Node only: no 'electron' import, so tsconfig.server.json
// can compile it into dist-server alongside server/.

export type TagUpdatePayload = TagUpdateOptions

export type TagUpdateResult = { ok: true; index: TagIndex } | { ok: false; message: string }

export interface TagStoreDeps {
  /** Arms the watcher suppression window around a self-write. */
  suppress: (dir: string, ms: number) => void
}

export interface TagStore {
  /** Serializes a task behind the folder's queue (a failed predecessor never deadlocks it). */
  enqueue<T>(dir: string, fn: () => Promise<T>): Promise<T>
  readTagIndex(dir: string): Promise<TagIndex | null>
  updateTags(dir: string, payload: TagUpdatePayload): Promise<TagUpdateResult>
  /** Read-modify-write for tag migrations (e.g. file:rename): mutate returns
   *  the next index, or null to leave the file untouched. */
  mutateTagIndex(dir: string, mutate: (index: TagIndex) => TagIndex | null): Promise<void>
}

const TAGS_FILE = '_tags.json'
// The write itself (and its .tmp file) fires fs.watch; suppress the
// self-triggered reload for this long so subscribers keep their in-memory
// index. The same window the desktop and server queues always used.
const SUPPRESS_MS = 800

export function createTagStore({ suppress }: TagStoreDeps): TagStore {
  const queues = new Map<string, Promise<unknown>>()

  function enqueue<T>(directoryPath: string, fn: () => Promise<T>): Promise<T> {
    // Normalised so Windows path spellings (C:\Photos vs c:\photos) chain on
    // the same queue instead of racing each other.
    const key = normaliseCachePath(directoryPath)
    const previous = queues.get(key) ?? Promise.resolve()
    // A failed predecessor must not deadlock the folder: the task runs either way.
    const current = previous.then(fn, fn)
    queues.set(key, current)
    // Drop the queue tail once this task is still the latest, so the map doesn't
    // grow without bound across a long session.
    void current
      .finally(() => {
        if (queues.get(key) === current) {
          queues.delete(key)
        }
      })
      .catch(() => {})
    return current
  }

  async function readTagFile(tagsPath: string): Promise<unknown> {
    return JSON.parse(await fs.readFile(tagsPath, 'utf-8'))
  }

  async function updateTags(directoryPath: string, payload: TagUpdatePayload): Promise<TagUpdateResult> {
    return enqueue(directoryPath, async () => {
      const tagsPath = path.join(directoryPath, TAGS_FILE)
      let existing: unknown = null
      let fileExisted = false
      try {
        existing = await readTagFile(tagsPath)
        fileExisted = true
      } catch (error) {
        // Only a missing file means "start fresh". A locked share, an EBUSY, or
        // corrupt JSON must abort rather than silently replace the user's tags.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          // Full error locally; the caller gets a generic message so an
          // EACCES never exposes the host path.
          console.error('Failed to read tags index:', error)
          return { ok: false, message: 'Could not read the tags index.' }
        }
      }
      if (fileExisted && !isTagIndexShape(existing)) {
        // The file exists but is not a valid index (truncated write, hand
        // edit): updating over it would silently wipe whatever tags it held.
        console.error('Tag index has an unexpected shape; refusing to overwrite:', tagsPath)
        return { ok: false, message: 'Could not read the tags index.' }
      }
      try {
        const index = updateTagsInIndex(existing, payload)
        suppress(directoryPath, SUPPRESS_MS)
        await writeFileAtomic(tagsPath, JSON.stringify(index, null, 2))
        return { ok: true, index }
      } catch (error) {
        console.error('Failed to write tags index:', error)
        return { ok: false, message: 'Could not write the tags index.' }
      }
    })
  }

  async function readTagIndex(directoryPath: string): Promise<TagIndex | null> {
    const key = normaliseCachePath(directoryPath)
    const tagsPath = path.join(directoryPath, TAGS_FILE)
    // A refresh racing an active write must not read stale pre-write tags:
    // wait for the folder's queue tail first (a failed predecessor never
    // deadlocks it — the catch keeps a rejected write from propagating here).
    const pending = queues.get(key)
    if (pending) {
      await pending.catch(() => {})
    }
    try {
      const parsed = await readTagFile(tagsPath)
      if (!isTagIndexShape(parsed)) {
        console.error('Tag index has an unexpected shape; ignoring:', tagsPath)
        return null
      }
      return parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.error('Failed to read tags index:', error)
      }
      return null
    }
  }

  async function mutateTagIndex(directoryPath: string, mutate: (index: TagIndex) => TagIndex | null): Promise<void> {
    await enqueue(directoryPath, async () => {
      const tagsPath = path.join(directoryPath, TAGS_FILE)
      let existing: unknown = null
      try {
        existing = await readTagFile(tagsPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('Failed to read tags index for mutation:', error)
        }
        // ENOENT: the folder has no tags yet — nothing to migrate.
        return
      }
      const index = isTagIndexShape(existing) ? mutate(existing) : null
      if (index === null) {
        return
      }
      suppress(directoryPath, SUPPRESS_MS)
      await writeFileAtomic(tagsPath, JSON.stringify(index, null, 2))
    })
  }

  return { enqueue, readTagIndex, updateTags, mutateTagIndex }
}

// Shared tag-list normalizer for IPC/HTTP payloads: trims, drops empties and
// non-strings, deduplicates, and returns undefined for a non-array so the
// caller's optional add/remove fields stay undefined instead of an empty list.
export function normalizeTagList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const out: string[] = []
  for (const tag of value) {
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
