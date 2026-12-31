# Design Doc: Minimal Keyboard-First Tagging System

**Target:** Next feature release (do not bump version or release until reviewed)  
**Scope:** Turn the existing `_tags.json` read/batch-add scaffolding into a complete, minimal, keyboard-first tagging workflow for both single images and multi-selections — with instant in-memory updates, autocomplete, tag removal, live counts, an `Untagged` filter mode, `Ctrl+A` select-all, watcher self-write suppression, and rename synchronization.

---

## 1. Goals & Non-Goals

### Goals
- **Single-image and batch tagging through one unified control (`T`)**: add and remove tags on the active photo or on `N` multi-selected photos without leaving the photo you're looking at.
- **Minimal UI at rest**: no new toolbar clutter and no full-screen dimmed modal covering the photo while tagging. Only a quiet `+` tag button in `.viewer-info-bar` (matching the existing `Info` button) and `Edit tags…` in the context menu.
- **Instant-save, zero-rescan updates**: every tag add/remove writes `_tags.json` atomically (serialized per directory) and returns the updated `TagIndex` straight into React state — no `loadDirectory()` rescan and no self-triggered file-watcher reload.
- **Keyboard-first speed**: `T` to tag, type + `Tab`/`Enter` to autocomplete/add, `Backspace` on empty input to remove last chip, `Enter` (empty) or `Esc` to dismiss; `Shift+T` to filter tags; `Ctrl+A` to select all filtered images.
- **Better filtering & data integrity**: live tag counts in `TagFilter`, an **`Untagged`** filter mode, and automatic `_tags.json` key migration when files are renamed (`F2` or batch rename).

### Non-Goals
- No separate star-rating (1–5) or favorite system in this pass (deferred to its own feature; keep `F` = Fullscreen untouched).
- No `_tags.json` schema breaking changes — stay 100% compatible with the existing `v1` format (`version`, `totalImages`, `curatedTags`, `images`).
- Do not delete tag entries on `file:trash` (live counts are computed against the loaded `images` list in the renderer, so trashed files never skew counts and restoring from Recycle Bin preserves tags).

---

## 2. Keyboard Shortcuts

All existing bare keys (`←`/`→`, `1–4`, `F`, `P`, `I`, `S`, `/`, `Space`, `F1`/`?`, `F2`, `Del`, `Esc`) remain unchanged.

| Shortcut | Behavior |
| --- | --- |
| **`T`** (unshifted) | Open **Quick Tag Editor** for the active image, or for all selected images when `selectedPaths.size > 1`. No-op if no image is selected. |
| **`Shift+T`** | Open **Tag Filter** modal and auto-focus its search input. If the folder has no tags yet (`tagIndex === null`), show a brief toast (`No tags in this folder yet — press T to add tags`). |
| **`Ctrl+A` / `Cmd+A`** | Select all currently filtered images (`filteredImages`) in the filmstrip, updating `selectedPaths` (and `anchorPath` if unset). Handled alongside the existing `Ctrl+C` block before `shouldIgnoreKeyEvent`, yielding whenever `anyModalOpen` is true or focus is inside an `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable` element. |

> **Shortcut guard note:** `src/utils/keyboard.ts` (`shouldIgnoreKeyEvent`) intentionally allows `Shift`. In `src/App.tsx`, branch explicitly on `event.shiftKey` for `key === 't'` (and keep existing bare-key checks like `f`/`p`/`i`/`s` ignoring `event.shiftKey` or unchanged as appropriate — at minimum `t` vs `Shift+T` must be cleanly separated). Add `isTagEditorOpen` to `anyModalOpen` so bare viewer shortcuts never fire while the Quick Tag Editor is open.

Update `src/components/HelpDialog.tsx` with:
- `T` → `Edit tags`
- `Shift + T` → `Filter by tags`
- `Ctrl + A` → `Select all images`

---

## 3. Data & Electron Main-Process Layer

### 3.1 Pure Tag Index Operations (`electron/tags-write.ts`)
Extend `electron/tags-write.ts` with pure, filesystem-free helpers (keeping `mergeTagsIntoIndex` exported for backward compatibility or implemented via `updateTagsInIndex`):

```ts
export interface TagUpdateOptions {
  names: string[]
  add?: string[]
  remove?: string[]
}

export function updateTagsInIndex(existing: unknown, options: TagUpdateOptions): TagIndex
export function renameTagEntryInIndex(existing: unknown, oldName: string, newName: string): TagIndex | null
```

**Key rules (must match `src/utils/tags.ts` `getTagEntry` lookup semantics):**
1. **Key resolution on update**: For each `fileName` in `names`, check if `images[fileName]` already exists; if so, update that exact key. Otherwise use the extensionless stem (`dot > 0 ? fileName.slice(0, dot) : fileName`), matching existing `_tags.json` convention and avoiding duplicate keys.
2. **Normalization**: Trim each tag in `add`/`remove`, discard empty strings, deduplicate within each image entry (preserve insertion order).
3. **Pruning empty entries & unused `curatedTags`**:
   - If an image's `tags` array becomes empty after removals, delete its key from `images`.
   - Recompute `curatedTags` cleanly: preserve existing order for tags still referenced by at least one image in `images`, append any newly added tags, and drop tags that now have `0` referencing images (so dead tags do not clutter `TagFilter`).
   - Update `totalImages: Object.keys(images).length`.
4. **Rename migration (`renameTagEntryInIndex`)**:
   - Returns `null` if `existing` is not a valid tag index or has no matching entry for `oldName` (caller skips writing `_tags.json`).
   - Looks up `oldName` by exact key first, then extensionless stem.
   - Moves the entry to the matching key style for `newName` (exact if matched exact, stem if matched stem; updates `ext` to `path.extname(newName)`). If the destination key already exists, merges their tag sets without losing tags.

### 3.2 Serialized IPC & Rename Sync (`electron/main.ts`, `electron/preload.cts`, `src/vite-env.d.ts`)
1. **Per-directory write queue**: Serialize `_tags.json` read-modify-write calls per normalized directory path using a `Map<string, Promise<unknown>>` chain in `electron/main.ts`. Rapid clicks on chip `×` buttons must never race and overwrite each other.
2. **New IPC `tags:update`**:
   - Signature: `updateTags(directoryPath: string, payload: { names: string[]; add?: string[]; remove?: string[] }) => Promise<{ ok: true; index: TagIndex } | { ok: false; message: string }>`
   - Validates arguments; reads `_tags.json` (starting fresh ONLY on `ENOENT`; any other read/parse error aborts and returns `{ ok: false, message }`).
   - Runs `updateTagsInIndex`, calls `directoryWatcher.suppressFor(800)` right before `writeFileAtomic(tagsPath, JSON.stringify(index, null, 2))`, and returns `{ ok: true, index }`.
   - Keep `tags:add` wired to the same serialized helper for backward compatibility.
3. **Rename sync in `file:rename`**:
   - After `renameImageFile(filePath, nextName)` succeeds (`result.ok`), run a best-effort queued migration on `path.dirname(filePath)` using `renameTagEntryInIndex(existing, path.basename(filePath), path.basename(result.newPath))`.
   - If `_tags.json` does not exist (`ENOENT`) or `renameTagEntryInIndex` returns `null`, do nothing. Otherwise suppress watcher and write atomically. A tag-sync error must log (`console.warn`) and never turn a succeeded file rename into a failed rename.
   - Because `handleBatchRename` calls `api.renameFile` sequentially, both single `F2` rename and batch sequence rename migrate tags automatically.

### 3.3 Watcher Self-Write Suppression (`electron/watcher.ts`)
`electron/watcher.ts` currently assumes the app never writes inside the watched folder, so writing `_tags.json` (and its atomic `.tmp` file) fires `fs.watch` and causes a redundant full-folder reload 500 ms later.
- Add `suppressFor(durationMs?: number): void` (default e.g. `800` ms) to `DirectoryWatcher`:
  - Records `suppressUntil = Date.now() + durationMs` and clears any pending debounce timer armed before/during the window.
  - Inside the `fs.watch` callback, if `Date.now() < suppressUntil`, ignore the event.
  - External edits to `_tags.json` (or image files) outside the suppression window still trigger normal reloads.

---

## 4. Renderer State & UI Design

### 4.1 `useDirectory` Export (`src/hooks/useDirectory.ts`)
- Export `setTagIndex` from `useDirectory` alongside `tagIndex` so `App.tsx` can apply `{ ok: true, index }` from `api.updateTags` directly in memory without calling `loadDirectory()`.

### 4.2 Quick Tag Editor (`src/components/TagEditor.tsx`)
Replace the bare `isBatchTagsOpen` modal in `src/App.tsx` with a single compact, keyboard-first `TagEditor` component used for both 1 photo and multi-selection (`2+` photos).

- **Placement & look**:
  - Compact floating bar/popover anchored at the bottom center of `.viewer-panel` just above `.viewer-info-bar` (e.g. `bottom: 44px; left: 50%; transform: translateX(-50%); width: min(520px, calc(100% - 32px)); z-index: var(--z-modal)`).
  - **No full-screen dimmed backdrop** — the image stays unobstructed while tagging.
  - Works in normal view, Fullscreen, and Picture Mode (in Picture Mode, anchors `bottom: 20px` since `.viewer-info-bar` is hidden).
  - Closes on `Escape`, on `Enter` when the input is empty (and no suggestion highlighted), or on outside `mousedown`/`pointerdown`. Returns focus cleanly to the app/viewer on close so `←`/`→` work immediately.

- **Layout (compact, minimal)**:
  ```text
  ┌──────────────────────────────────────────────────────────┐
  │ Tag · photo_001.jpg   (or "Tags · 5 selected")     [×]   │
  │ [portrait ×] [night ×] [Add tag…                       ] │
  └──────────────────────────────────────────────────────────┘
    ▲ Autocomplete list opens UPWARD above the bar (up to 6 items,
      sorted by folder usage count, showing "tag-name   14")
  ```

- **Single vs. Multi-select chip semantics**:
  - **1 image**: Every tag on the image renders as a solid chip `[tag ×]`. Clicking `×` immediately calls `onRemoveTag(tag)`.
  - **`N` images (`N > 1`)**:
    - Tags present on **all `N`** images render as solid chips `[tag ×]`; clicking `×` removes `tag` from all `N` images.
    - Tags present on **some (`k` of `N`)** images render as dashed/muted partial chips `[tag k/N ×]`:
      - Clicking the chip body promotes/adds `tag` to all `N` images.
      - Clicking the `×` button removes `tag` from the images that have it.

- **Input & keyboard interaction inside `TagEditor`**:
  - Auto-focuses the `Add tag…` input on open.
  - Filters `availableTags` (from folder `curatedTags` + counts, excluding tags already present on **all** target images) case-insensitively as the user types.
  - **`ArrowDown` / `ArrowUp`**: moves highlight across the autocomplete list (`-1` means nothing highlighted initially).
  - **`Tab`**: if suggestions exist, commits the highlighted suggestion (or the first suggestion if none is highlighted) and clears the input (preventing default focus escape).
  - **`Enter`**:
    - If a suggestion is highlighted (`highlightIndex >= 0`): commits that suggestion and clears input.
    - Else if input has non-empty text: splits on `,` (supporting comma-separated paste/typing), trims, deduplicates, commits those tag(s), and clears input.
    - Else (empty input): closes `TagEditor`.
  - **`,` (comma)**: if input has text before the comma, immediately commits the trimmed tag and clears the input.
  - **`Backspace`**: when input is empty and there is at least one chip, removes the last chip (for multi-select, removes the last solid chip, or last partial chip if no solid chips).
  - **`Escape`**: closes `TagEditor` immediately (preventing propagation to `window` so it does not exit fullscreen or collapse multi-selection).

- **Instant-save & error handling**:
  - Adding/removing tags invokes `api.updateTags(loadedDirectoryPath, { names, add, remove })`.
  - On `result.ok`, `App` calls `setTagIndex(result.index)`.
  - On `!result.ok`, `App` shows an error toast (`result.message || 'Could not update tags'`).

### 4.3 Subtle Entry Points (`src/components/Viewer.tsx`, `src/App.tsx`)
- **Viewer info bar (`src/components/Viewer.tsx`)**:
  - Keep existing clickable `.viewer-tag` filter chips unchanged (click = toggle tag filter).
  - Add one quiet `+` / `Tag` icon button (`className="viewer-info-btn"`, matching the adjacent `Info` button, `aria-label="Edit tags"`, `title="Edit tags (T)"`) so mouse users can tag even an untagged folder without memorizing `T`.
- **Context menu (`src/App.tsx`)**:
  - Add `Edit tags…` (shortcut `T`, `Tag` icon from `lucide-react`) to `contextMenuItems` right next to `Photo Info`. Clicking it opens `TagEditor` targeting `contextMenu.image` (if not already in the active selection, target that clicked image; or if `selectedPaths.size > 1 && selectedPaths.has(img.path)`, target the multi-selection).
- **Batch bar (`src/App.tsx`)**:
  - Clicking `Add tags…` (or `Tags…`) in the batch bar opens the same unified `TagEditor` for `selectedImages` — remove the old `isBatchTagsOpen` / `batchTagsInput` modal completely.

### 4.4 Enhanced Tag Filter (`src/components/TagFilter.tsx`, `src/components/Toolbar.tsx`, `src/App.tsx`)
1. **Live tag counts**:
   - Compute `tagCounts: Map<string, number>` in `App.tsx` (`useMemo` over `images` and `tagSetByKey`) so each tag row in `TagFilter` displays its exact count in the currently loaded folder (`portrait` · `14`), using `font-variant-numeric: tabular-nums`.
   - Sort `TagFilter` items alphabetically (or preserve `curatedTags` order) and show counts right-aligned in muted monospace text.
2. **`Untagged` filter mode**:
   - Extend `TagFilterMode = 'and' | 'or' | 'untagged'`.
   - Add `Untagged` as the third segment in `TagFilter`'s segmented control (`AND` | `OR` | `Untagged`).
   - When `mode === 'untagged'`:
     - `filteredImages` matches only images that have zero tags (`!tagSet || tagSet.size === 0`).
     - In `TagFilter`, visually dim/disable the individual tag checkboxes (or show a compact note `"Showing images with no tags"` above the list) so it's obvious why checkboxes aren't combined with `Untagged`. Clicking any tag checkbox can either switch back to `AND` and select that tag, or be disabled while `Untagged` is active (switching back to `'and'` + toggling that tag feels effortless!).
   - **Toolbar badge & clear**:
     - `Toolbar`'s Tag Filter button shows active state when `activeTagCount > 0 || isUntaggedFilter` (e.g. show `activeTagCount` badge when tags are selected, or a subtle active highlight + tooltip `'Filtering: Untagged images'` when `Untagged` is active).
     - `handleClearFilters` resets `selectedTags` to empty, `filenameQuery` to `''`, and `tagFilterMode` back to `'and'`.
   - **Auto-focus search**: Focus the `Search tags...` input on mount when `TagFilter` opens (`autoFocus`) so `Shift+T` → type → `Esc` works completely hands-free.

---

## 5. Performance & Memoization Notes

- `TagEditor` is rendered in `App.tsx` (sibling to `<main>`), only mounted when `isTagEditorOpen` is `true`.
- Pass a stable `useCallback` `handleOpenTagEditor` to `Viewer` so `memo(Viewer)` keeps hitting on unrelated root re-renders.
- `tagCounts` is memoized on `[images, tagSetByKey]`, so it never recomputes during zoom, pan, sharpen, or navigation.
- Updating `tagIndex` via `setTagIndex(result.index)` avoids `loadDirectory()`, keeping preview/thumbnail caches, scroll position, and selection completely untouched.

---

## 6. Acceptance Criteria & Test Plan

1. **Unit tests (`tests/unit/tags-write.test.ts`)**:
   - `updateTagsInIndex`: adds tags, removes tags, deletes image entries whose tags become empty, prunes 0-count tags from `curatedTags`, preserves exact-filename keys when already present, falls back to extensionless keys otherwise.
   - `renameTagEntryInIndex`: migrates extensionless and exact keys cleanly, updates `ext`, merges tags if destination key already exists, returns `null` when source file has no entry or index is missing.
2. **Watcher tests (`tests/unit/watcher.test.ts`)**:
   - `suppressFor(ms)` suppresses `fs.watch` callbacks during the suppression window, while events after the window still fire normally.
3. **Component tests (`tests/components/TagEditor.test.tsx`)**:
   - Single-image mode: renders existing chips, adds via typed `Enter`, adds via comma, autocompletes via `ArrowDown` + `Enter` and via `Tab`, plain `Enter` on typed text without arrow highlight commits typed text (doesn't hijack to suggestion), `Backspace` on empty input removes last chip, `Enter` on empty input or `Escape` closes, outside click closes.
   - Multi-select mode: shows solid chips for shared tags and `k/N` partial chips for partial tags; clicking partial chip body promotes to all `N`; clicking `×` removes.
4. **Filter tests (`tests/components/TagFilter.test.tsx` or existing suite)**:
   - Displays live counts per tag, switches to `Untagged` mode, auto-focuses search input on mount.
5. **Composition tests (`tests/components/App.test.tsx`)**:
   - `T` opens Quick Tag Editor for single image and updates viewer/sidebar chips immediately via `tags:update` **without calling `loadDirectory()`**.
   - `T` with 2+ selected opens unified Quick Tag Editor for the multi-selection.
   - `Shift+T` opens Tag Filter (or shows toast when folder has no tags).
   - `Untagged` mode filters to only untagged photos; tagging the last untagged photo updates the filtered list live.
   - `Ctrl+A` selects all filtered images (and yields inside text inputs and open modals).
   - While `TagEditor` is open, bare shortcuts (`ArrowRight`, `Space`, `F`, `S`) do not fire behind it.
   - Context menu `Edit tags…` and viewer info-bar `+` button open `TagEditor`.
   - `memo(Viewer)` render-count tests continue passing without regression.
6. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass with zero warnings/errors.
