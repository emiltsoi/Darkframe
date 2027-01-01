# Design Doc: iPhone Duo Safari Fixes & Inline Grid Subfolders (`v3.2.0`)

**Target:** `v3.2.0` (**do not bump version, tag, or release until reviewed**)  
**Scope:** Fix 3 real-hardware bugs captured on **iPhone Duo** (`v3.1.0` on Synology DS1821+):
1. `...` More popover broken native-pill styling, missing scroll, chevron `z-index` overlap, and path-bar button overflow (`IMG_0558`).
2. Sharpen slider turning images solid black in iOS Safari / WebKit (`IMG_0559`) — hide Sharpen on WebKit cleanly.
3. Unfolded portrait extended (`769–1100px`) toolbar misalignment into 3 broken rows with orphan `|` separator (`IMG_0559`).

Plus **inline subfolder navigation in Grid View** (zero interference with photo-browsing/virtualization logic) and **touch single-tap drill-in** in `FolderBrowserModal`.

---

## 1. Fix 1 — `...` More Popover, Z-Index & Path Bar (`src/styles.css`, `src/components/Toolbar.tsx`)

### 1.1 Menu Item Styling inside `.toolbar-more-section`
In `src/styles.css`, `.toolbar-more-popover > button` only matches direct children (`>`), leaving buttons inside `<div className="toolbar-more-section">` (`SORT BY`, `FIT`, `THEME`) unstyled so iOS Safari renders them as giant native bordered capsule pills.
- **Fix**: Apply the flat darkroom menu-row rules to **both** `.toolbar-more-popover > button` and `.toolbar-more-section > button` (explicit `appearance: none; -webkit-appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; border: 0; border-radius: var(--radius-md); background: transparent; color: var(--color-text-primary); font-size: var(--font-size-sm); text-align: left;`), with `.toolbar-button-active` applying `background: var(--color-accent-soft); color: var(--color-accent);`.

### 1.2 Scrollable Popover (Portrait & Landscape)
`.theme-popover` and `.toolbar-more-popover` currently have no `max-height` or overflow scrolling, clipping off-screen under `body { overflow: hidden }`.
- **Fix**: On `.theme-popover` and `.toolbar-more-popover`:
  ```css
  max-height: calc(100dvh - 68px - var(--safe-top) - var(--safe-bottom));
  max-width: calc(100vw - 16px - var(--safe-left) - var(--safe-right));
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  ```
- Keep menu row height clean on `@media (pointer: coarse)` (`min-height: 38px; min-width: 0;`) so rows stay thumb-friendly without bloating the menu taller than necessary.

### 1.3 Stacking Context: Toolbar Above Viewer Chevrons
Both `.toolbar` and `.viewer-nav-chevron` currently share `z-index: var(--z-sticky)` (`20`), so the viewer's `>` chevron paints on top of the open `...` popover.
- **Fix**: Raise `.toolbar` to `z-index: calc(var(--z-sticky) + 20)` (`40` — above `.viewer-nav-chevron` / `.viewer-zoom-hud` at `20`, below `.notification-stack` `75` and modals `100`).

### 1.4 Path-Bar Inline Button Containment on Coarse Pointers
In `src/styles.css`, `@media (pointer: coarse) { .toolbar button { min-width: 40px; min-height: 40px; } }` hits `.toolbar-breadcrumb-up`, `.toolbar-breadcrumb-segment`, `.toolbar-breadcrumb-edit`, and `.toolbar-path-btn` inside the `30–34px` `.toolbar-path-bar`, causing the Browse folder icon to overflow underneath the path bar on folded phones.
- **Fix**:
  - Replace the broad `.toolbar button` selector under `@media (pointer: coarse)` with explicit top-level toolbar controls:
    `.toolbar-sidebar-toggle, .toolbar-actions > .toolbar-button, .toolbar-more-wrap > .toolbar-button, .toolbar-theme-wrap > .toolbar-button, .toolbar-sharpen-wrap > .toolbar-button` (`min-width: 40px; min-height: 40px;`).
  - Keep `.toolbar-path-bar` `flex-wrap: nowrap; overflow: hidden;` with `height: 38px` on `@media (pointer: coarse)`, and size `.toolbar-path-btn` / `.toolbar-breadcrumb-up` / `.toolbar-breadcrumb-edit` to `min-width: 32px; min-height: 32px; height: 32px;` so they sit cleanly centered inside `.toolbar-path-bar` with zero overflow or wrapping.
  - Also on `.toolbar-slim` (`<= 768px`), hide the duplicate `Filter by tags` / `Filter favorites` / `Compare` / `Grid view` items inside the More popover if they are already visible right in the slim top bar (keeping `Sort by`, `Fit`, `Picture mode` only when non-touch or omit if redundant, `Photo info`, `Slideshow settings`, `Sharpen` if supported, `Theme`, `Help`) so the mobile `...` menu stays crisp and short! *(Note: keep existing `Toolbar.test.tsx` assertions green — only hide items inside More when `isSlim` if no test asserts them there; check tests first!)*

---

## 2. Fix 2 — Hide Sharpen on iOS / WebKit (`src/utils/sharpen.ts`, `src/App.tsx`, `src/components/Toolbar.tsx`, `src/components/HelpDialog.tsx`)

WebKit (iOS Safari, iPadOS Safari, macOS Safari, and all iOS browsers) suffers from a compositor bug where CSS `filter: url(#pb-sharpen)` using `<feConvolveMatrix>` renders high-resolution `<img>` surfaces solid black.

### 2.1 Capability Detection (`src/utils/sharpen.ts`)
Add a pure, unit-testable helper:

```ts
/**
 * True on Chromium/Electron/Firefox where SVG <feConvolveMatrix> composites
 * reliably on high-res photos; false on Safari and all iOS/iPadOS browsers
 * (WebKit), where dynamic feConvolveMatrix filters can render solid black.
 */
export function supportsSvgSharpen(
  userAgent: string = typeof navigator !== 'undefined' ? (navigator.userAgent ?? '') : '',
  maxTouchPoints: number = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0,
): boolean {
  if (!userAgent) return true
  if (/Electron|Firefox/i.test(userAgent)) return true
  if (/iPhone|iPad|iPod/i.test(userAgent)) return false
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return false
  if (/AppleWebKit/i.test(userAgent) && !/Chrome|Chromium|Edg/i.test(userAgent)) return false
  return true
}
```

### 2.2 Gating Across App, Toolbar & HelpDialog
- In `src/App.tsx`:
  - Compute `const supportsSharpen = useMemo(() => supportsSvgSharpen(), [])`.
  - Compute `const effectiveSharpened = supportsSharpen && isSharpened` — pass `isSharpened={effectiveSharpened}` to `Viewer`, `CompareView`, and `Toolbar` (so a persisted `pictureBrowser.sharpen = true` in `localStorage` can **never** apply `.viewer-image-sharpened` on WebKit!).
  - Do not render the `<svg className="svg-filter-defs">` element when `!supportsSharpen`.
  - Keyboard `S` is a no-op when `!supportsSharpen`.
  - Pass `supportsSharpen={supportsSharpen}` to `Toolbar` and `HelpDialog`.
- In `src/components/Toolbar.tsx`:
  - Add optional `supportsSharpen?: boolean` (default `true` so existing desktop & test compositions stay unchanged).
  - Hide `.toolbar-sharpen-wrap` (desktop) and `.toolbar-more-sharpen` (compact/slim More popover) when `!supportsSharpen`.
- In `src/components/HelpDialog.tsx`:
  - Add optional `supportsSharpen?: boolean` (default `true`).
  - Hide the `'Toggle sharpen'` row when `!supportsSharpen`.

---

## 3. Fix 3 — Unfolded Portrait (`769–1100px`) Toolbar Alignment (`src/styles.css`)

In `@media (max-width: 1100px)` (`src/styles.css`), `.toolbar-controls { width: 100%; }` forced a 3-row stack with an orphaned `.toolbar-separator` (`|`) stranded on Row 3 left while `.toolbar-actions` floated on Row 3 right (`IMG_0559`).

- **Fix** in `@media (max-width: 1100px)`:
  ```css
  @media (max-width: 1100px) {
    .toolbar {
      flex-wrap: wrap;
      align-items: center;
      row-gap: 6px;
    }

    /* Row 1: sidebar toggle (if present) + path bar share one clean row. */
    .toolbar-path-bar {
      flex: 1 1 calc(100% - 56px);
      min-width: 0;
    }

    /* Never strand a 1px divider on its own wrapped row. */
    .toolbar-separator {
      display: none;
    }

    /* Row 2: Sort/Fit/Size on the left + Action icons on the right on ONE row. */
    .toolbar-controls {
      width: auto;
      flex: 0 1 auto;
      flex-wrap: wrap;
    }

    .toolbar-actions {
      margin-left: auto;
      flex-shrink: 0;
    }
  }
  ```
- Inside `@media (max-width: 768px)` (folded phone `.toolbar-slim`):
  - Keep `.toolbar { flex-wrap: nowrap; align-items: center; gap: 4px; }` and `.toolbar-path-bar { flex: 1 1 auto; min-width: 0; }` so the folded phone stays a clean single row!

---

## 4. Inline Subfolder Navigation in Grid View & Touch Folder Browser (`src/App.tsx`, `src/components/GridView.tsx`, `src/components/FolderBrowserModal.tsx`, `src/styles.css`)

### 4.1 Zero-Interference Subfolder Data Flow (`src/App.tsx`)
- Keep `subfolders: SubdirectoryEntry[]` and `parentFolder: string | null` **completely separate** from `images[]` / `filteredImages[]`.
- Whenever `loadedDirectoryPath` changes (and `isAuthReady` + `api?.listSubdirectories`), fetch `api.listSubdirectories(loadedDirectoryPath)` with stale-response cancellation, storing `subfolders = result.dirs` and `parentFolder = result.parent`. Reset to `[]` / `null` if `listSubdirectories` is unavailable or fails.
- Pass `subfolders={subfolders}`, `parentFolder={parentFolder}`, and `onNavigateToFolder={handleOpenRecentFolder}` (or a dedicated `handleNavigateToSubfolder` calling `void loadDirectory(path)`) to `GridView`.
- **Zero interference guarantees**: `images`, `filteredImages`, `selectedIndex`, `selectedPaths`, Loupe, Compare, Slideshow, Tag Filter, Favorites Filter, `"N images"` status count, and GridView's virtualized `rowStep`/`scrollTop` are 100% photo-only and untouched!

### 4.2 GridView Rendering (`src/components/GridView.tsx`)
Add optional props (all safe defaults so existing tests/desktop compositions stay untouched):
```ts
subfolders?: SubdirectoryEntry[]
parentFolder?: string | null
onNavigateToFolder?: (path: string) => void
```
Two clean layouts:
1. **Folder has photos (`images.length > 0`) AND `subfolders.length > 0` (and `!showSkeleton`)**:
   - Render a sleek 1-row horizontally scrollable `.grid-subfolder-strip` (`role="navigation" aria-label="Subfolders"`) **between `.grid-header` and `.grid-scroll`** (outside `.grid-scroll`, so virtualization math never shifts!).
   - Each subfolder renders as a compact pill button (`<Folder size={13} /> <span>{dir.name}</span>`) whose single click/tap calls `onNavigateToFolder(dir.path)`.
   - When `subfolders.length === 0`, render nothing (`0px`).
2. **Folder has ONLY subfolders and 0 photos (`plainEmpty && subfolders.length > 0 && onNavigateToFolder`)**:
   - Instead of the `"No images in this folder"` empty-state card, render `.grid-subfolder-cards` — a responsive Darkroom card grid of folder tiles (each `Folder` icon + folder name, comfortable ≥ `44px` touch target, single click/tap opens straight into that folder!).
   - If `parentFolder !== null`, optionally include a quiet `Up one level` pill/header button above the folder cards so users can bounce back up effortlessly.
   - When `plainEmpty && subfolders.length === 0`, keep the existing `"No images in this folder"` empty-state card unchanged!
   - When `filteredEmpty` (active filters/search hiding photos), keep the existing `"No matching images"` + `"Clear filters"` card unchanged (and still show `.grid-subfolder-strip` if subfolders exist or hide it cleanly while filtered — hiding `.grid-subfolder-strip` during active search/filters keeps filtered results focused).

### 4.3 Touch Single-Tap Drill-In in `FolderBrowserModal` (`src/components/FolderBrowserModal.tsx`)
- Add optional `isTouch?: boolean` prop (passed from `App`).
- When `isTouch` is `true`, tapping a `.folder-browser-item` calls `drillIn(entry)` immediately on single tap (`onClick`) instead of requiring a double-tap. Desktop (`!isTouch`) keeps single-click highlight + double-click / `Enter` drill-in unchanged.

---

## 5. Seams & Interaction Matrix

| Seam | Interaction / Edge Case | Required Behavior |
| --- | --- | --- |
| **Desktop Electron × Safari/WebKit Sharpen** | Desktop Electron (`Electron` in UA) vs iPhone/iPad/macOS Safari | `supportsSvgSharpen()` returns `true` on Electron/Chrome/Edge/Firefox/`happy-dom` (zero desktop change) and `false` on Safari/iOS/iPadOS. Even if `localStorage` has `pictureBrowser.sharpen = true`, `effectiveSharpened = supportsSharpen && isSharpened` ensures `.viewer-image-sharpened` is NEVER applied on WebKit. |
| **Popover Buttons × Coarse Pointer Targets** | `.toolbar-more-section > button` vs `.toolbar-path-bar` inline buttons on iPhone Duo | Coarse-pointer `40×40` rule targets only top-level toolbar icon buttons, never overflowing `.toolbar-path-bar` buttons. Popover menu items inside `.toolbar-more-section` inherit flat menu-row styling (`appearance: none; border: 0; background: transparent`), never native iOS oval buttons. |
| **Toolbar Stacking × Viewer Chevrons & Modals** | Opening `...` menu in Loupe on touch screens | `.toolbar` (`z-index: 40`) sits above `.viewer-nav-chevron` (`20`) so chevrons never bleed over the popover, and below `.notification-stack` (`75`) and modals (`100`). Popover scrolls internally (`max-height: calc(100dvh - 68px - var(--safe-top) - var(--safe-bottom)); overflow-y: auto;`) in both portrait and landscape. |
| **Unfolded iPhone Duo (`769–1100px`) × Folded Phone (`<= 768px`)** | Unfolding/folding mid-session | At `769–1100px`, `.toolbar-separator` is hidden and `.toolbar-controls` + `.toolbar-actions` sit cleanly on Row 2 (2 rows max, never 3 with orphan `|`). At `<= 768px`, `.toolbar` stays a single row (`flex-wrap: nowrap`) with `.toolbar-controls` hidden. |
| **Grid Subfolders × Virtualization & Photo Navigation** | Folder with 10 subfolders + 500 photos | `.grid-subfolder-strip` mounts *between* `.grid-header` and `.grid-scroll` — outside the scroll container — so `rowStep`, `scrollTop`, `selectedIndex`, `selectedPaths`, Loupe, Compare, Slideshow, and `"500 images"` count are 100% unaffected. |
| **Grid Subfolders × Root Photo Library (0 Direct Photos)** | Opening `/photos` containing only `2024/`, `2025/`, `2026/` | `plainEmpty && subfolders.length > 0` renders tappable `.grid-subfolder-cards` instead of `"No images in this folder"`. Tapping `2026` navigates directly into `/2026`. |
| **Grid Subfolders × Touch Select Mode & Active Filters** | User enters Touch `Select` mode or types a filename filter | Subfolder pills/cards are never selectable into `selectedPaths`; `.grid-subfolder-strip` hides when `hasQuery || hasActiveFilters` or `isTouchSelectMode` so culling stays uncluttered. |
| **Stale Subfolder Fetch × Fast Navigation** | User taps `/2026` then immediately `/2025` | `App.tsx`'s `listSubdirectories` `useEffect` uses a `cancelled` flag and clears `subfolders` on folder switch so stale children from `/2026` never flash inside `/2025`. |

---

## 6. Suggested Commit Split

Single clean commit (or 2 small commits: Commit 1 = the 3 iPhone Duo Safari fixes; Commit 2 = Inline Grid subfolders + touch FolderBrowserModal drill-in) — either is fine, whichever keeps diffs cleanest.

---

## 7. Acceptance Criteria & Test Plan

1. **WebKit Sharpen capability tests (`tests/unit/sharpen.test.ts`, `tests/components/Toolbar.test.tsx`, `tests/components/App.test.tsx`)**:
   - `supportsSvgSharpen` returns `false` for iPhone Safari, iPadOS desktop-mode Safari (`Macintosh` + `maxTouchPoints: 5`), macOS Safari, and iOS Chrome (`CriOS`); returns `true` for Electron, desktop Chrome, Edge, Firefox, and empty/default UA.
   - `Toolbar` with `supportsSharpen={false}` hides both the desktop sharpen trigger and the compact/slim More menu sharpen section.
   - `HelpDialog` with `supportsSharpen={false}` hides `'Toggle sharpen'`.
   - When `supportsSharpen` is `false`, even with `pictureBrowser.sharpen = true` persisted in `localStorage`, `Viewer` does not get `.viewer-image-sharpened` and pressing `S` is a no-op.
2. **Inline Grid Subfolders & Touch Folder Browser tests (`tests/components/GridView.test.tsx`, `tests/components/FolderBrowserModal.test.tsx`, `tests/components/App.test.tsx`)**:
   - `GridView` with `images = []` and `subfolders = [{ name: '2026', path: '/2026' }]` renders folder cards (not `"No images in this folder"`), and clicking a card calls `onNavigateToFolder('/2026')`.
   - `GridView` with both `images` and `subfolders` renders `.grid-subfolder-strip` above `.grid-scroll`, keeps photo count (`"2 images"`) purely photo-based, hides the strip when `hasActiveFilters` or `isTouchSelectMode` is true, and clicking a pill calls `onNavigateToFolder`.
   - `FolderBrowserModal` with `isTouch={true}` drills in on single click; with `isTouch={false}` keeps single-click highlight + double-click drill-in.
   - `App` composition in web mode fetches `listSubdirectories` for the loaded folder and navigates into a subfolder when tapped in Grid View.
3. **Full validation gate**:
   - `npm run typecheck`, `npm run lint` (0 errors, 0 warnings), `npm run test:run`, `npm run build`, and `npm run build:server` all pass cleanly.
