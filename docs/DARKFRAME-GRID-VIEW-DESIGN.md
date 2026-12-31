# Design Doc: Darkframe Rebrand & Contact Sheet / Grid View (`v2.0.0`)

**Target:** Major release `v2.0.0` (**do not bump version, tag, or release until reviewed**)  
**Recommended commit split:** Two clean commits on `main` (or a feature branch):
1. **Commit 1 — Rebrand to Darkframe** (user-facing identity, installer naming, CI/shipcheck paths; zero user-data breakage).
2. **Commit 2 — Contact Sheet / Grid View (`G`) + `320×240` Thumbnail Bump** (virtualized multi-column grid, 2D keyboard & culling integration, smart startup mode).

---

## Part 1: Rebrand to Darkframe

### 1.1 User-Facing Identity Updates
Replace `"Picture Browser"` with `"Darkframe"` across all user-visible surfaces and build metadata:

| File | Update |
| --- | --- |
| `package.json` | `build.productName`: `"Darkframe"`; `build.appId`: `"com.emil.darkframe"`; under `build.win`: add `"artifactName": "Darkframe-Setup-${version}.${ext}"` (hyphenated, no spaces — also required for future `electron-updater` / `latest.yml` compatibility). |
| `electron/main.ts` | `app.setAppUserModelId('com.emil.darkframe')`. |
| `electron/menu.ts` | `About Darkframe`, dialog title `About Darkframe`, message ``Darkframe v${app.getVersion()}``. |
| `index.html` | `<title>Darkframe</title>`. |
| `src/components/TitleBar.tsx` | Brand label `Darkframe`; detail guard `trimmedTitle !== 'Darkframe'`. |
| `src/App.tsx` | Document title base `'Darkframe'` (e.g. ``${name} — Darkframe`` / `'Darkframe'`). |
| `src/components/Viewer.tsx` | Empty-state `<h1>Darkframe</h1>` and `aria-label="Darkframe empty state"`. |
| `src/components/HelpDialog.tsx` | Footer ``Darkframe v{version}``. |
| `scripts/shipcheck.cjs` | Default `INSTALLED_EXE`: `path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Darkframe', 'Darkframe.exe')`. |
| `.github/workflows/ci.yml` | `packaged-app` job `PB_ELECTRON_EXE: release\win-unpacked\Darkframe.exe`. |
| Tests | Update any assertions that check `'Picture Browser'` window title / heading / About strings to `'Darkframe'`. |

### 1.2 Seamless User-Data Continuity (Do NOT Rename)
- **Keep `package.json` `"name": "picture-browser"`** and **keep all `localStorage` keys (`pictureBrowser.*`) unchanged**.
  - Electron derives `app.getPath('userData')` from `package.json`'s `name`, not `productName`. Leaving internal `name` and `pictureBrowser.*` keys untouched preserves 100% of existing user preferences, recent folders, tag habits, and disk caches with zero migration code.
- **Keep `window.pictureBrowserAPI` preload global name unchanged** so no preload/test contracts churn unnecessarily.

---

## Part 2: Crisp `320×240` Thumbnails (Isolated `v3` Cache Key)

Today `electron/thumbnail-cache.ts` generates thumbnails at `192 × 144`, which is sharp for the narrow sidebar but looks noticeably soft in `M` (`190px`) and `L` (`260px`) grid tiles and on Windows 1.5x–2x HiDPI displays.

### Changes
1. **`electron/thumbnail-cache.ts`**:
   - Bump `THUMBNAIL_CANONICAL_WIDTH = 320` and `THUMBNAIL_CANONICAL_HEIGHT = 240`.
   - Version thumbnail cache keys separately (`v3|`) so stale `192×144` thumbnails regenerate automatically **without invalidating the 4 GB `v2|` preview cache**:
     - Add an optional `version = 'v2'` parameter to `getContentCacheKey(filePath, mtime, size, version = 'v2')` in `electron/disk-cache.ts`.
     - Have `getThumbnailCacheKey(filePath, mtime, size)` pass `'v3'` (`getContentCacheKey(filePath, mtime, size, 'v3')`).
     - Keep `getPreviewCacheKey(filePath, mtime, size)` on `'v2'` untouched.
2. **`electron/preview-cache.ts` (critical joint-generation fix!)**:
   - Currently `generatePreviewJpeg` writes jointly-derived thumbnails using the preview's `cacheKey` (`void writeCachedThumbnail(cacheKey, thumbBuf)` in **both** the `sharp` path and the `nativeImage` fallback path), which assumed `getPreviewCacheKey === getThumbnailCacheKey`.
   - Import `getThumbnailCacheKey` from `./thumbnail-cache.js` and pass `getThumbnailCacheKey(filePath, stats.mtimeMs, stats.size)` to `writeCachedThumbnail(...)` in both paths so jointly-derived `320×240` thumbnails land under the `v3` key.
3. Update `tests/unit/cache-keys.test.ts` / `thumbnail-cache.test.ts` / `preview-cache.test.ts` for the `320×240` dimensions and `v3` thumbnail key separation.

---

## Part 3: Contact Sheet / Grid View (`G`)

### 3.1 View Mode State & Smart Startup / Navigation Rules
Add `viewMode: 'loupe' | 'grid'` state in `src/App.tsx` (initialized to `'loupe'` before the first folder/file loads, then set by the load trigger below).

| Trigger | Resulting `viewMode` | Rationale |
| --- | --- | --- |
| App launched with a file path (`getInitialFilePath()` returns a file) | **`'loupe'`** | Double-clicking a photo in Explorer opens straight onto that photo. (Also keeps `shipcheck.cjs` and `bench-e2e.mjs` booting straight into Loupe!) |
| App launched without a file (restoring `lastFolder`) | **`'grid'`** | Launching Darkframe directly onto a folder opens the Contact Sheet overview. |
| Opening a single image while running (`File → Open Image`, dropping an image file, `onFileOpenedFromAssociation`) | **`'loupe'`** | User explicitly picked a single file to view. |
| Opening a **different** folder (`Browse`, dropping a folder, `Recent folder`, breadcrumb click, typed folder path) | **`'grid'`** | Opening a new folder lands on its Contact Sheet. |
| **Same-folder reload** (file watcher reload, manual Refresh, `F2` rename reload, batch rename/trash reload) | **Preserve current `viewMode`** | Never yank the user out of Loupe View into Grid View (or vice versa) during a refresh, rename, or external file change. |
| Pressing `G` or clicking Toolbar Grid button | **Toggle `'loupe'` ↔ `'grid'`** | Instant switch keeping `selectedIndex` and `selectedPaths` intact. |
| Pressing `Enter` or double-clicking a grid tile | **`'loupe'`** on that photo | Classic Lightroom / contact-sheet drill-down. |
| Pressing `P` (Picture Mode) or `Space` (Slideshow) while in Grid View | Switch to **`'loupe'`** and activate Picture Mode / Slideshow | Prevents a Picture-Mode-Grid conflict. |
| Pressing `Esc` in Grid View | Layered: (1) close modal/`TagEditor` → (2) collapse multi-selection (`selectedPaths.size > 1`) → (3) exit Grid View back to `'loupe'` → (4) stop slideshow / exit fullscreen / exit picture mode | Clean, predictable Escape stack. |

> **Implementation detail for `useDirectory.ts`:** `onLoaded` currently passes `(loadedPath: string)`. Extending the callback signature to `(loadedPath: string, info: { hasPreferredFile: boolean; isSameFolder: boolean }) => void` (or tracking `lastLoadedPathRef` + `preferredFilePath` in `App.tsx`) makes the "file → loupe, new folder → grid, same-folder reload → preserve" rule 100% deterministic with zero race conditions.

> **Test suite note (`tests/components/App.test.tsx`):** Existing `App.test.tsx` composition tests boot with `getInitialFilePath: () => Promise.resolve(null)` and `localStorage.setItem('pictureBrowser.lastFolder', '/a')`, which will now boot into **Grid View**! Update the Loupe-oriented composition tests in `App.test.tsx` (e.g., set `getInitialFilePath: async () => '/a/1.jpg'` in `makeApi` for Loupe tests, and add dedicated startup tests that explicitly pass `getInitialFilePath: async () => null` to verify folder → Grid and `getInitialFilePath: async () => '/a/1.jpg'` to verify file → Loupe).

### 3.2 Grid Density & Persistence
Persist `gridDensity: GridDensity` (`'small' | 'medium' | 'large'`, default `'medium'`) under `localStorage` key `'pictureBrowser.gridDensity'` via `usePersistedState` (with a validator falling back to `'medium'`):

| Density | Label | Target min tile width | Thumbnail box height (4:3 aspect) |
| --- | --- | --- | --- |
| `'small'` | `S` | `140px` | `105px` |
| `'medium'` | `M` | `190px` | `143px` |
| `'large'` | `L` | `260px` | `195px` |

- Optional `Ctrl+wheel` over the Grid steps density (`small ↔ medium ↔ large`, calling `event.preventDefault()` on a non-passive wheel listener) — feels natural alongside `Ctrl+wheel` zoom in Loupe View!

### 3.3 Layout & Minimal Chrome
When `viewMode === 'grid'` (and not empty-state without a folder):
- **Sidebar hides automatically** (`isHidden={isPictureMode || isSidebarCollapsed || viewMode === 'grid'}`) so there is no redundant 1-column filmstrip beside the grid.
- **Toolbar**:
  - Add one quiet `LayoutGrid` icon button in the toolbar action group (and in the compact `More` menu):
    - `aria-label="Grid view"`, `aria-pressed={viewMode === 'grid'}`, `title="Grid view (G)"`, disabled when `!loadedDirectoryPath && images.length === 0`.
    - Active accent highlight (`.toolbar-button-active`) when `viewMode === 'grid'`.
  - When `viewMode === 'grid'`, Loupe-only controls (`Fit mode` select, custom zoom input, Sharpen button) can stay disabled or muted (or unchanged — disabling Fit/Sharpen when in Grid View keeps the toolbar honest since they only affect the Loupe canvas; `Toggle sidebar` button also disables or switches back to Loupe + expands sidebar if clicked).
- **Slim Grid Header Bar (~36px)** at the top of `GridView`:
  - **Left**: status count (`142 images`, or `12 of 142` when filtered, plus `Cancel` button while `isLoading && contentStale`, mirroring `Sidebar`'s header).
  - **Center / Right**:
    - Inline **`/` filename search input** (wired to the exact same `filenameQuery` + `setFilenameQuery` and receiving `gridSearchRef` so pressing `/` in Grid View focuses it immediately!).
    - Compact **density segmented toggle** (`S` | `M` | `L`, `role="radiogroup"`, `aria-label="Grid size"`).
- **Empty & Loading States**:
  - When `images.length === 0` (no folder loaded, empty folder, filtered-empty, or initial loading): fall back cleanly to the existing empty-state UI (or render the same empty-state card inside Grid View for `filtered-empty` with `"Clear filters"` so the user can always recover from an empty filter without leaving Grid View!).
  - When `isLoading && contentStale`: render placeholder skeleton tiles in the grid (compositor-only shimmer, matching `Sidebar`).

### 3.4 Virtualized Multi-Column Grid (`src/components/GridView.tsx`)
Create a pure, testable helper module `src/utils/grid.ts` + a memoized `src/components/GridView.tsx`:

```ts
// src/utils/grid.ts
export type GridDensity = 'small' | 'medium' | 'large'
export interface GridMetrics {
  columns: number
  rowHeight: number
  rowStep: number
  rowCount: number
}
export interface GridVisibleRows {
  startRow: number
  endRow: number // exclusive
}

export function computeGridMetrics(containerWidth: number, density: GridDensity, itemCount: number): GridMetrics
export function computeVisibleRows(scrollTop: number, viewportHeight: number, rowStep: number, rowCount: number, overscanRows?: number): GridVisibleRows
export function moveGridIndex(currentIndex: number, itemCount: number, columns: number, direction: 'left' | 'right' | 'up' | 'down' | 'page-up' | 'page-down' | 'home' | 'end', pageRows?: number): number
```

**Virtualization contract:**
- `ResizeObserver` observes the scrollable `.grid-scroll` container and updates `containerWidth` / `viewportHeight` (guarded so unchanged dimensions don't re-render).
- Spacer container height = `Math.max(0, rowCount * rowStep - GRID_GAP)` so the scrollbar reflects the true total height.
- Visible items slice: `startIndex = startRow * columns`, `endIndex = Math.min(images.length, endRow * columns)`.
- Rendered inside a single `.grid-window` positioned via `transform: translateY(${startRow * rowStep}px)` with `grid-template-columns: repeat(${columns}, minmax(0, 1fr))` and `gap: ${GRID_GAP}px`.
- Memoized `GridTile = memo(...)` computes `getThumbnailUrl(image)` inside the tile (same perf pattern as `ThumbnailItem` in `Sidebar.tsx`), so unrelated state changes never re-render untouched tiles.
- **Scroll-to-selection**:
  - Track `lastScrolledKeyRef = useRef('')` keyed on `${selectedIndex}:${columns}:${rowStep}`.
  - On mount / entering Grid View: center the active photo's row in the viewport.
  - On keyboard navigation (`selectedIndex` changes while mounted): scroll minimally (`nearest` — if row top `< scrollTop`, set `scrollTop = rowTop`; if row bottom `> scrollTop + viewportHeight`, set `scrollTop = rowBottom - viewportHeight`). Never hijack manual user scrolling when `selectedIndex` didn't change!

### 3.5 Tile Visuals (`GridTile`)
- Aspect-preserving image well: `.grid-tile-thumb-wrap` with subtle dark surface (`--color-bg-inset`), fixed height per density, containing `<img className="grid-tile-image" src={thumbnailUrl} alt={image.name} loading="lazy" decoding="async" />` styled with **`object-fit: contain`** (never `cover` — no cropped portraits or panoramas!).
- Compact 1-line truncated filename below the image (`title={image.name}`).
- Compact tag row (only when tags exist): up to 2 tag chips + `+N` overflow badge (reusing `.thumbnail-tag` styling).
- Selection indicators:
  - **Active tile** (`isSelected`): crisp accent outline (`--color-accent`).
  - **Multi-selected tile** (`isMultiSelected`, when `selectedPaths.size > 1 && selectedPaths.has(image.path)`): inset accent ring + subtle top-right checkmark badge (`Check` icon from `lucide-react`) for instant visual scanning.
- Native drag-out (`draggable={Boolean(onItemDragStart)}`, `onDragStart` preventing default and invoking `onItemDragStart(image)`) and right-click `onContextMenu`.
- Expose `columns` back to `App.tsx` (via a ref or `onColumnsChange` callback) so `App.tsx`'s global 2D keyboard handler knows the current column count without coupling layout math into `App.tsx`.

### 3.6 Full 2D Keyboard & Workflow Integration (`src/App.tsx`, `src/components/HelpDialog.tsx`)
When `viewMode === 'grid'` and `!anyModalOpen`:
- **`ArrowLeft` / `ArrowRight`**: move `displaySelectedIndex` by `-1` / `+1`.
- **`ArrowUp` / `ArrowDown`**: move `displaySelectedIndex` by `-columns` / `+columns` (clamped cleanly at top/bottom row).
- **`Shift + ArrowLeft / ArrowRight / ArrowUp / ArrowDown`**: extend multi-selection range from `anchorPath` to the new index (updating `selectedPaths` to `filteredImages.slice(min, max + 1)` and moving active focus to the new index — matching Explorer/Lightroom 2D grid selection!).
- **`PageUp` / `PageDown`**: jump by visible page rows (`Math.max(1, Math.floor(viewportHeight / rowStep)) * columns`).
- **`Home` / `End`**: jump to `0` / `filteredImages.length - 1` (with `Shift+Home` / `Shift+End` extending selection!).
- **`Enter`**: switch to `'loupe'` on the active image.
- **`G`**: toggle `'loupe'` ↔ `'grid'`.
- **`Delete`**: if `selectedPaths.size > 1`, open the existing `Move N images to Trash?` batch confirmation modal (`setIsBatchTrashOpen(true)`); if 1 image, move active image to Trash as today. *(Actually making `Delete` with `selectedPaths.size > 1` open `isBatchTrashOpen` works great in Loupe too!)*
- **`/`**: focus the Grid search input (instead of expanding the hidden sidebar).
- **`T` / `Shift+T` / `Ctrl+A` / `Ctrl+C` / `F2`**: work identically in Grid View!
- **Typeahead**: typing printable single characters while `.grid-scroll` has focus jumps to the matching filename (same 800 ms auto-clearing prefix badge as `Sidebar.tsx`).
- **Batch bar & `TagEditor`**: already sit fixed at the bottom of `App.tsx` and work out of the box over Grid View!
- **Help dialog (`src/components/HelpDialog.tsx`)**: add `G` → `Toggle grid view`, `Enter` (in grid) → `Open image in viewer`, and note `↑ / ↓` in grid navigation.

---

## Part 4: Performance & Memoization Notes

- `GridView` is wrapped in `memo(GridView)` and only mounted when `viewMode === 'grid'`; `Viewer` is unmounted (or hidden — unmounting `Viewer` in Grid View avoids `Viewer`'s `ResizeObserver` / wheel listener / full-res image decode while browsing the grid, and remounting on `Enter` instantly serves the warm preview!).
- While in Grid View, `usePreviewWarmer` and `useNeighborPrefetch` should skip (passing `viewMode === 'grid' ? null : displaySelectedIndex` or an `enabled` guard) so browsing a 1,000-photo contact sheet doesn't waste CPU/disk warming 2560px full-screen previews while the user is only looking at `320×240` thumbnails!
- All callbacks passed to `GridView` (`handleSelectImage`, `handleOpenLoupeFromGrid`, `handleSidebarItemContextMenu`, `handleStartFileDrag`) stay referentially stable via `useCallback` / refs.

---

## Part 5: Acceptance Criteria & Test Plan

1. **Rebrand verification**:
   - `package.json`, `index.html`, `TitleBar`, `Viewer` empty state, `HelpDialog`, `menu.ts`, `App.tsx` document title, `shipcheck.cjs`, and `.github/workflows/ci.yml` all reflect **Darkframe** (`com.emil.darkframe`, `Darkframe-Setup-${version}.${ext}`).
   - Internal `package.json` `name` (`picture-browser`) and `pictureBrowser.*` `localStorage` keys remain unchanged for zero-loss upgrades.
2. **Thumbnail cache tests (`tests/unit/thumbnail-cache.test.ts`, `tests/unit/preview-cache.test.ts`, `tests/unit/cache-keys.test.ts`)**:
   - Canonical thumbnail size is `320×240`.
   - `getThumbnailCacheKey` uses `v3|` and differs from `getPreviewCacheKey` (`v2|`).
   - Joint thumbnail derivation inside `preview-cache.ts` writes under `getThumbnailCacheKey` (not the `v2` preview key).
3. **Grid geometry unit tests (`tests/unit/grid.test.ts`)**:
   - `computeGridMetrics` computes column counts across narrow/wide viewports and `small`/`medium`/`large` densities (minimum 1 column).
   - `computeVisibleRows` handles top, mid-scroll, bottom clamping, empty list, and overscan.
   - `moveGridIndex` handles `left`/`right`/`up`/`down`/`page-up`/`page-down`/`home`/`end`, including ragged last rows (moving down from col 3 when last row only has 2 items clamps safely to `itemCount - 1`).
4. **Grid component tests (`tests/components/GridView.test.tsx`)**:
   - Renders only the virtualized window of tiles for a large list (e.g. 500 items).
   - Single-click selects, `Ctrl+click` / `Shift+click` multi-selects, double-click calls `onOpenImage`, right-click calls `onItemContextMenu`.
   - Density toggle switches between `S`/`M`/`L` and calls `onDensityChange`.
   - Filename filter input updates query; `filtered-empty` shows empty state with Clear Filters button.
   - Multi-selected tiles show the multi-selected state/badge; tiles display tag chips when `tagIndex` is present.
5. **App composition tests (`tests/components/App.test.tsx`)**:
   - **Startup modes**: launching with `getInitialFilePath()` returning a file opens **Loupe View**; launching without an initial file (restoring `lastFolder`) opens **Grid View**.
   - **Same-folder reload**: watcher reload / rename reload while in Loupe View stays in **Loupe View** (never yanks back to Grid).
   - **`G` / `Enter` / double-click / `Esc`**: `G` toggles Loupe ↔ Grid; `Enter` or double-click in Grid opens Loupe on the selected photo; `Esc` collapses multi-selection first, then exits Grid to Loupe.
   - **2D navigation & `Shift+Arrow` selection**: `ArrowDown` moves by `columns`; `Shift+ArrowRight` / `Shift+ArrowDown` extends multi-selection and opens the batch bar.
   - **Cross-feature integration in Grid View**: `T` opens Quick Tag Editor, `Shift+T` opens Tag Filter, `Ctrl+A` selects all filtered tiles, `/` focuses Grid search, `Del` on multi-selection opens Batch Trash confirmation, `P` / `Space` switches back to Loupe and enters Picture Mode / Slideshow.
   - **Warming pause in Grid View**: `warmPreviews` does not run while `viewMode === 'grid'`.
6. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass cleanly with zero warnings/errors.
