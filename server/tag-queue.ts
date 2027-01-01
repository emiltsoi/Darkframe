import { promises as fs } from 'node:fs'
import path from 'node:path'
import { updateTagsInIndex, type TagUpdateOptions } from '../electron/tags-write.js'
import { writeFileAtomic } from '../electron/fs-utils.js'
import type { TagIndex } from '../electron/types.js'

// Serialized per-directory _tags.json update queue for the web server. This
// mirrors electron/main.ts's updateTagsForDirectory exactly — same ENOENT-only
// fresh-index rule, same suppress-before-write, same atomic write, same result
// shape — so a tag save over HTTP behaves identically to a desktop one. The
// desktop copy stays untouched (main.ts is not part of the server build); the
// queue itself is per-directory so rapid chip clicks chain instead of racing.

export type TagUpdateResult = { ok: true; index: TagIndex } | { ok: false; message: string }

export interface TagQueueDeps {
  /** Arms the watcher suppression window around a self-write. */
  suppress: (realDir: string, durationMs?: number) => void
}

export interface TagQueue {
  updateTags(realDir: string, options: TagUpdateOptions): Promise<TagUpdateResult>
  readTagIndex(realDir: string): Promise<TagIndex | null>
}

export function createTagQueue(deps: TagQueueDeps): TagQueue {
  const queues = new Map<string, Promise<unknown>>()

  function enqueue<T>(directoryPath: string, task: () => Promise<T>): Promise<T> {
    const key = path.resolve(directoryPath)
    const previous = queues.get(key) ?? Promise.resolve()
    // A failed predecessor must not deadlock the folder: the task runs either way.
    const current = previous.then(task, task)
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

  async function updateTags(realDir: string, options: TagUpdateOptions): Promise<TagUpdateResult> {
    return enqueue(realDir, async () => {
      const tagsPath = path.join(realDir, '_tags.json')
      let existing: unknown = null
      try {
        existing = JSON.parse(await fs.readFile(tagsPath, 'utf-8'))
      } catch (error) {
        // Only a missing file means "start fresh". A locked share, an EBUSY, or
        // corrupt JSON must abort rather than silently replace the user's tags.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          // Full error server-side; the client gets a generic message so an
          // EACCES never exposes the host path (/volume1/photos/...).
          console.error('Failed to read tags index:', error)
          return { ok: false, message: 'Could not read the tags index.' }
        }
      }
      try {
        const index = updateTagsInIndex(existing, options)
        // The write itself (and its .tmp file) fires fs.watch; suppress the
        // self-triggered reload so SSE clients keep their in-memory index.
        deps.suppress(realDir, 800)
        await writeFileAtomic(tagsPath, JSON.stringify(index, null, 2))
        return { ok: true, index }
      } catch (error) {
        console.error('Failed to write tags index:', error)
        return { ok: false, message: 'Could not write the tags index.' }
      }
    })
  }

  async function readTagIndex(realDir: string): Promise<TagIndex | null> {
    const tagsPath = path.join(realDir, '_tags.json')
    try {
      const content = await fs.readFile(tagsPath, 'utf-8')
      const parsed = JSON.parse(content) as unknown
      if (!isTagIndex(parsed)) {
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

  return { updateTags, readTagIndex }
}

// Same validation as electron/main.ts's isTagIndex: old files simply lack
// favorite; corrupt non-boolean values are rejected.
function isTagIndex(value: unknown): value is TagIndex {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as { images?: unknown; curatedTags?: unknown }
  if (typeof candidate.images !== 'object' || candidate.images === null) {
    return false
  }
  for (const entry of Object.values(candidate.images as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null || !Array.isArray((entry as { tags?: unknown }).tags)) {
      return false
    }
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