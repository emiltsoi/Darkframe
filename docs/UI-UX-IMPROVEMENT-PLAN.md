# Picture Browser — UI/UX & Responsiveness Improvement Plan

Derived from `docs/UI-UX-RESPONSIVENESS-REVIEW.md` (2026-12-27, v1.6.0).
Complements `UI_IMPROVEMENT_PLAN.md` (the taste-skill token/state audit); items
here do not overlap it except where noted.

Every item carries a **code study** (exact location, current code, why it
behaves that way), the **change** (concrete, code-level), **verification**
(tests + manual), **effort**, and **risk**. Phases are ordered so each phase
ships independently.

Line numbers refer to the working tree as reviewed on 2026-12-27.

---

## Phase 0 — Quick wins (CSS/markup only, no behavior change)

### Q1. Lift `--color-text-muted` to WCAG AA

**Code study.**
- `src/styles.css:17` (obsidian) `--color-text-muted: #64748b;`
- `src/styles.css:94` (darkroom) `--color-text-muted: #71717a;`
- `src/styles.css:117` (midgray) `--color-text-muted: #94a3b8;`
- Measured ratios (WCAG relative-luminance formula):
  - obsidian `#64748b` on chrome `#111317` → **3.91:1**; on surface `#171a20` → **3.66:1** (fail, need 4.5)
  - darkroom `#71717a` on canvas `#0c0c0d` → **4.04:1** (fail)
  - midgray `#94a3b8` on canvas `#1b1d20` → **6.59:1** (pass — leave alone)
- Muted carries all 10–11px metadata: `styles.css:624` sidebar status, `:629`
  loading text, `:659` search icon, `:701` search clear, `:836` thumbnail
  stats, `:870` tag-more, `:1321` EXIF section titles, `:1341` EXIF labels,
  `:1366` EXIF loading/empty, `:1469` info-bar separators, `:1651` empty-state
  hint, `:1790` viewer error detail, `:1862` help section headings, `:1917`
  help shortcut labels, `:2404` context-menu shortcuts, `:2489` recent header,
  `:2533` recent paths.

**Change.** One token value per failing theme:
```css
/* obsidian */
--color-text-muted: #7d8b9f;  /* 5.37:1 on chrome, 5.03:1 on surface */
/* darkroom */
--color-text-muted: #7e7e87;  /* 4.86:1 on canvas */
/* midgray — unchanged */
```
No selector changes needed; every usage site picks up the new value.

**Verification.** Recompute ratios with a throwaway script (or the existing
`tests/unit/theme.test.ts` harness — extend it with a contrast assertion that
parses the three theme blocks and checks ≥ 4.5 for muted/secondary against
their canvas). Manual: all three themes, sidebar status + hints + kbd hints.

**Effort.** 0.5 h. **Risk.** Low — muted is metadata-only; accent pills use
`--color-accent`, not muted.

---

### Q2. One notification stack for error / toast / slideshow indicator

**Code study.** Three surfaces share the bottom band and collide:
- `styles.css:1732-1736` `.error-banner { position: absolute; left: 20px; right: 20px; bottom: 52px; }`
- `styles.css:2561-2565` `.toast-banner { position: fixed; bottom: 52px; left: 50%; transform: translateX(-50%); }`
- `styles.css:2289-2293` `.slideshow-indicator { position: fixed; bottom: 64px; left: 50%; }`
- JSX: `src/App.tsx:1052-1080` renders the three as siblings of the shell.

An error + toast together overlap exactly; indicator + toast overlap by ~15px.

**Change.** Wrap all three in one fixed column and strip their individual
positioning:
```css
.notification-stack {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column-reverse; /* newest at the bottom */
  align-items: center;
  gap: var(--spacing-sm);
  z-index: var(--z-notification);
  pointer-events: none;
  max-width: min(720px, calc(100vw - 32px));
}
.notification-stack > * { pointer-events: auto; }
.error-banner { position: static; left: auto; right: auto; bottom: auto; width: 100%; }
.toast-banner { position: static; left: auto; bottom: auto; transform: none; }
.slideshow-indicator { position: static; left: auto; bottom: auto; transform: none; }
```
JSX in `App.tsx`: wrap the three conditionals (lines 1052-1080) in
`<div className="notification-stack">`. Keep `role="alert"` / `role="status"`
and the dismiss button as-is.

**Verification.** Manual: trigger a rename failure while the slideshow runs and
a toast fires — three rows stack cleanly. Check `tests/components/App.test.tsx`
for banner assertions and update selectors if it queries `.error-banner`
directly (the class survives; only positioning moves).

**Effort.** 1.5 h. **Risk.** Low — pure layout; z-index token unchanged.

---

### Q3. Platform-conditional title bar padding; retire dead breakpoints

**Code study.**
- `styles.css:201` `.titlebar { padding: 0 140px 0 var(--spacing-md); }` — the
  140px reserves room for the Windows caption overlay.
- `electron/main.ts:109-118` — `titleBarStyle: 'hidden'` + `titleBarOverlay`
  are configured **only** when `process.platform === 'win32'`. On macOS/Linux
  the native title bar renders *and* the custom 32px bar renders below it,
  plus 140px of dead space.
- `electron/preload.cts:5-56` exposes no platform value; the sandboxed
  renderer can still read `navigator.userAgentData.platform` (Chromium ≥ 89,
  Electron 35 ships Chromium 134).
- Dead breakpoints: `styles.css:2616` `@media (max-width: 800px)` and
  `:2643` `@media (max-width: 600px)` can never match because
  `electron/main.ts:105` sets `minWidth: 960`.

**Change.**
1. In `src/main.tsx` (or an App effect), set the platform once:
   ```ts
   const platform = navigator.userAgentData?.platform?.toLowerCase() ?? ''
   document.documentElement.dataset.platform = platform.includes('win')
     ? 'windows'
     : platform.includes('mac') ? 'macos' : 'linux'
   ```
2. CSS:
   ```css
   .titlebar { padding: 0 var(--spacing-md); }
   html[data-platform="windows"] .titlebar { padding-right: 140px; }
   ```
3. Delete the `max-width: 800px` and `max-width: 600px` blocks
   (`styles.css:2616-2659`). Keep `max-width: 1100px` (improved by L16).
   If small windows are ever wanted, lower `minWidth` and re-add a *tested*
   stacked layout instead of restoring dead CSS.

**Verification.** Windows: title text still clears the caption buttons at 960px
and 1920px. `tests/unit/window-state.test.ts` untouched. Manual macOS check
wherever available (double title bar gone, no dead padding).

**Effort.** 1 h. **Risk.** Low — the platform attribute degrades to the
current 12px padding if `userAgentData` is missing.

---

### Q4. Info bar degrades gracefully; thumbnail size respects sidebar width

**Code study.**
- Info bar: `src/components/Viewer.tsx:644-652` renders four unclassed spans
  (resolution · size · date · animated) inside `.viewer-info-meta`;
  `styles.css:1456-1466` gives it `flex-shrink: 0; white-space: nowrap`;
  `:1473-1481` `.viewer-tags { flex-shrink: 0; max-width: 40% }`; the bar is
  `overflow: hidden` (`:1420`). At 960px window + 480px sidebar the fixed
  children exceed the ~480px viewer, so the filename (`flex: 1 1 auto;
  min-width: 0`, `:1442-1448`) collapses to zero and meta/tags clip silently.
- Thumbnails: `src/components/Sidebar.tsx:344` sets the sidebar width;
  `styles.css:746-756` the card grid is `var(--thumbnail-width) 1fr` with
  10px gap and 10+8px padding; `src/components/Toolbar.tsx:355-358` offers up
  to 192×144. At the 220px minimum sidebar the meta column is ≤ 0px.

**Change.**
1. Class the info spans in `Viewer.tsx:644-652`:
   `viewer-info-res`, `viewer-info-size`, `viewer-info-date`,
   `viewer-info-anim`. CSS:
   ```css
   .viewer-panel { container-type: inline-size; }
   .viewer-info-meta { flex-shrink: 1; min-width: 0; overflow: hidden; }
   .viewer-info-meta > span { overflow: hidden; text-overflow: ellipsis; }
   @container (max-width: 620px) {
     .viewer-info-date, .viewer-info-anim { display: none; }
   }
   ```
   (Container queries are supported by Electron 35's Chromium 134.)
2. Sidebar thumbnail guard — in `Sidebar.tsx` derive an effective thumbnail
   width from the live sidebar width and pass it through the existing CSS
   variables (`Sidebar.tsx:388-389, 408-409`):
   ```ts
   const metaColumn = 132 // padding + gap + minimum readable meta column
   const effectiveThumbWidth = width
     ? Math.min(thumbnailSize.width, Math.max(64, width - metaColumn))
     : thumbnailSize.width
   const showMeta = !width || width - effectiveThumbWidth >= metaColumn
   ```
   Use `effectiveThumbWidth` for `--thumbnail-width` and add a
   `thumbnail-list-compact` class when `!showMeta` that hides
   `.thumbnail-meta` (CSS: `.thumbnail-list-compact .thumbnail-meta { display: none }`
   and card grid becomes single-column).

**Verification.** `tests/components/Viewer.test.tsx`,
`tests/components/Sidebar.test.tsx`. Manual: 960×640 window, sidebar dragged
to 480, thumbnail size Extra Large — filename visible or meta cleanly hidden,
never clipped mid-glyph.

**Effort.** 2.5 h. **Risk.** Medium-low — container queries change layout at
a threshold; verify the 620px cut against the three themes.

---

### Q5. Skeleton shimmer on the compositor (transform, not background-position)

**Code study.**
- `styles.css:1558-1565` `@keyframes skeleton-shimmer` animates
  `background-position` — a paint-only animation.
- `styles.css:1567-1572` `.skeleton` and `:1390-1399` `.skeleton-placeholder`
  duplicate the same gradient + animation.
- Usage: `Sidebar.tsx:109-110` (metadata lines), `:394-398` (skeleton cards),
  `Viewer.tsx:526` (viewer placeholder). Reduced-motion already neutralizes
  them (`styles.css:2594-2598`).

**Change.** One gradient, one moving overlay:
```css
.skeleton {
  position: relative;
  overflow: hidden;
  background: var(--color-bg-elevated);
}
.skeleton::after {
  content: '';
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(90deg, transparent, var(--color-bg-surface) 50%, transparent);
  animation: skeleton-sweep 1.5s ease-in-out infinite;
}
@keyframes skeleton-sweep {
  to { transform: translateX(100%); }
}
.skeleton-placeholder { /* delete its duplicated gradient/animation */ }
```
Delete `@keyframes skeleton-shimmer` and the placeholder's gradient rules.

**Verification.** Visual in sidebar + viewer loading states; reduced-motion
block still flattens it (it targets `animation`, unchanged).

**Effort.** 1 h. **Risk.** Low.

---

### Q6. Stop double-reporting the empty folder

**Code study.**
- `src/hooks/useDirectory.ts:258-260`:
  ```ts
  if (loadedImages.length === 0) {
    setError('No supported images found in this folder.')
  }
  ```
- The empty-state card already says exactly this: `Viewer.tsx:379-385`
  (`folder-empty` → "No supported images found in this folder.").
- `App.tsx:405-418` distinguishes the reasons correctly; the banner is the
  redundant channel.

**Change.** Delete the `setError` call in `useDirectory.ts:258-260`. Keep the
banner for genuine failures (`:236-242`, `:263-268`) and for the
"no path entered" case (`:197-200`).

**Verification.** `tests/unit/use-directory.test.ts` — check whether it
asserts the empty-folder error and update the expectation to "card only".
Manual: open an empty folder → card, no banner.

**Effort.** 0.5 h. **Risk.** Low.

---

## Phase 1 — Medium (component work)

### M7. Picture-mode exit affordance

**Code study.**
- In picture mode the chrome unmounts: `App.tsx:935` (`TitleBar isHidden`),
  `:964` (`Toolbar isHidden`), `Viewer.tsx:637` (info bar hidden). Only the
  zoom HUD and chevrons remain. Exiting is keyboard-only (`Esc`/`P`,
  `App.tsx:703-714, 748-750`).
- The cursor auto-hide machinery already exists and is exactly the pattern to
  reuse: `App.tsx:774-810` (`isImmersive`, `isCursorHidden`, 2.5s timer), and
  the paused-flash timer pattern at `:815-825`.

**Change.** Add `showModeExit` state; while `isPictureMode`, any pointer
movement shows a pill for 1.8s:
```tsx
{isPictureMode && showModeExit && (
  <button type="button" className="mode-exit-pill" onClick={handleTogglePictureMode}>
    Exit picture mode <kbd className="kbd">Esc</kbd>
  </button>
)}
```
CSS: fixed top-center, frosted like `.slideshow-indicator`, opacity transition;
hidden when `isCursorHidden`. Wire the timer in the existing mousemove effect
(`App.tsx:792-802`) — same 250ms arm guard.

**Verification.** Manual: enter picture mode, move mouse → pill fades in,
click exits; idle 2.5s → pill and cursor hide together.

**Effort.** 2 h. **Risk.** Low — additive UI.

---

### M8. Cursor-anchored Ctrl+wheel zoom; rAF-throttled pinch

**Code study.**
- Ctrl+wheel: `src/hooks/useViewerTransform.ts:169-176` changes the percent
  only — the point under the cursor drifts.
- The anchor math already exists for double-click: `:384-434` computes
  `fracX/fracY` from the image rect and adjusts `stage.scrollLeft/Top` (or
  picture-mode pan) so the clicked fraction stays under the cursor.
- Pinch: `:312-333` calls `setCustomZoomPercent` on every pointermove — a
  full App re-render per frame. Picture-mode pan is already rAF-throttled at
  `:296-304` (`panRafRef` pattern).

**Change.**
1. Extract the anchor adjustment into a helper
   `anchorZoomToCursor(event, newPercent)` reusing the `:384-434` math, and
   call it from the Ctrl+wheel branch after `setCustomZoomPercent`.
2. Pinch: store the latest percent in a ref during move; commit via
   `requestAnimationFrame` exactly like the pan path (`:296-304`), flushing
   on pointerup.

**Verification.** `tests/components/ViewerTransform.test.tsx`,
`tests/unit/zoom.test.ts`. Manual: Ctrl+wheel over a corner of a zoomed image
— that corner stays put; pinch a large image — no per-frame flicker.

**Effort.** 3 h. **Risk.** Medium — touches the gesture core; keep the wheel
accumulator (`utils/wheel.ts`) untouched.

---

### M9. Cancel in-flight loads; scanned-count progress (phase 2)

**Code study.**
- Loads are already request-id gated: `useDirectory.ts:202`
  (`const requestId = ++loadRequestIdRef.current`) and every completion path
  checks `requestId !== loadRequestIdRef.current` (`:232, 264, 271`). A
  cancel is therefore just "bump the id and reset the loading flags".
- The main-process scan is one-shot: `electron/main.ts:296-319`
  `directory:load` returns the full list; `electron/scan.ts` streams nothing
  back, so there is no progress signal today.
- Feedback during a load: `Toolbar.tsx:227-273` disables every path button;
  `Sidebar.tsx:356` shows plain "Loading...".

**Change.**
1. Expose `cancelLoad()` from `useDirectory`:
   ```ts
   const cancelLoad = useCallback(() => {
     loadRequestIdRef.current++
     activeLoadsRef.current = Math.max(0, activeLoadsRef.current - 1)
     setIsLoading(false)
     setContentStale(false)
   }, [])
   ```
   Render a "Cancel" button in the sidebar header while `isLoading`
   (`Sidebar.tsx:348-357`), and keep the path buttons enabled during a load
   so a different folder can be picked instead (drop `disabled={isLoading}`
   on the browse/open buttons; keep it on refresh).
2. *Optional phase 2:* emit `directory:progress` from `scan.ts` every N files
   and show "Scanned 1,240 …" in the sidebar header. Needs a preload
   subscription (`preload.cts`, same shape as `onDirectoryChanged`,
   `:46-50`).

**Verification.** `tests/unit/use-directory.test.ts` (cancel supersedes a
stale load; images unchanged). Manual: open a large folder, cancel mid-scan —
previous content stays, no skeleton flash.

**Effort.** 2 h (cancel) + 3 h (progress, optional). **Risk.** Low.

---

### M10. Keyboard navigation: listbox arrows + context-menu arrows

**Code study.**
- Sidebar list is `role="listbox"` / `role="option"` (`Sidebar.tsx:411-412`)
  but `handleListKeyDown` (`:289-325`) handles only single-character
  typeahead; ArrowUp/Down do nothing (global handler maps Left/Right to image
  navigation, `App.tsx:677-686`).
- Context menu items are plain buttons (`ContextMenu.tsx:103-126`) with no
  arrow handling; Escape/outside/blur/resize close it (`:55-89`).

**Change.**
1. Sidebar: add `focusIndex` state; ArrowUp/ArrowDown move it (clamped),
   call `onImageSelect`, and `scrollIntoView({ block: 'nearest' })`; Home/End
   jump; keep typeahead. Roving `tabIndex` so Tab enters the list at the
   focused option.
2. Context menu: focus the first item on open (`useEffect` on `isOpen`);
   ArrowUp/Down cycle focus among enabled items; Home/End jump. Enter/Space
   work natively on buttons.

**Verification.** Extend `tests/components/Sidebar.test.tsx` and
`tests/components/ContextMenu.test.tsx` with arrow-key cases; mirror the
`useFocusTrap` test style (`tests/unit/use-focus-trap.test.tsx`).

**Effort.** 3 h. **Risk.** Low.

---

### M11. Theme picker popover instead of a cycle button

**Code study.**
- `Toolbar.tsx:440-450` cycles themes on click; the next theme is only
  discoverable via the title tooltip (`:446`).
- The data already exists: `src/utils/theme.ts:14-39` `THEMES` carries
  `label`, `description`, and `swatch` per theme; `:52-58` `getNextThemeId`.
- The outside-click/popover pattern to copy is the recent-folders popover:
  `Toolbar.tsx:148-180` (document listeners + Escape) and the markup at
  `:276-296`.

**Change.** Replace the cycle button with a popover button (palette icon +
active-theme swatch dot). Popover lists `THEMES`: swatch, label, description,
check mark on the active row; click selects and closes. Delete the local
`THEME_CYCLE`/`THEME_LABELS` (`Toolbar.tsx:93-104`) in favour of `THEMES`.

**Verification.** `tests/unit/theme.test.ts` (selection persists, overlay
color follows). Manual: all three themes, title bar color syncs.

**Effort.** 2 h. **Risk.** Low.

---

### M12. Touch: coarse-pointer chevrons + swipe navigation

**Code study.**
- `styles.css:892` `.viewer-stage { touch-action: none; }` and
  `:1099-1106` chevrons appear only on `.viewer-stage:hover` — unreliable on
  touch.
- Pointer handlers: `useViewerTransform.ts:227-275` (down), `:277-334`
  (move), `:336-354` (up). Drag pans only when the image overflows
  (`:240-258`); when it fits, a touch drag does nothing and there is no wheel
  event to navigate with.
- The Help dialog already advertises touch ("1-finger drag", "Pinch",
  `HelpDialog.tsx:122-129`).

**Change.**
1. CSS:
   ```css
   @media (pointer: coarse) {
     .viewer-nav-chevron { opacity: 0.85; }
   }
   ```
2. Swipe: in `handleViewerPointerDown` record `startX/startY` and
   `wasPannable` on `dragStateRef`; in `handleViewerPointerUp`, when the image
   was *not* pannable and `|dx| > 60 && |dx| > |dy|`, call
   `onNavigatePrev/Next` by sign of dx.

**Verification.** `tests/components/ViewerTransform.test.tsx` (synthetic
pointer sequences). Manual with DevTools touch emulation.

**Effort.** 2 h. **Risk.** Medium-low — swipe must not fight pan; the
`wasPannable` gate keeps them exclusive.

---

## Phase 2 — Larger features

### L13. Multi-select and batch operations

**Code study.**
- Selection is single-valued end to end: `App.tsx:205-206`
  (`selectedImage = images[selectedIndex]`), `Sidebar.tsx:84-101`
  (`ThumbnailItem onClick={() => onSelect(index)}`), context menu per image
  (`App.tsx:516-519`), rename/trash/copy all take one `ImageItem`
  (`:458-508`).
- The filtered list and display index machinery (`App.tsx:290-344`) already
  maps between filtered and absolute indices — a selection set can live on
  the same index space.

**Change (spec-level).**
1. State: `selectedPaths: Set<string>` + `anchorPath`. Click = single select;
   Ctrl/Cmd+click = toggle; Shift+click = range from anchor within
   `filteredImages`.
2. Viewer keeps showing the anchor image; the info bar shows
   "N selected" when the set is larger.
3. Batch bar (above the info bar or floating bottom-left) when
   `selectedPaths.size > 1`: Copy, Add tag…, Rename sequence… (pattern
   `name (1..N).ext`), Move to Trash (confirm count).
4. Context menu on a selected thumbnail acts on the whole selection.
5. Slideshow and navigation ignore the selection set (they walk the filtered
   list) — document that.

**Verification.** New `tests/components/Selection.test.tsx`; extend
`Sidebar.test.tsx` for modifier clicks. Manual: 50-image folder, range-select,
batch rename, batch trash with selection advance.

**Effort.** 2–3 days. **Risk.** Medium — touches selection, context menu, and
file ops; keep single-select behavior as the default path.

---

### L14. Breadcrumb / parent navigation

**Code study.**
- The path bar (`Toolbar.tsx:208-220`) is the only folder navigation; moving
  up means retyping or re-browsing.
- `src/utils/path.ts:1-21` already has `getParentDirectory` (drive-root and
  separator handling included) — reuse it for the up button.
- `loadedDirectoryPath` (`App.tsx:150`) is the authoritative current folder.

**Change.** Left of the path input: an up-one-level button
(`getParentDirectory(loadedDirectoryPath)`, disabled at root) and, between the
button and the input, clickable breadcrumb segments for the loaded path
(split on `/` or `\`, each segment loads its prefix). Segments ellipsize with
a `title` full path.

**Verification.** `tests/unit/path-utils.test.ts` covers `getParentDirectory`;
add a Toolbar breadcrumb test. Manual: deep Windows path, UNC path, drive
root.

**Effort.** 1 day. **Risk.** Low.

---

### L15. Path input suggestions

**Code study.**
- `Toolbar.tsx:209-220`: the input's `onChange` only writes state; Enter
  loads (`:213-217`). Recent folders exist as a prop (`:66-67`) but are only
  reachable through the History popover (`:222-234, 276-296`).

**Change.** While the input is focused and non-empty, show a dropdown under
the path bar filtering `recentFolders` (case-insensitive substring on the full
path, name first). Keyboard: ArrowDown/Up move, Enter loads the highlighted
row (or the typed path when nothing is highlighted), Escape closes. Reuse the
recent-popover outside-click effect (`:148-180`). Optional later: children of
the current folder via a new IPC — start with recents only.

**Verification.** Toolbar test with synthetic keyboard events; manual typing
flow.

**Effort.** 1 day. **Risk.** Low.

---

### L16. Toolbar overflow menu below 1100px

**Code study.**
- `styles.css:2602-2614` wraps the toolbar into three rows in the 960–1100px
  band (path row, controls row, actions row ≈ 120px tall).
- The actions group is seven buttons plus a badge
  (`Toolbar.tsx:381-460`): fullscreen, picture mode, tags, info, slideshow
  settings, theme, help.

**Change.** Below the threshold, keep fullscreen + help visible and collapse
the rest into one "More" button opening a popover menu (same styling as the
recent-folders popover). Implement with a `matchMedia('(max-width: 1100px)')`
listener in `Toolbar` (state `isCompact`) rather than pure CSS, because the
menu contents are React.

**Verification.** Manual at 960, 1024, 1100, 1200px; keyboard reachability of
the menu (M10 pattern).

**Effort.** 1 day. **Risk.** Low.

---

## Cross-cutting

### Test harness

- Existing suite: vitest + happy-dom (`package.json:19-20`), component tests
  in `tests/components/`, units in `tests/unit/`.
- New/extended tests per item are listed above. Add one shared a11y helper
  (contrast ratio function) used by `theme.test.ts` for Q1.
- Gesture tests (M8, M12) should reuse the synthetic-pointer helpers already
  present in `tests/components/ViewerTransform.test.tsx`.

### Manual verification matrix

Run after each phase at: 960×640 (minimum), 1280×800, 1920×1080; all three
themes; picture mode; slideshow (crossfade + slide); touch emulation;
Windows title bar overlay.

### Ordering & dependencies

- Phase 0 items are independent of each other; ship together as one patch.
- M8 before M12 (both touch the pointer handlers; M12's swipe gate depends on
  the pan/pannable logic M8 refactors).
- L13 before L14/L15 only by preference (breadcrumb and suggestions are
  orthogonal).
- Q3's platform attribute is a prerequisite for nothing else, but do it before
  any macOS visual pass.

### Rollout

- One minor version per phase (1.7.0 = Phase 0, 1.8.0 = Phase 1, 1.9.0 =
  Phase 2), CHANGELOG entry per phase in the existing Keep-a-Changelog style.
- No cache-key or protocol changes in any phase — nothing here invalidates
  the disk caches (`electron/preview-cache.ts`, `thumbnail-cache.ts`,
  `metadata-cache.ts` untouched).