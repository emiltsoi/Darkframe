// The serialized per-directory _tags.json queue now lives in
// electron/tags-store.ts — the exact same store the Electron main process
// uses — so a tag save over HTTP behaves identically to a desktop one. This
// module remains as the server-side import surface for the queue.
export { createTagStore, normalizeTagList } from '../electron/tags-store.js'
export type { TagStore, TagStoreDeps, TagUpdatePayload, TagUpdateResult } from '../electron/tags-store.js'
