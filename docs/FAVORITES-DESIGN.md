# Design Doc: Minimal Keyboard-First Favorites (`Shift+F`)

**Target:** Next feature release (`v2.3.0` — **do not bump version, tag, or release until reviewed**)  
**Scope:** Add a minimal, keyboard-first **Favorites (`★`)** workflow across Loupe, Grid, and Compare modes — stored cleanly and backward-compatibly inside `_tags.json`, with 1-click toolbar filtering that composes orthogonally with Tag Filter, `Untagged`, and Filename Search.

---

## 1. Goals & Non-Goals

### Goals
- **One-hand keyboard toggle (`Shift+F`)** that works identically across **Loupe**, **Grid** (including multi-selection), and **Compare** (active pane), leaving `F` = Fullscreen untouched and avoiding Grid View typeahead conflicts.
- **100% backward-compatible `_tags.json` storage**: optional `favorite?: boolean` on `TagImageEntry` — no second metadata file on disk, zero schema version bump, orthogonal to free-form tags and `Untagged`, and automatically migrated on file rename.
- **Zero new IPC channels**: extend the existing serialized `tags:update` path so starring/unstarring is instant, atomic, watcher-suppressed, and updates `tagIndex` in memory with zero folder rescan.
- **Minimal visual footprint**: zero extra icons on unstarred tiles; crisp warm-amber filled star badge on starred photos in Sidebar, Grid, Loupe, and Compare; 1-click toolbar `Star` filter button that only appears once a folder has favorites (or while the filter is active).

### Non-Goals
- No 1–5 star rating tiers or color labels (binary Favorite only).
- No separate `_favorites.json` file.
- No "Sort by Favorite" mode in this pass (filtering to Favorites covers culling cleanly).

---

## 2. Backward-Compatible Data Model & Pure Engine

### 2.1 Types (`electron/types.ts`, re-exported by `src/types.ts`)
Add one optional property to `TagImageEntry`:

```ts
export type TagImageEntry = {
  tags: string[]
  ext: string
  sizeKb: number
  /** Optional favorite flag; omitted when false for clean backward compatibility. */
  favorite?: boolean
}
```

**Backward & forward compatibility guarantees:**
- **Old `_tags.json` → new Darkframe**: entries without `favorite` pass `isTagIndex` / `isTagIndexShape` unchanged and evaluate as `favorite === false` (`isImageFavorite` checks `entry?.favorite === true`).
- **New `_tags.json` → old Darkframe**: `version` stays `1`, `entry.tags` is always a `string[]` (even `[]` for starred-but-untagged photos), and old validators ignore the extra optional `favorite` property.
- **Clean serialization**: never write `"favorite": false` — delete the `favorite` property when false so unstarred entries stay byte-compatible with the old format.
- **Validator hardening (`electron/main.ts` `isTagIndex` & `electron/tags-write.ts` `isTagIndexShape`)**: allow `entry.favorite === undefined || typeof entry.favorite === 'boolean'` (tolerating missing `favorite` on old files and rejecting corrupt non-boolean values or treating only `=== true` as favorited).

### 2.2 Pure Tag & Favorite Operations (`electron/tags-write.ts`)
Extend `TagUpdateOptions` with an optional `favorite?: boolean`:

```ts
export interface TagUpdateOptions {
  names: string[]
  add?: string[]
  remove?: string[]
  /** When set, marks (true) or clears (false) favorite on all target names.
   *  When undefined, preserves each entry's existing favorite state. */
  favorite?: boolean
}
```

**Rules inside `updateTagsInIndex`:**
1. Preserve `entry.favorite` when `options.favorite === undefined`.
2. When `options.favorite === true`, set `favorite = true` on the entry (preserving `entry.tags` untouched).
3. When `options.favorite === false`, clear `favorite` (omit the property).
4. **Entry pruning**: delete `images[key]` ONLY when `tags.length === 0 && !favorite`. A starred-but-untagged photo stays in `images` with `{ tags: [], ext, sizeKb, favorite: true }`.
5. **`curatedTags`**: unaffected by favorite toggles (starring never adds `"favorite"` to `curatedTags`).

**Rules inside `renameTagEntryInIndex`:**
- Moving an entry preserves `entry.favorite` automatically.
- If the destination key already exists and entries merge, preserve `favorite = true` if **either** `destination.favorite` or `moved.favorite` is `true` (omitting `favorite` if neither is `true`).

### 2.3 IPC Validation (`electron/main.ts`, `electron/preload.cts`, `src/vite-env.d.ts`)
- Extend `tags:update` payload type to `{ names: string[]; add?: string[]; remove?: string[]; favorite?: boolean }`.
- In `electron/main.ts`'s `tags:update` handler: accept `favorite` when `typeof payload.favorite === 'boolean'` (passing `undefined` otherwise) and route through the existing serialized `updateTagsForDirectory` queue (which already suppresses `directoryWatcher.suppressFor(800)` and writes atomically).
- No changes needed to `tags:add` or `file:rename` (rename sync already calls `renameTagEntryInIndex`!).

### 2.4 Renderer Lookup Helper (`src/utils/tags.ts`)
Add a small pure helper alongside `getTagEntry`:

```ts
export function isImageFavorite(
  images: Record<string, TagImageEntry> | undefined,
  fileName: string,
): boolean {
  return getTagEntry(images, fileName)?.favorite === true
}
```

---

## 3. Keyboard Shortcuts & Multi-Select Behavior

| Context | Shortcut | Behavior |
| --- | --- | --- |
| **Loupe View** (`!anyModalOpen`) | **`Shift+F`** | Toggle favorite on active image (or multi-selection if `selectedPaths.size > 1`). In Fullscreen / Picture Mode, show brief toast (`Added to favorites` / `Removed from favorites` / `Favorited N images`). |
| **Grid View** (`!anyModalOpen`) | **`Shift+F`** | Toggle favorite on active tile (or multi-selection if `selectedPaths.size > 1`). (`Shift+` is already bypassed by Grid typeahead, so no collision.) |
| **Compare Mode** (`!anyModalOpen`) | **`Shift+F`** | Toggle favorite on the **active pane's** image (`compareActiveSide`). |
| **All Views** | **`F`** (unshifted) | Remains **Toggle Fullscreen** unchanged (`if (key === 'f') { if (event.shiftKey) ... else handleToggleFullscreen() }`). |

**Multi-select toggle rule (shared by `Shift+F` and Batch Bar):**
- Given target `images`: if **every** target image is currently favorited, set `favorite: false` on all of them; otherwise set `favorite: true` on all of them.
- In the Batch Bar (`src/App.tsx`): show `Unfavorite` when all `selectedImages` are favorited, else `Favorite`.

Update `src/components/HelpDialog.tsx`:
- Add `Shift + F` → `Toggle favorite` right alongside `T` / `Shift + T`.

---

## 4. Filtering & Edge-Case Integration (`src/App.tsx`, `src/components/Toolbar.tsx`, `src/components/Viewer.tsx`, `src/components/GridView.tsx`)

### 4.1 Orthogonal `favoritesOnly` Filter
- Add `favoritesOnly: boolean` state in `src/App.tsx` (reset to `false` on loading a **different** folder, preserved on same-folder reloads — exact same rule as `selectedTags` and `filenameQuery`).
- Compute live folder stats via `useMemo` over `[images, tagIndex]`:
  - `favoriteCount`: number of loaded `images` with `isImageFavorite(tagIndex?.images, img.name)`.
  - `hasAnyTags`: `Boolean(tagIndex && (curatedTags.length > 0 || Object.values(tagIndex.images).some((e) => e.tags.length > 0)))`.
- **Important toolbar truthfulness fix**:
  - Pass `hasTagIndex={hasAnyTags}` to `Toolbar` (and check `!hasAnyTags` on `Shift+T`) instead of `tagIndex !== null`! Otherwise, starring a single photo in an untagged folder creates `_tags.json` and would falsely show an empty Tag Filter icon.
  - Pass `favoriteCount`, `favoritesOnly`, and `onToggleFavoritesOnly` to `Toolbar`:
    - Render the quiet `Star` filter button in `Toolbar` (and compact `More` menu) whenever `favoriteCount > 0 || favoritesOnly` (staying visible while `favoritesOnly` is active even if the user unstars the last favorite, so they can always click it off!).
    - Active accent highlight (`.toolbar-button-active`) + filled star when `favoritesOnly` is `true`; show numeric count badge (`favoriteCount`) when `favoriteCount > 0` (matching the Tag Filter badge style); tooltip `favoritesOnly ? \`Showing favorites (${favoriteCount})\` : \`Filter favorites (${favoriteCount})\``.
- **Filter pipeline (`filteredImages` in `src/App.tsx`)**:
  - Apply `favoritesOnly` orthogonally alongside `filenameQuery`, `selectedTags`, and `tagFilterMode === 'untagged'`:
    - If `favoritesOnly && !isImageFavorite(tagIndex?.images, image.name)` → `return false`.
  - Because starred-but-untagged photos have `entry.tags = []`, `favoritesOnly` + `Untagged` cleanly surfaces starred winners that haven't been tagged yet!
- **Clear Filters & Empty States**:
  - `handleClearFilters` resets `selectedTags`, `filenameQuery`, `tagFilterMode` (`'and'`), **and** `favoritesOnly` (`false`).
  - Include `favoritesOnly` in Loupe's `emptyStateReason` (`'filtered-empty'`) and GridView's `hasActiveFilters` prop.
  - Generalize `Viewer.tsx`'s `'filtered-empty'` copy slightly from `"No images in this folder match the active tag filters."` / `"Clear tag filters"` to `"No images in this folder match the active filters."` / `"Clear filters"` (accurate for tags, filename search, and favorites alike).

---

## 5. Minimal Darkroom UI Surfaces

- **Loupe `.viewer-info-bar` (`src/components/Viewer.tsx`)**:
  - Quiet `Star` icon button (`className="viewer-info-btn"`, highlighted with `.viewer-info-btn-favorite` warm accent + filled star when favorited), placed beside the `Tag`, `Rotate`, and `Info` buttons (`aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}`, `aria-pressed={isFavorite}`, `title="Favorite (Shift+F)"`).
- **Sidebar Filmstrip (`src/components/Sidebar.tsx`)**:
  - When `isFavorite` is `true`, render a tiny warm-amber filled `Star` badge (`.thumbnail-favorite-badge`) at the top-left of `.thumbnail-image` (requires wrapping `.thumbnail-image` or positioning cleanly on `.thumbnail-card` without shifting card height / virtualization math!). When not favorited, render nothing.
- **Contact Sheet Grid (`src/components/GridView.tsx`)**:
  - Inside `.grid-tile-thumb-wrap`, when `isFavorite` is `true`, render a tiny warm-amber filled `Star` badge (`.grid-tile-favorite`) at `top: 4px; left: 4px` (opposite the multi-select checkmark at `top: 4px; right: 4px`, zero overlap and zero row-height impact!).
- **Compare Mode (`src/components/CompareView.tsx`)**:
  - Inside each pane's `.compare-pane-bar`, add a compact clickable `Star` icon button (`onClick={(e) => { e.stopPropagation(); onToggleFavorite(image) }}`, `aria-label`, `aria-pressed={isFavorite}`, `title="Favorite (Shift+F)"`) — filled warm accent when favorited.
- **Context Menu (`src/App.tsx`)**:
  - Add `Favorite` / `Remove Favorite` (`shortcut: 'Shift+F'`, `Star` icon) right beside `Edit tags…`.
  - When right-clicking an image inside a multi-selection (`selectedPaths.size > 1 && selectedPaths.has(img.path)`), toggle favorite on the multi-selection; otherwise toggle on the clicked image.
- **Styling (`src/styles.css`)**:
  - Use warm darkroom amber/accent (`--color-accent` or a dedicated `--color-favorite` token tuned for AA legibility across Obsidian, Darkroom, and Mid-Gray) with a dark subtle pill/halo behind corner badges so the star stays crisp over bright white snow/sky photos.

---

## 6. Performance & Memoization Notes

- Pass stable `useCallback` handlers (`handleToggleFavorite` / `handleToggleFavoritesOnly` / `handleComparePaneFavorite`) to `Viewer`, `Toolbar`, and `CompareView` so `memo(Viewer)`, `memo(Sidebar)`, `memo(GridView)`, and `memo(CompareView)` keep hitting cleanly.
- `favoriteCount` and `hasAnyTags` derive from `[images, tagIndex]` — never recomputed on zoom, pan, sharpen, or navigation.
- Toggling favorite writes via `tags:update` and applies `setTagIndex(result.index)` directly in memory — zero `loadDirectory()` rescan, zero preview/thumbnail cache churn.

---

## 7. Acceptance Criteria & Test Plan

1. **Pure engine & backward-compat tests (`tests/unit/tags-write.test.ts`, `tests/unit/tags.test.ts`)**:
   - Old `_tags.json` entries without `favorite` parse cleanly and report `isImageFavorite === false`.
   - `updateTagsInIndex(..., { names, favorite: true })` sets `favorite: true` without touching `tags` or adding anything to `curatedTags`; keeps starred-but-untagged entries (`tags: []`, `favorite: true`).
   - `updateTagsInIndex(..., { names, favorite: false })` deletes `favorite` property (never writes `favorite: false`) and prunes the entry if `tags.length === 0`, while keeping the entry if `tags.length > 0`.
   - Tag-only updates (`favorite: undefined`) preserve existing `favorite: true`.
   - `renameTagEntryInIndex` preserves `favorite: true` across rename and unions `favorite` when merging into an existing destination key.
2. **Component tests (`tests/components/Toolbar.test.tsx`, `tests/components/GridView.test.tsx`, `tests/components/CompareView.test.tsx`, `tests/components/Viewer.test.tsx`)**:
   - `Toolbar`: Favorites filter button is hidden when `favoriteCount === 0 && !favoritesOnly`, appears with badge when `favoriteCount > 0`, stays visible while `favoritesOnly` is active even at `0`, and `hasTagIndex` stays false on a favorites-only folder.
   - `Viewer`: info-bar Star button reflects `isFavorite` (`aria-pressed`) and calls `onToggleFavorite`.
   - `GridView`: renders `.grid-tile-favorite` only on favorited tiles (top-left, alongside top-right multi-select checkmark).
   - `CompareView`: each pane renders a clickable Star button reflecting `isFavorite` without stealing pane focus/drag.
3. **Composition tests (`tests/components/App.test.tsx`)**:
   - `Shift+F` toggles favorite in **Loupe**, **Grid** (single + multi-selection), and **Compare** (active pane) via `tags:update` **without calling `loadDirectory()`**.
   - `F` (unshifted) still toggles Fullscreen in Loupe, Grid, and Compare.
   - Multi-select `Shift+F` / Batch Bar button favorites all when mixed, unfavorites all when all are already favorited.
   - Favorites filter narrows Loupe, Grid, and Compare cleanly, composes with `Untagged` and filename search, and resets on `Clear filters`.
   - Unstarring the last favorite while `favoritesOnly` is active shows the `'filtered-empty'` recovery card with `Clear filters`.
   - `Shift+T` on a favorites-only folder (no tags yet) still toasts `"No tags in this folder yet — press T to add tags"`.
4. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass cleanly with zero warnings/errors.
