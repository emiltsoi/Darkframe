# Design Doc: Side-by-Side Compare Mode (`C`)

**Target:** Next feature release (`v2.1.0` — **do not bump version, tag, or release until reviewed**)  
**Scope:** Add a single-folder Side-by-Side Compare Mode (`viewMode: 'compare'`) with synchronized zoom/pan, toggleable Sync Lock with clear UI hint (`L`), Left/Right active focus (`Tab`), Swap (`X`), preview→original hot-swap, shared Sharpen, EXIF tracking on the active pane, and seamless `T`/`Del`/`F2` culling.

---

## 1. Goals & Non-Goals

### Goals
- **Single-folder burst & near-duplicate culling**: compare any 2 photos side-by-side (`Left` = benchmark/select, `Right` = candidate) without dual-folder UI complexity.
- **60fps synchronized zoom & pan**: double-click an eye/detail on either pane to snap **both** panes to `100%` on that exact image point; drag or `Ctrl+wheel` to inspect in lockstep via rAF-coalesced direct DOM transforms.
- **Toggleable Sync Lock (`L`) with an unmistakable UI hint**: Locked by default (`Synced`); unlocking (`Independent`) lets the user align slightly different crops/framings, and re-locking preserves that relative pan offset while panning together.
- **Keyboard-first culling loop**: `C` to enter/exit, `Tab` to flip active pane, `←`/`→` to step candidates (skipping the opposite pane), `X` to swap Left ↔ Right, `S` for shared Sharpen, `T` to tag active pane, `I` for active pane's EXIF, `Del` to trash active pane and advance cleanly, `Enter` to open the active pane in Loupe View.
- **Zero visual bloat**: slim 36px Compare header (matching Grid View) + 50/50 split stage + compact 28px per-pane bottom info strip (filename · resolution · size · position · tags).

### Non-Goals
- No dual-folder / cross-directory comparison.
- No 3-up or 4-up comparison grid (2-up only).
- No inline camera-settings EXIF strip inside the pane footer — keep the per-pane bottom strip compact and let the existing `I` Photo Info drawer track the active pane.

---

## 2. View Mode & State Model

### 2.1 View Mode (`src/App.tsx`)
Extend `viewMode` to `'loupe' | 'grid' | 'compare'`:
- **Sidebar & `.content-grid` layout**: Hide `Sidebar` whenever `viewMode !== 'loupe'` (`isHidden={isPictureMode || isSidebarCollapsed || viewMode !== 'loupe'}`), and apply `content-grid-sidebar-collapsed` whenever `(isSidebarCollapsed || viewMode !== 'loupe') && !isPictureMode` so Compare spans 100% of the window width cleanly.
- **Unmount `Viewer` and `GridView`** when `viewMode === 'compare'` and mount `memo(CompareView)` (with the existing `ExifPanel` overlay still available inside `.viewer-panel` when `isExifOpen` is true).
- **Remember return mode (`returnViewModeRef`)**: When entering Compare from `'loupe'` or `'grid'`, record that mode so exiting via `C` or `Esc` returns where the user came from.

### 2.2 Path-Keyed Pane State (`src/App.tsx`)
Track the two compared photos **by path** (not array index) so re-sorts, metadata fills, watcher refreshes, and filtering never silently point a pane at the wrong photo:
- `compareLeftPath: string | null`
- `compareRightPath: string | null`
- `compareActiveSide: 'left' | 'right'` (defaults to `'right'` on entry so `←`/`→` immediately steps candidates against the Left benchmark!)
- Derive `compareLeftIndex` / `compareRightIndex` and `compareLeftImage` / `compareRightImage` from `filteredImages` via `useMemo`.
- **Keep `selectedIndex` synced to the active pane**: Whenever `compareActiveSide` or the active pane's image changes while `viewMode === 'compare'`, update `selectedIndex` to that image's absolute index in `images`. This automatically wires:
  - Window title (set to ``Compare: ${left.name} vs ${right.name} — Darkframe`` while in Compare Mode!)
  - `ExifPanel` (`I`) reading EXIF for the active pane
  - `T` (Quick Tag Editor), `Ctrl+C`, `F2`, and clean exit selection when leaving Compare Mode

### 2.3 Entry, Exit & Reconciliation Rules
| Trigger | Behavior |
| --- | --- |
| Enter Compare (`C`, Toolbar `Columns2` button, or Batch Bar `Compare` button) | Requires `filteredImages.length >= 2` (otherwise show toast `'Need at least 2 images to compare'`). If `selectedImages.length >= 2`, Left = `selectedImages[0].path`, Right = `selectedImages[1].path`. Otherwise Left = active image (`filteredImages[displaySelectedIndex]`), Right = `filteredImages[index + 1]` (or `filteredImages[index - 1]` if active is the last image). Set `compareActiveSide = 'right'`, collapse multi-selection to the active pane, and switch `viewMode = 'compare'`. |
| Exit via `C` or `Esc` | Layered `Esc`: (1) close modal/`TagEditor` → (2) exit Compare back to `returnViewModeRef.current` (`'loupe'` or `'grid'`), keeping `selectedIndex` on the active pane's photo. |
| Exit via `Enter` | Opens the active pane's photo directly in **`'loupe'`**. (Guard against focused `BUTTON`/`SELECT`, mirroring Grid View's `Enter` guard.) |
| Exit via `G` | Opens **`'grid'`** focused on the active pane's photo. |
| `P` (Picture Mode) or `Space` (Slideshow) in Compare | Switches to **`'loupe'`** on the active pane's photo and activates Picture Mode / Slideshow. |
| `F2` rename of Left or Right in Compare | Before calling `loadDirectory(loadedDirectoryPath, result.newPath)`, update `compareLeftPath` or `compareRightPath` from `oldPath` to `result.newPath` so the renamed photo stays in the same pane across the reload. |
| `Del` on active pane in Compare | Record the active pane's current filtered index and the opposite pane's path; trash `activeImage.path`; pick the next surviving distinct image (or previous if at end) for that pane; reload folder (`same-folder reload` preserves `'compare'`). If `< 2` images remain in `filteredImages`, automatically exit Compare to `returnViewModeRef.current`. |
| Filter/watcher removes Left or Right path while in Compare | A reconciliation effect checks `filteredImages`: if `filteredImages.length < 2`, exit Compare cleanly; if only one pane's path is missing, replace it with the nearest distinct image in `filteredImages`. |
| Opening a new folder / file while in Compare | Existing `onLoaded` smart rule applies automatically: new file → `'loupe'`, new folder → `'grid'`, same-folder reload → preserves `'compare'`. |

---

## 3. Pure Compare Logic (`src/utils/compare.ts`)

Keep all navigation, zoom, and pan math pure and unit-tested:

```ts
export type CompareSide = 'left' | 'right'
export type CompareFitMode = 'fit-screen' | 'actual' | 'custom'

export interface ComparePaneTransform {
  fitMode: CompareFitMode
  zoomPercent: number
  pan: { x: number; y: number }
}

export function stepCompareIndex(
  currentIndex: number,
  otherIndex: number,
  itemCount: number,
  delta: 1 | -1,
): number

export function resolveComparePairAfterRemoval(
  filteredPaths: string[],
  leftPath: string | null,
  rightPath: string | null,
  preferredSide: CompareSide,
  previousIndex: number,
): { leftPath: string; rightPath: string } | null

export function computeAnchoredComparePan(
  fracX: number,
  fracY: number,
  cursorX: number,
  cursorY: number,
  targetSize: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number }
```

- **`stepCompareIndex`**: walks from `currentIndex + delta` in `delta` direction, skipping `otherIndex`. If no valid index exists in that direction within `[0, itemCount - 1]`, returns `currentIndex` unchanged (never collapses onto `otherIndex`).
- **`resolveComparePairAfterRemoval`**: given the surviving `filteredPaths`, returns `null` if `< 2` remain; otherwise keeps intact side(s) and fills any missing side with the nearest distinct index to `previousIndex`.
- **`computeAnchoredComparePan`**: computes the clamped `{ x, y }` center-relative pan that places normalized image point `(fracX, fracY)` at `(cursorX, cursorY)` inside a pane of size `viewport`, using `getClampedPicturePan` from `src/utils/zoom.ts`.

---

## 4. Synchronized Zoom, Pan & Hot-Swap Architecture (`src/components/CompareView.tsx`)

### 4.1 Per-Pane Transform State & Sync Lock Semantics
Hold per-pane transforms `{ left: ComparePaneTransform, right: ComparePaneTransform }` inside `CompareView`, initialized to `{ fitMode: 'fit-screen', zoomPercent: 100, pan: { x: 0, y: 0 } }`, plus `isSynced: boolean` (default `true`).

- **When `isSynced === true` (`Synced`)**:
  - **Double-click on Pane A**:
    - If Pane A is already zoomed (`fitMode !== 'fit-screen'`): resets **both** panes to `fit-screen` with `pan: { x: 0, y: 0 }`.
    - Otherwise: reads `(fracX, fracY)` and `(cursorX, cursorY)` from Pane A's `<img>` and stage rects, switches **both** panes to `'actual'` (`100%`), and anchors `(fracX, fracY)` on **both** panes via `computeAnchoredComparePan` (using each pane's own natural size and viewport).
  - **`Ctrl+wheel` on either pane**: rAF-coalesced zoom delta applied to **both** panes (clamped `10%–800%`, switching from `'fit-screen'` to `'custom'` using each pane's current display zoom as base, anchored at cursor on both panes).
  - **Pointer drag (left mouse or 1-finger touch) & wheel pan while zoomed**:
    - Applies `(deltaX, deltaY)` to **both** panes' live pan refs (`leftLivePanRef`, `rightLivePanRef`), each clamped to its own pane's `getClampedPicturePan` bounds — **preserving any relative offset previously created while unlocked!**
    - Writes `style.transform = translate(x, y)` directly onto both `<img>` refs inside a single coalesced `requestAnimationFrame` — **zero React re-renders per drag/wheel tick**. Commits to React state on `pointerup` / quiet window (`150ms`), matching `useViewerTransform.ts`.
  - **Keyboard `1` / `4` and header `+` / `-` / `Fit` / `100%`**: applies to **both** panes.
- **When `isSynced === false` (`Independent`)**:
  - Pointer drag, wheel pan, `Ctrl+wheel`, and double-click apply **only to the pane under the pointer**.
  - Keyboard `1` / `4` and header zoom controls apply **only to `activeSide`**.
- **Switching image in a pane**:
  - When a pane changes to a different image (e.g. stepping Right with `→`), if `isSynced` is `true`, keep the current zoom/pan (just re-clamped to the new image's bounds!) — this is huge for burst culling, because you can zoom to 100% on a face and step `→` through 10 burst shots without losing your 100% zoom!
  - If `isSynced` is `false`, reset only the changed pane's pan to `{0, 0}` (keeping its zoom level re-clamped).

### 4.2 Preview → Original Hot-Swap per Pane
Each pane (`ComparePane`) uses `getDisplayImageUrl` from `src/utils/display.ts`:
- At `fit-screen`, loads `pbprev://` (2560px EXIF-rotated, ICC-preserved preview).
- When zoomed (`actual` or `custom` past preview resolution), switches `displayUrl` to `pbimg://` (full original).
- Holds the previous `renderedUrl` on-screen until the new `displayUrl` completes `onLoad` (reusing the same `isSamePreviewMetadataHydration` guard as `Viewer.tsx`), so zooming to 100% never blanks either pane.
- Applies `.viewer-image-sharpened` to both panes' `<img>` when `isSharpened` is `true` (sharing the single `<filter id="pb-sharpen">` in `App.tsx`).

---

## 5. Minimal Darkroom UI & Visual Hints

### 5.1 Slim Compare Header Bar (`~36px`, matching `.grid-header`)
```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Compare   [🔗 Synced]            [⇄ Swap]         [−] 100% [+] [Fit] [Done] │
└──────────────────────────────────────────────────────────────────────────┘
```
- **Sync Lock pill button** (clear visual hint per user request):
  - Locked: `<Link2 size={13} /> Synced` — subtle accent tint (`aria-pressed="true"`, `title="Zoom & pan locked together — click or press L to unlock"`).
  - Unlocked: `<Unlink2 size={13} /> Independent` — distinct muted/warm-amber border tint (`aria-pressed="false"`, `title="Zoom & pan independent — click or press L to sync"`).
  - Pressing `L` also shows a brief toast (`Zoom & pan synced` / `Zoom & pan independent`).
- **Swap button**: `<ArrowLeftRight size={13} /> Swap` (`title="Swap left & right (X)"`).
- **Zoom controls**: compact `-` / zoom readout (click toggles `Fit` ↔ `100%`, showing active pane's zoom) / `+` / `Fit` button + `Done` (`Esc`) button.

### 5.2 Split Panes & Per-Pane Footer (`~28px`)
- `.compare-split`: 2 equal columns (`grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)`) separated by a crisp `1px` `--color-border-subtle` center divider.
- **Active pane affordance**:
  - Subtle `2px` accent top bar (`.compare-pane-active`) + crisp corner badge (`A` on Left, `B` on Right — muted on inactive pane, accent-tinted on active pane) so the active target for `←`/`→`/`T`/`Del`/`I` is immediately scannable without distracting from the photo.
  - Clicking anywhere on a pane focuses that pane (`onFocusSide('left' | 'right')`).
- **Compact per-pane bottom info strip (`.compare-pane-bar`)**:
  - Position (`14 / 120`), bold truncated filename, resolution (`6000 × 4000`), file size (`8.4 MB`), and clickable tag chips (matching `.viewer-tag` styling — click toggles tag filter, same as Loupe).
  - Right-click anywhere on either pane opens the existing Context Menu targeting that pane's image!

### 5.3 Toolbar, Batch Bar & Help Dialog
- **Toolbar (`src/components/Toolbar.tsx`)**:
  - Add a quiet `Columns2` icon button right beside the `LayoutGrid` button (and in compact `More` menu): `aria-label="Compare"`, `aria-pressed={viewMode === 'compare'}`, `title="Compare side by side (C)"`, disabled when `filteredImages.length < 2` (or `!canCompare`).
- **Batch Bar (`src/App.tsx`)**:
  - Add a `Compare` button in the Batch Bar when `selectedImages.length >= 2` (opening Compare on `selectedImages[0]` and `selectedImages[1]`).
- **Help Dialog (`src/components/HelpDialog.tsx`)**:
  - Add `C` → `Compare side by side`, `Tab` (in compare) → `Switch active pane`, `X` (in compare) → `Swap left & right`, `L` (in compare) → `Toggle sync zoom & pan`.

---

## 6. Keyboard Map in Compare Mode (`viewMode === 'compare' && !anyModalOpen`)

| Key | Action |
| --- | --- |
| `C` | Exit Compare back to previous view (`loupe` / `grid`) on active pane |
| `Esc` | Exit Compare back to previous view (after any open modal / `TagEditor`) |
| `Enter` | Open active pane's image in Loupe View (yields to focused `BUTTON`/`SELECT`) |
| `G` | Switch to Grid View on active pane's image |
| `Tab` / `Shift+Tab` | Toggle active pane (`left` ↔ `right`), `event.preventDefault()` |
| `ArrowLeft` / `PageUp` | Step active pane backward (skipping opposite pane) |
| `ArrowRight` / `PageDown` | Step active pane forward (skipping opposite pane) |
| `X` | Swap Left ↔ Right images |
| `L` | Toggle Sync Lock (`Synced` ↔ `Independent`) + toast confirmation |
| `1` / `4` | `100%` actual size / `Fit` (both panes if synced, active pane if independent) |
| `S` | Toggle Sharpen (shared across both panes) |
| `T` | Open Quick Tag Editor for active pane's image |
| `Shift+T` | Open Tag Filter |
| `I` | Toggle Photo Info (EXIF) drawer (tracks active pane) |
| `F` | Toggle Fullscreen |
| `P` / `Space` | Switch to Loupe on active pane and enter Picture Mode / Slideshow |
| `F2` | Rename active pane's image (keeping it in the same pane) |
| `Delete` | Trash active pane's image and advance that pane (exit Compare if `< 2` remain) |
| `Ctrl+C` | Copy active pane's image to clipboard |

---

## 7. Acceptance Criteria & Test Plan

1. **Pure unit tests (`tests/unit/compare.test.ts`)**:
   - `stepCompareIndex`: skips opposite pane in both directions, clamps cleanly at boundaries without collapsing onto `otherIndex`.
   - `resolveComparePairAfterRemoval`: returns `null` when `< 2` remain, preserves intact pane, picks nearest distinct replacement when Left or Right is removed.
   - `computeAnchoredComparePan`: anchors `(fracX, fracY)` accurately and clamps to pane overflow bounds.
2. **Component tests (`tests/components/CompareView.test.tsx`)**:
   - Renders both Left and Right panes with filenames, resolutions, sizes, positions, and tag chips.
   - Sync Lock pill shows `Synced` (`aria-pressed="true"`) by default and flips to `Independent` (`aria-pressed="false"`) on click.
   - Clicking either pane focuses it (`onFocusSide`); clicking Swap calls `onSwap`; clicking Done calls `onExit`.
   - Double-click while synced zooms both panes to `100%` and hot-swaps to `pbimg://`; double-click again resets both to `Fit`.
   - Double-click while independent zooms only the clicked pane.
   - Pointer drag while synced updates both panes' `style.transform` via rAF without dropping relative unlocked offsets.
   - Shared `isSharpened` applies `.viewer-image-sharpened` to both panes' `<img>`.
   - Right-click on either pane invokes `onPaneContextMenu` with that pane's image.
3. **Composition tests (`tests/components/App.test.tsx`)**:
   - Pressing `C` from Loupe or Grid opens Compare with current + next image (or toast if `< 2` images).
   - Multi-selecting 2+ images and pressing `C` (or clicking Batch Bar `Compare`) opens Compare with the first 2 selected images.
   - `Tab` switches active pane; `←`/`→` steps only the active pane and skips the opposite pane; `X` swaps Left ↔ Right; `L` toggles Sync Lock and shows toast.
   - `Enter` exits Compare to Loupe on the active pane; `Esc` / `C` returns to the previous view (`loupe` or `grid`); `G` goes to Grid.
   - `I` Photo Info drawer updates EXIF when `Tab` switches active pane; `T` tags the active pane; `F2` renames the active pane and keeps it in place; `Del` trashes active pane and advances (or exits Compare when `< 2` remain).
   - `.content-grid` receives `content-grid-sidebar-collapsed` in Compare Mode (preventing the CSS Grid 1st-track width bug!).
4. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass cleanly with zero warnings/errors.
