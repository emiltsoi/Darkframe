# Design Doc: Mobile, Tablet & iPhone Duo Safari Optimization (Phase 2)

**Target:** Next release (`v3.1.0` — **do not bump version, tag, or release until reviewed**)  
**Primary Devices:** **iPhone Duo** (late-2026 foldable dual-screen iPhone in Safari — both **folded cover screen** and **unfolded dual/tablet screen** + live fold/unfold transitions), standard iPhones, and iPads in Safari & Home-Screen PWA mode.  
**Scope:** Make Darkframe Web feel like a native darkroom photo app on touch Safari — without regressing a single pixel or keyboard flow on Desktop Electron or desktop browsers.

---

## 1. Goals & Non-Goals

### Goals
- **iOS/iPadOS Safari PWA & Viewport Fidelity**: `100dvh` + `viewport-fit=cover` + `env(safe-area-inset-*)` + Web App Manifest (`display: standalone`) + `180×180` Apple Touch Icon from Darkframe's Concept C logo so "Add to Home Screen" gives true edge-to-edge fullscreen (since iPhone Safari blocks `Element.requestFullscreen()` on `<div>`).
- **iPhone Duo Posture-Aware Layout (Folded ↔ Unfolded)**:
  - **Folded (~380–440px portrait)**: Phone layout — defaults to **Grid View** on folder open, Sidebar collapsed by default (slide-over overlay when toggled), slim top bar + one-thumb Loupe bottom culling bar, EXIF + Histogram as a **bottom sheet**, Compare stacked **Top / Bottom**.
  - **Unfolded (~720–900px dual canvas / tablet)**: Seamless live reflow via `ResizeObserver` without losing selection, filters, or Compare pair — Grid expands to 4–5 columns, EXIF + Histogram becomes a side drawer, and **Compare Mode (`A | B`) sits Side-by-Side across the fold** (progressively enhanced with CSS `horizontal-viewport-segments: 2` + `env(viewport-segment-*)` crease alignment!).
- **Native-Feeling Touch Gestures (Loupe & Compare)**:
  - **Loupe**: 1-finger swipe prev/next (at fit), 1-finger pan (zoomed), 2-finger pinch-zoom, **pointer-driven double-tap zoom (`Fit ↔ 100%` at tap point)**, and **single-tap to toggle immersive chrome hide** (iOS Photos muscle memory).
  - **Compare**: `touch-action: none`, **2-finger pinch-zoom** (synchronized across both halves of iPhone Duo when Sync Lock is on, independent when unlocked!), 1-finger pan, and **pointer-driven double-tap zoom**.
  - Eliminate all Safari traps: prevent Safari `gesturestart` page zoom on stages, disable `-webkit-touch-callout` on stages/tiles, set `16px` input font-size on coarse pointers to block Safari focus auto-zoom, and size touch targets ≥ `40–44px`.
- **Touch Multi-Select in Grid View**: Add a `"Select"` mode toggle in the Grid header on touch/mobile viewports so users can batch-favorite or batch-tag without `Ctrl`/`Shift`.

### Non-Goals
- No native iOS wrapper app (Capacitor/Swift) — Safari + Add-to-Home-Screen PWA only.
- No offline photo caching / Service Worker image storage (keep Safari's HTTP cache + server's `immutable` headers).
- No changes to Electron desktop default view, toolbar layout, or keyboard shortcuts.

---

## 2. Viewport, Safe Areas & iOS Safari PWA (`index.html`, `public/`, `src/styles.css`)

### 2.1 PWA Assets (`public/`)
Generate from existing `build/icon.png` (using `sharp` during implementation and commit the 3 small static PNGs under `public/` so Vite copies them verbatim to `dist/`):
- `public/apple-touch-icon.png` (`180×180`, opaque `#0b0c0e` dark background behind the Concept C icon so iOS never adds a white matte).
- `public/icon-192.png` (`192×192`).
- `public/icon-512.png` (`512×512`).
- `public/manifest.webmanifest`:
  ```json
  {
    "name": "Darkframe",
    "short_name": "Darkframe",
    "description": "Fast darkroom photo viewer",
    "start_url": "./",
    "display": "standalone",
    "background_color": "#0b0c0e",
    "theme_color": "#0b0c0e",
    "icons": [
      { "src": "./icon-192.png", "sizes": "192x192", "type": "image/png" },
      { "src": "./icon-512.png", "sizes": "512x512", "type": "image/png" }
    ]
  }
  ```

### 2.2 `index.html` Head Tags
Update `index.html` (using **relative** `./` paths so Electron's `file://` loader never logs a root-path 404!):
```html
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="theme-color" content="#0b0c0e" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="Darkframe" />
<link rel="manifest" href="./manifest.webmanifest" />
<link rel="apple-touch-icon" href="./apple-touch-icon.png" />
```
- **Dynamic `theme-color` sync (`src/App.tsx`)**: When theme switches (`obsidian` / `darkroom` / `mid-gray`), update `<meta name="theme-color">` content to match `cfg.titleBarColor` so Safari's top/bottom chrome blends seamlessly into all 3 themes.
- **No `maximum-scale=1` / `user-scalable=no`**: Keep accessibility pinch zoom intact outside image stages; prevent zoom *only* inside `.viewer-stage` and `.compare-pane-stage`.

### 2.3 `100dvh` & Safe-Area Insets (`src/styles.css`)
- Replace every `100vh` rule with `100vh; height: 100dvh;` (and `max-height: 100dvh`, `calc(100dvh - 48px)`).
- Define safe-area CSS custom properties on `:root`:
  ```css
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-right: env(safe-area-inset-right, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
  --safe-left: env(safe-area-inset-left, 0px);
  ```
- Apply `--safe-top` / `--safe-left` / `--safe-right` to `.toolbar` (in web mode) and `--safe-bottom` to bottom bars, `.exif-panel` bottom sheet, `.batch-bar`, and `.toast-stack` so nothing collides with the Dynamic Island, fold bezel, or Home Indicator.

---

## 3. Responsive Viewport Hook & Mobile Default View (`src/hooks/useViewport.ts`, `src/App.tsx`)

### 3.1 Pure Viewport Posture Hook (`src/hooks/useViewport.ts`)
Lightweight `matchMedia`-backed hook (cleanly testable in `happy-dom`, zero layout thrashing):

```ts
export interface ViewportState {
  /** Narrow phone viewport (max-width: 768px) — e.g. iPhone or folded iPhone Duo. */
  isMobile: boolean
  /** Coarse primary pointer (touch screen — iPhone, folded/unfolded iPhone Duo, iPad). */
  isTouch: boolean
  /** Portrait orientation (height > width). */
  isPortrait: boolean
}

export function useViewport(): ViewportState
```

- Uses `window.matchMedia('(max-width: 768px)')`, `window.matchMedia('(pointer: coarse)')`, and `window.matchMedia('(orientation: portrait)')` with `change` listeners (safely defaulting all to `false` when `window.matchMedia` is unavailable in unit tests).

### 3.2 Mobile Default Landing & Posture Transitions (`src/App.tsx`)
- **Default view on mobile web**: When `isWebMode && isMobile` on initial folder load (no `?file=` parameter), default `viewMode` to `'grid'` and start with `isSidebarCollapsed = true`. Desktop Electron and wide desktop browsers (`!isMobile`) keep their exact existing defaults unchanged!
- **Fold ↔ Unfold transitions (iPhone Duo)**:
  - Never reset `viewMode`, `selectedIndex`, `compareLeftPath`/`compareRightPath`, or filters when `isMobile` / `isPortrait` flips mid-session!
  - Only collapse Sidebar automatically if transitioning into `isMobile` while in Loupe so the 280px sidebar doesn't suddenly swallow 70% of the folded cover screen.
  - When tapping a thumbnail in mobile Grid View, open it directly in **Loupe** (`onOpenImage` on single-tap in non-select mode — see §6.2!).
  - When in mobile Loupe, tapping the Grid button (or Back-to-Grid button in the top bar) returns cleanly to Grid View at the exact selected photo.

---

## 4. iOS Safari Touch Gestures (`src/hooks/useViewerTransform.ts`, `src/components/Viewer.tsx`, `src/components/CompareView.tsx`)

### 4.1 Loupe: Pointer-Driven Double-Tap, Single-Tap Immersive Toggle & Safari Gesture Guard (`src/hooks/useViewerTransform.ts`)
Because iOS Safari suppresses synthetic `dblclick` when `touch-action: none` is set:
- Add optional `onStageTap?: () => void` to `UseViewerTransformOptions`.
- Extract shared `toggleZoomAtPoint(clientX?: number, clientY?: number)` from `handleViewerDoubleClick`.
- Track touch taps on `event.pointerType === 'touch'` ONLY (zero change to mouse behavior!):
  1. On first touch `pointerdown`: record `touchTapRef.current = { pointerId, startX, startY, startTime: performance.now(), moved: false, multiTouch: false, interactiveTarget }`, where `interactiveTarget` is true if `(event.target as Element | null)?.closest('button, a, input, select, .viewer-info-bar, .viewer-zoom-hud, .viewer-nav-chevron, .exif-panel')`.
  2. If `activePointers.size >= 2`: set `touchTapRef.current.multiTouch = true` (a pinch never fires tap or double-tap).
  3. On `pointermove`: if `Math.hypot(dx, dy) > 10`, set `moved = true`.
  4. On `pointercancel`: clear `touchTapRef.current` and any pending tap timer.
  5. On `pointerup` (when `touchTapRef.current?.pointerId === event.pointerId` and `!moved && !multiTouch && !interactiveTarget` and `elapsed < 350`):
     - If `lastTapRef.current` exists within `300ms` and `Math.hypot(x - last.x, y - last.y) < 36`:
       - Clear pending single-tap timer, clear `lastTapRef.current`.
       - Record `lastTouchDoubleTapAtRef.current = performance.now()` (so `handleViewerDoubleClick` ignores any synthetic browser `dblclick` within `400ms` — zero double-toggle bug!).
       - Call `toggleZoomAtPoint(event.clientX, event.clientY)`.
     - Else:
       - Store `lastTapRef.current = { x, y, time }`.
       - If `onStageTap` is provided, arm a `260ms` timeout calling `onStageTap()` (cancelled automatically if the second tap arrives or on unmount!).
- **Safari `gesturestart` guard**: Attach a non-passive `gesturestart` listener (`event.preventDefault()`) on `viewerStageRef` while mounted so iOS Safari never hijacks a 2-finger pinch on the photo into Safari page zoom.

### 4.2 Compare Mode: 2-Finger Pinch-Zoom & Touch Double-Tap (`src/components/CompareView.tsx`)
- Add `touch-action: none; -webkit-touch-callout: none; user-select: none;` to `.compare-pane-stage` (and non-passive `gesturestart` `preventDefault()` on both pane stages).
- Track `activePointers: Map<number, { x: number; y: number }>` per pane inside `CompareView`:
  - **1 finger**: existing pan drag when zoomed (`isZoomed`), plus touch tap tracking (same `300ms` / `36px` / `10px` thresholds as Loupe):
    - Single tap on an inactive pane focuses that pane (`onFocusSide(side)`).
    - Double-tap on either pane toggles `Fit ↔ 100%` via `togglePaneZoomAtPoint(side, clientX, clientY)` (with `400ms` synthetic `dblclick` dedup so desktop/non-iOS browsers never toggle twice!).
  - **2 fingers**: cancel pan drag, record `initialDistance` & `initialScale` (using `transformsRef.current[side].scale`), and on `pointermove` compute `nextScale = clamp(initialScale * (dist / initialDistance), MIN_SCALE, MAX_SCALE)` anchored at the midpoint `(midX, midY)` via the existing `applyZoom(side, nextScale, midX, midY)` — automatically zooming **both panes in lockstep** when `isSynced` is `true`, or only that pane when unlocked!

---

## 5. Mobile, Tablet & iPhone Duo UI Chrome

### 5.1 Immersive Chrome Toggle in Mobile Loupe (`src/App.tsx`, `src/components/Toolbar.tsx`, `src/components/Viewer.tsx`)
- Add `isMobileChromeHidden: boolean` state in `src/App.tsx` (reset to `false` when leaving Loupe, opening any modal, or switching off mobile/touch).
- Single-tap on the photo in touch Loupe (`isWebMode && isTouch`) toggles `isMobileChromeHidden`:
  - When `true`: smoothly fades/slides out the Top Toolbar, Loupe `.viewer-info-bar`, `.viewer-zoom-hud`, and the Mobile Bottom Action Bar — leaving 100% pure photo on black canvas (tap anywhere to bring chrome back!).
  - Keep desktop `isPictureMode` untouched.

### 5.2 Mobile Loupe Bottom Culling Bar (`src/components/MobileActionBar.tsx` + `src/styles.css`)
Rendered ONLY in **web + touch + Loupe** (`isWebMode && isTouch && viewMode === 'loupe' && selectedImage && !isMobileChromeHidden`):
- Fixed/flex bar docked at the bottom of the viewer with `padding-bottom: max(8px, var(--safe-bottom))` — comfortable 44×44px thumb buttons:
  1. **Favorite (`Star`)** — filled warm `--color-favorite` amber when starred (hidden if `readOnly`).
  2. **Tag (`Tag`)** — opens `TagEditor` (with small count dot if image has tags; hidden if `readOnly`).
  3. **Compare (`Columns2`)** — enters Compare Mode (disabled when `filteredImages.length < 2`).
  4. **Info (`Info`)** — toggles EXIF + Histogram (bottom sheet when folded, side drawer when unfolded).
  5. **Rotate (`RotateCw`)** — 90° CW non-destructive rotation.
  6. **Download (`Download`)** — downloads original file.
- When `MobileActionBar` is shown in mobile Loupe (`isWebMode && isTouch`), keep `.viewer-info-bar` compact (filename + position + tag pills only, hiding duplicate desktop action icon buttons) and hide the floating `.viewer-zoom-hud` on narrow portrait phones (`<= 768px`) since pinch + double-tap own zoom there (keeping it on unfolded/tablet `> 768px`).

### 5.3 Slim Mobile Top Toolbar (`src/components/Toolbar.tsx`, `src/styles.css`)
- Lower / add a responsive compact tier for narrow screens (`<= 768px`, and `isCompact` already switches below compact width):
  - Hide desktop-only width hogs on `<= 768px`: Zoom % input, Fit dropdown, Thumbnail-size dropdown (move Fit & Sort into the `More` popover menu so they remain 1 tap away!).
  - Keep visible in the slim mobile top bar:
    - **Browse / Folder button** (opens `FolderBrowserModal`)
    - **Compact folder title / breadcrumb** (current folder name, clickable to open Folder Browser or parent)
    - **Grid ↔ Loupe toggle** (`LayoutGrid` / `Image`)
    - **Favorites filter (`Star`)** when `favoriteCount > 0 || favoritesOnly`
    - **Tag filter (`Tags`)** when `hasTagIndex`
    - **More (`MoreHorizontal`)** overflow menu (Sort field/direction, Fit mode, Sharpen, Theme, Slideshow, Help).
  - Ensure all visible mobile toolbar buttons have `min-width: 40px; min-height: 40px;` on `@media (pointer: coarse)`.

### 5.4 iPhone Duo Compare Mode Posture & Fold-Crease Alignment (`src/components/CompareView.tsx`, `src/styles.css`)
- **Folded portrait (`@media (max-width: 768px) and (orientation: portrait)`)**:
  - `.compare-stages` stacks **Top / Bottom**: `grid-template-columns: 1fr; grid-template-rows: 1fr 1fr;`.
  - `.compare-bar` wraps cleanly / stays compact with 40px touch buttons for Sync Lock (`L`), Swap (`X`), Prev/Next active pane buttons (`ChevronLeft` / `ChevronRight` — super important on touch since phones have no `←`/`→` keyboard arrows to step the active Compare pane!!), and Exit (`Done`).
- **Unfolded iPhone Duo / Landscape / Tablet (`min-width: 700px` or `orientation: landscape`)**:
  - `.compare-stages` renders **Side-by-Side (`1fr 1fr`)** — one photo on each screen half!
  - **Progressive fold-seam enhancement**:
    ```css
    @media (horizontal-viewport-segments: 2) {
      .compare-stages {
        grid-template-columns: env(viewport-segment-width 0 0) 1fr;
        column-gap: calc(env(viewport-segment-left 1 0) - env(viewport-segment-right 0 0));
      }
    }
    ```
    Pane A aligns to the left display segment, Pane B aligns to the right display segment, and the divider sits right in the hinge gutter — zero UI controls straddling the fold!
  - In `.compare-bar` on touch (`isTouch`), add **Prev / Next step buttons** for the active pane (`A` or `B`) so touch users can cycle candidate photos in Compare Mode without a hardware keyboard!

### 5.5 EXIF + Histogram Bottom Sheet (`src/components/ExifPanel.tsx`, `src/styles.css`)
- On `@media (max-width: 768px)`:
  - `.exif-panel` slides up from the bottom as a **bottom sheet** (`position: fixed; left: 0; right: 0; bottom: 0; width: 100%; max-height: 62dvh; border-radius: var(--radius-xl) var(--radius-xl) 0 0; padding-bottom: var(--safe-bottom);`) with a subtle grabber pill at the top and a translucent click-outside scrim.
- On unfolded iPhone Duo (`> 768px`) & iPad/Desktop:
  - Keeps the exact existing right-hand side drawer!

### 5.6 Touch-Friendly Grid View & Tap-to-Select Mode (`src/components/GridView.tsx`, `src/styles.css`)
- **Single-tap opens Loupe on touch**: On desktop, single-click selects a tile and double-click opens Loupe. On touch (`isTouch`, when NOT in Select Mode), **single-tap opens the photo directly in Loupe** (just like iOS Photos!) — double-tapping thumbnails on a phone is awkward and slow.
- **Touch `"Select"` toggle button in `.grid-header`** (rendered when `isTouch && !readOnly`):
  - Tapping **`Select`** enters touch multi-select mode (`isTouchSelectMode = true`, button turns active **`Done`**).
  - While active, tapping any tile toggles it in `selectedPaths` (using existing multi-select checkmarks + `.batch-bar` for batch Favorite / Add Tags / Compare!).
  - Leaving Grid View or tapping **`Done`** exits `isTouchSelectMode` and clears multi-selection.
- **Mobile Grid density & header**:
  - On `max-width: 768px`, ensure Grid tiles fit cleanly at 3-up (`small` ~112px) / 2-up (`medium` ~165px) / 1–2-up (`large`) with zero horizontal overflow, compact header (`statusText` + search icon/input + Select button), and `font-size: 16px` on the Grid search `<input>` on coarse pointers to prevent Safari focus zoom.

### 5.7 Touch Sidebar Slide-Over (`src/styles.css`, `src/App.tsx`)
- On `@media (max-width: 768px)`, if the user explicitly toggles the Sidebar open in Loupe, render `.sidebar` as a `position: fixed` slide-over drawer (`z-index: var(--z-modal)`, `max-width: 82vw`, `padding-top: var(--safe-top)`, `padding-bottom: var(--safe-bottom)`) with a tap-outside backdrop — never crushing the Loupe stage to 30% width!

### 5.8 Safari Input Auto-Zoom & Touch-Target Polish (`src/styles.css`)
Under `@media (pointer: coarse)`:
- Force `font-size: 16px` on `.web-auth-input`, `.grid-search-input`, `.sidebar-search-input`, `.tag-editor-input`, `.tag-filter-search`, `.toolbar-path-input`, and `<select>` controls so Safari never auto-zooms the page on focus.
- Set `-webkit-touch-callout: none; -webkit-user-select: none; user-select: none;` on `.viewer-stage`, `.compare-pane-stage`, and `.grid-tile`.
- Ensure interactive buttons in `.toolbar`, `.mobile-action-bar`, `.compare-bar`, `.folder-browser-item`, and `.modal-close-btn` have ≥ `40px` tap target height/width.

---

## 6. Seams & Interaction Matrix

| Seam | Interaction / Edge Case | Required Behavior |
| --- | --- | --- |
| **Desktop Electron × Mobile CSS & Hooks** | Desktop Electron user on Windows/macOS/Linux | `isMobile` (`<= 768px`) and `isTouch` (`pointer: coarse`) are both `false` on desktop; Electron never activates mobile default Grid view, `MobileActionBar`, touch single-tap open, or bottom sheet. `index.html` uses `./manifest.webmanifest` and `./apple-touch-icon.png` (relative) so `file://` Electron has zero root-path 404s. |
| **iOS Safari `touch-action: none` × `dblclick`** | User double-taps photo in Loupe or Compare on Safari vs Chrome desktop | Pointer-driven double-tap handles touch (`event.pointerType === 'touch'`); `lastTouchDoubleTapAtRef` suppresses synthetic `onDoubleClick` for `400ms` so browsers that emit BOTH never zoom in and immediately snap back out. |
| **Single-Tap Immersive Hide × Double-Tap Zoom × Interactive HUD** | User taps Star / Tag / Chevron / ExifPanel vs taps photo | Single-tap waits `260ms` and cancels on 2nd tap or pinch or drag (`> 10px`). Taps originating inside `button, a, input, select, .viewer-info-bar, .viewer-zoom-hud, .viewer-nav-chevron, .exif-panel` NEVER trigger immersive chrome toggle or double-tap zoom. |
| **Swipe Navigation × Zoomed Pan × Pinch** | User swipes at Fit vs pans at 200% vs pinches | Swipe only arms when `canPan === false` (`fit-screen`); a 2nd finger immediately cancels both swipe and drag (`multiTouch = true`); lifting fingers after a pinch never fires a stray tap or swipe. |
| **iPhone Duo Fold ↔ Unfold Live Transition** | User unfolds iPhone Duo mid-Compare, mid-Loupe, or mid-Grid | `useViewport` updates smoothly without resetting `viewMode`, active photo, Compare pair, filters, or zoom lock. Compare seamlessly switches Top/Bottom ↔ Side-by-Side (with fold-seam gutter when supported); EXIF switches Bottom Sheet ↔ Side Drawer; Sidebar auto-collapses only when folding down into `isMobile` Loupe. |
| **Compare Touch Stepping × Sync Lock** | User in Compare Mode on iPhone Duo with no hardware keyboard | Touch Compare bar shows Prev/Next step buttons (`stepCompareActive`) operating on the active pane (`A` or `B`), plus tap-on-pane focuses that pane, and 2-finger pinch zooms both panes in lockstep when Sync Lock is active. |
| **Touch Grid Single-Tap × Touch Multi-Select Mode** | User taps tile in Grid on iPhone vs desktop | Desktop keeps single-click select + double-click open. Touch (`isTouch`) opens Loupe on single-tap by default; when `Select` mode is active, single-tap toggles `selectedPaths` instead of opening Loupe, and `.batch-bar` docks cleanly above `--safe-bottom`. |
| **iOS Safari Input Focus × Auto-Zoom** | User taps Search, TagEditor input, or WebAuthGate passphrase on iPhone Safari | All text inputs and selects use `font-size: 16px` under `@media (pointer: coarse)` so iOS Safari never zooms the viewport on focus. |
| **`readOnly` Server × Mobile Action Bar & Touch Select** | User connects to `--read-only` NAS server on iPhone | `MobileActionBar` hides Favorite and Tag buttons (keeps Compare, Info, Rotate, Download); Grid hides the `Select` multi-select button (or Batch Bar hides write buttons, keeping Compare); Compare hides pane Star buttons. |
| **Modals / Bottom Sheet × Background Gestures & Safe Areas** | EXIF bottom sheet or `FolderBrowserModal` open on iPhone | Bottom sheet stops pointer propagation (`onPointerDown` / `onDoubleClick`) so scrolling EXIF never pans/swipes the photo behind it; safe-area bottom padding keeps the last row & action buttons clear of the Home Indicator. |
| **PWA Standalone Mode × `F` / Fullscreen Button** | iPhone Safari has no `Element.requestFullscreen()` on `<div>` | `Toolbar` hides the Fullscreen button in web mode when `document.documentElement.requestFullscreen` is unsupported (e.g. iPhone Safari), avoiding a dead button; users get native fullscreen via Add to Home Screen (`display: standalone`) + tap-to-hide chrome. |

---

## 7. Suggested Commit Split

Clean 2-commit sequence:
1. **Commit 1 — PWA assets, viewport/safe-area foundation, `useViewport` & touch gesture upgrades**:
   - `public/{manifest.webmanifest,apple-touch-icon.png,icon-192.png,icon-512.png}`, `index.html`, `src/hooks/useViewport.ts`, `src/hooks/useViewerTransform.ts` (touch single-tap, double-tap, `gesturestart` guard), `src/components/CompareView.tsx` (2-finger pinch-zoom, touch double-tap, touch Prev/Next pane step buttons), and unit/component tests.
2. **Commit 2 — Mobile / iPhone Duo responsive UI chrome & posture layouts**:
   - `src/components/MobileActionBar.tsx`, `src/App.tsx` (mobile default Grid view, immersive tap-to-hide chrome, `theme-color` sync, touch Select mode, fold/unfold sidebar auto-collapse), `src/components/{Toolbar,GridView,Viewer,ExifPanel}.tsx`, `src/styles.css` (`100dvh`, safe-area tokens, folded/unfolded Compare + `horizontal-viewport-segments: 2`, EXIF bottom sheet, mobile slide-over sidebar, coarse-pointer 16px inputs & 40–44px targets), and component/composition tests.

---

## 8. Acceptance Criteria & Test Plan

1. **Hook & gesture tests (`tests/unit/use-viewport.test.ts`, `tests/components/ViewerTransform.test.tsx`, `tests/components/CompareView.test.tsx`)**:
   - `useViewport` reacts to `matchMedia` `change` events cleanly (folded → unfolded posture flip) and defaults safely when `matchMedia` is absent.
   - Loupe touch single-tap fires `onStageTap` after `260ms`; touch double-tap within `300ms` toggles `Fit ↔ 100%` without firing `onStageTap` AND suppresses a following synthetic `dblclick`; 2-finger pinch and `> 10px` drag never fire `onStageTap`; taps on `.viewer-info-bar` buttons never fire `onStageTap`.
   - CompareView 2-finger pinch scales both panes when synced and only the pinched pane when unsynced; touch double-tap toggles zoom with synthetic `dblclick` dedup; touch Prev/Next buttons step the active pane.
2. **Mobile chrome & posture tests (`tests/components/MobileActionBar.test.tsx`, `tests/components/GridView.test.tsx`, `tests/components/App.test.tsx`)**:
   - `MobileActionBar` renders all 6 actions on writable web touch Loupe, hides Favorite & Tag under `readOnly`, and reflects `isFavorite` (`aria-pressed`).
   - Mobile web startup (`isWebMode && isMobile`) lands in Grid View with Sidebar collapsed; desktop startup is unchanged.
   - Tapping a tile in touch Grid View opens Loupe directly; toggling `Select` mode switches taps to multi-select and shows the Batch Bar.
   - Single-tapping the Loupe stage in touch web mode toggles `isMobileChromeHidden` (hiding Toolbar & `MobileActionBar`), and switching to Grid or opening a modal restores chrome.
   - Unfolding mid-session (`isMobile: true → false`) preserves active view, selected image, and Compare pair.
   - `theme-color` `<meta>` updates on theme change.
   - Fullscreen button hides in web mode when `requestFullscreen` is absent (iPhone Safari simulation).
3. **Full validation gate**:
   - `npm run typecheck`, `npm run lint` (0 errors, 0 warnings), `npm run test:run`, `npm run build`, and `npm run build:server` all pass cleanly.
   - Zero Desktop Electron regressions across all existing tests.
