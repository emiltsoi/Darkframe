# UI/UX & Responsiveness Review — Picture Browser v1.6.0

Reviewed 2026-12-27 against the working tree at `C:\work\Picture-browser`
(renderer: `src/`, main process: `electron/`, styles: `src/styles.css`).
Scope: UI/UX improvement opportunities and responsiveness — both *layout
adaptivity* (how the app behaves across window sizes and platforms) and
*interaction responsiveness* (perceived and actual speed).

Companion documents: `UI_IMPROVEMENT_PLAN.md` (token/state audit, partly done)
and `CHANGELOG.md` (1.4.7 → 1.6.0 history). Findings below do not repeat items
the plan already tracks as open unless the review adds new evidence or a
different severity.

---

## 1. Overall read

The app is well past the "LLM-built UI" phase. The foundation is genuinely
good and most of the highest-leverage UX work has already landed:

- **Honest state machine.** Distinct empty states (`no-folder` / `folder-empty`
  / `filtered-empty` / `loading`), same-folder reloads that keep content
  truthful instead of flashing skeletons (`contentStale`), error banners that
  report without destroying the session, streaming metadata that shows
  shimmer skeletons instead of lying "0 B".
- **Complete interaction cycles.** Hover/active/focus/disabled/selected states
  on buttons, thumbnails, tag pills, selects; focus-visible rings everywhere;
  focus trap with restoration in modals; `prefers-reduced-motion` honored.
- **Real performance engineering.** Two-phase streaming load with batched IPC
  and `startTransition`, custom streaming protocols (`pbimg`/`pbthumb`/`pbprev`)
  with zero-copy cache hits, a priority-aware decode scheduler, preview→original
  hot-swap with preloading, neighbor prefetch (LRU 64) and a preview warmer
  (horizon 150), virtualized sidebar with overscan, rAF-throttled picture-mode
  panning, a wheel-gesture accumulator, cached name-sort order, watcher
  coalescing, crash-capped reloads, and a quit-time metadata flush.
- **Thoughtful desktop chrome.** Frameless Windows title bar with themed
  overlay, resizable/collapsible sidebar, drag-and-drop overlay, native file
  drag-out, EXIF-rotated clipboard copy, recent folders in three places.

What follows are the gaps that remain, ordered by section. Severity:
**P1** = user-visible defect or dead code; **P2** = meaningful UX/perf win;
**P3** = polish.

---

## 2. Layout adaptivity & responsiveness

### 2.1 The 800px and 600px breakpoints are unreachable — dead code (P1)

`electron/main.ts:105-106` sets `minWidth: 960, minHeight: 640`. The window can
never be narrower than 960px, so:

- `@media (max-width: 800px)` (`styles.css:2616-2641`) — the stacked
  sidebar-over-viewer layout, full-width sidebar, hidden resize handle,
  single-column help grid — **never fires**.
- `@media (max-width: 600px)` (`styles.css:2643-2659`) — toolbar padding,
  wrapping info bar, full-width tags — **never fires**.
- `@media (max-width: 1100px)` (`styles.css:2602-2614`) fires only in the
  960–1100px band.

Either commit to the small-window story (lower `minWidth` to ~480, verify the
stacked layout and the wrapped info bar actually look right there) or delete
the two dead blocks and document 960×640 as the designed minimum. Half-done
responsive code is worse than none: it implies a layout that can never appear.

### 2.2 Title bar is Windows-shaped; macOS/Linux get a double title bar (P1)

`.titlebar` hardcodes `padding: 0 140px 0 12px` (`styles.css:201`) — 140px of
right padding reserved for the Windows `titleBarOverlay` caption buttons. But
the overlay is only configured for `win32` (`main.ts:109-118`); on macOS and
Linux the native title bar renders *and* the custom 32px bar renders below it,
plus 140px of dead space on the right. Fix: platform-conditional padding (e.g.
a `body[data-platform]` attribute set from the renderer, or `:platform(win)`
if you add a build-time flag), and on macOS either hide the native bar
(`titleBarStyle: 'hidden'` + `trafficLightPosition`) or drop the custom bar.

### 2.3 Title bar overlay color flashes the wrong theme on startup (P2)

`main.ts:112-116` creates the window with `titleBarOverlay.color: '#111317'`
(obsidian) regardless of the persisted theme. A user whose saved theme is
Darkroom or Mid Gray sees obsidian chrome for the first frames until the
renderer's `applyTheme` effect calls `setTitleBarTheme` (`App.tsx:142-146`).
Read the persisted theme in the main process (it lives in renderer
localStorage — either mirror it to a main-process setting on change, or pass
it via `additionalArguments`/a settings file) and create the window with the
right color from the start.

### 2.4 Info bar clips instead of degrading at narrow widths (P1)

At the minimum window (960px) with the sidebar at its max (480px), the viewer
is ~480px wide. In `.viewer-info-bar` (`styles.css:1408-1485`):

- `.viewer-info-meta` is `flex-shrink: 0; white-space: nowrap` (~280px of
  resolution · size · date · animated),
- `.viewer-tags` is `flex-shrink: 0; max-width: 40%` (~192px),
- `.viewer-info-pos` and the info button are also fixed,
- the bar itself is `overflow: hidden`.

Fixed children alone exceed 480px, so the filename (`flex: 1 1 auto;
min-width: 0`) collapses to zero width and the meta/tags are silently clipped
— no ellipsis, no scroll, no indication anything is missing. The 600px wrap
rule that would fix this is unreachable (2.1). Fix: let `.viewer-info-meta`
shrink with `text-overflow: ellipsis` (or drop the date/animated segments
below a container threshold), and collapse tags into a `+N` chip when space
runs out.

### 2.5 "Extra Large" thumbnails break the sidebar at minimum width (P1)

Thumbnail cards are a two-column grid: `var(--thumbnail-width) 1fr`, gap 10px,
padding 10+8px (`styles.css:746-756`). At the 220px minimum sidebar width with
the Extra Large option (192×144, `Toolbar.tsx:355-358`), the metadata column
gets ≤ 0px — the filename, stats, and tags vanish entirely. The thumbnail-size
select has no relationship to the sidebar width. Fix options: disable/shrink
options whose width exceeds the sidebar (compute available column = sidebar
width − 28px), hide `.thumbnail-meta` below a threshold, or auto-scale the
thumbnail to the available column.

### 2.6 Toolbar wraps to three rows below 1100px (P2)

The 1100px rule gives the path bar and the controls group `width: 100%`
(`styles.css:2608-2613`), so in the 960–1100px band the toolbar becomes
path row + controls row + actions row ≈ 120px tall, splitting related controls
(sort/fit/thumbnail from the mode toggles). Acceptable but heavy. Better: keep
one row and move the action group (fullscreen, picture mode, tags, info,
slideshow, theme, help) into a single "more" overflow menu below the
threshold, leaving two rows at worst.

### 2.7 Picture mode has no visible exit affordance (P2)

In picture mode the title bar, toolbar, and info bar all unmount
(`App.tsx:935, 964`; `Viewer.tsx:637`), leaving only the zoom HUD and edge
chevrons. Exiting requires knowing `Esc` or `P`. The cursor auto-hide already
exists for immersive modes — reuse it: on pointer movement, fade in a small
"Exit picture mode" pill (or the toolbar) for ~2s, then hide again. Keyboard
users keep Esc; mouse users stop guessing.

### 2.8 Notification stack collides (P1)

Three bottom-anchored surfaces share the same band:

- `.error-banner` — `bottom: 52px; left/right: 20px` (`styles.css:1732-1736`),
- `.toast-banner` — `bottom: 52px`, centered (`styles.css:2561-2565`),
- `.slideshow-indicator` — `bottom: 64px`, centered (`styles.css:2289-2293`).

An error plus a toast (e.g. a failed rename while the slideshow runs) overlap
directly; the indicator and toast overlap by ~15px. Fix: one stacked
notification column (fixed bottom-center, `display: flex; flex-direction:
column-reverse; gap`) that all three join, or give each a distinct offset.

### 2.9 EXIF panel is fixed-width and undockable (P3)

`.exif-panel` is `width: 280px` (`styles.css:1244`) overlaying the image. On
a 960px window with a 480px sidebar it covers over half the viewer. Make the
width `min(280px, 45%)`, or add a docked mode that shrinks the stage instead
of overlaying it.

### 2.10 Touch input is second-class (P2)

`.viewer-stage` sets `touch-action: none` (`styles.css:892`) and the nav
chevrons appear only on `.viewer-stage:hover` (`styles.css:1099`). On a touch
device: hover is unreliable, there is no swipe-to-navigate gesture, and
one-finger drag only pans when the image overflows. The Help dialog already
advertises "1-finger drag" and "Pinch", so touch is a declared target. Fix:
`@media (pointer: coarse)` → always-visible chevrons; add horizontal-swipe
navigation in the pointer handlers (track single-pointer dx, navigate on
release past a threshold when the image is not pannable).

### 2.11 Sidebar listbox promises arrow keys it doesn't have (P2)

The list is `role="listbox"` with `role="option"` items (`Sidebar.tsx:411-412`)
but only handles single-character typeahead (`Sidebar.tsx:289-325`). Up/Down
arrows do nothing inside the list (the global handler maps Left/Right to image
navigation). Either implement roving focus with ArrowUp/ArrowDown/Home/End
inside the listbox, or drop the listbox role and keep it a plain group —
the current state advertises a contract the component doesn't honor.

### 2.12 Path input has no suggestions (P3)

Typing a folder path requires the exact path; recent folders are only
reachable through the History popover button (`Toolbar.tsx:222-234`). Add a
filtered suggestion dropdown (recent folders + children of the current folder)
under the path input while typing.

### 2.13 No parent/breadcrumb navigation (P3)

Moving between folders means retyping a path or re-browsing. For a file
browser, a "up one level" button next to the path bar (or a breadcrumb of the
current path) removes the most common friction after opening a folder.

### 2.14 Sidebar resize handle is thin and has no reset (P3)

4px wide (`styles.css:716-726`). 6–8px with a visible grip on hover is more
discoverable, and double-click should reset to the default width (or collapse
the sidebar).

---

## 3. UI/UX & interaction

### 3.1 No cancel or progress for in-flight loads (P2)

During a long scan of a large folder every path-bar button is disabled
(`Toolbar.tsx:227-273`, `disabled={isLoading}`) and the only feedback is
"Loading…" text plus skeletons. There is no way to abort and no count of what
has been scanned. Add a cancel button (the load is already request-id gated in
`useDirectory.ts`, so cancelling is mostly UI) and a scanned-count progress
line in the sidebar header.

### 3.2 No multi-select / batch operations (P2 — biggest workflow gap)

Rename, Trash, Copy, and tag filtering all operate on one image. The
filmstrip is single-select only. For a picture browser, Ctrl-click /
Shift-click range selection in the sidebar plus batch rename (sequence),
batch tag, and batch trash would be the single largest workflow upgrade
available.

### 3.3 Ctrl+wheel zoom is center-anchored (P2)

Double-click zoom anchors the clicked image point under the cursor
(`useViewerTransform.ts:356-435`) — the right behavior. Ctrl+wheel zoom
(`useViewerTransform.ts:169-176`) only changes the percent, so the point
under the cursor drifts. Anchor wheel zoom the same way: adjust scroll/pan so
the cursor's image fraction stays fixed.

### 3.4 Pinch zoom re-renders the whole app per pointermove (P2)

Picture-mode panning is already rAF-throttled (`useViewerTransform.ts:296-304`),
but pinch calls `setCustomZoomPercent` on every move event
(`useViewerTransform.ts:323-330`), re-rendering App → Viewer → Toolbar per
frame. Throttle pinch the same way (or apply a temporary CSS scale during the
gesture and commit the percent on pointerup).

### 3.5 Theme switching is a cycle button (P3)

Three themes behind one palette icon, discoverable only through the title
tooltip (`Toolbar.tsx:440-450`). A small popover with three swatch rows
(name + preview strip) would make the choice visible and one-click.

### 3.6 Error banner has no retry and never auto-dismisses (P3)

The banner reports the failure and waits for `×` (`App.tsx:1052-1063`). For
transient failures (unplugged network drive, permission popup) a "Retry"
action that re-runs the last load would save a trip to the path bar.

### 3.7 Toast duration is fixed (P3)

2200ms for every message (`App.tsx:195-199`). "Renamed to a-very-long-filename.jpg"
is harder to read than "Copied file path". Scale the timeout with message
length (e.g. 1800ms + 40ms/char, capped) or make the toast click-to-dismiss.

### 3.8 Empty-folder state double-reports (P3)

An empty folder produces both the `folder-empty` card ("No supported images
found in this folder.") and an error banner with the same sentence
(`useDirectory.ts:258-260`). Pick one channel — the card is the better one;
drop the banner for this case.

### 3.9 Context menu has no keyboard navigation (P3)

The menu opens, clamps to the viewport, closes on Escape/outside/blur/resize
(`ContextMenu.tsx`) — but items are only reachable by mouse or Tab. Add
ArrowUp/ArrowDown roving focus and Enter/Space activation, and focus the first
item on open.

### 3.10 Stage aria-live is noisy during fast navigation (P3)

The whole stage is `aria-live="polite"` (`Viewer.tsx:473`), so every image
change announces its filename — including during rapid wheel navigation
(5 flips/second at the accumulator lockout). Move the live region to the
info-bar position text only, which already exists and is the screen-reader-
relevant part.

### 3.11 Multi-file drop opens only the first file's folder (P3)

`onDrop` takes `files[0]` (`App.tsx:923`). Dropping a batch of images from
Explorer opens the parent of whichever file lands first. Acceptable; a
common-parent computation would be nicer but is low priority.

---

## 4. Accessibility (measured)

### 4.1 `--color-text-muted` fails WCAG AA (P1)

`#64748b` on the chrome background `#111317` computes to **≈ 3.9:1** (and
**≈ 3.7:1** on the surface `#171a20`) — below the 4.5:1 AA threshold for
normal text. It carries the 10–11px metadata everywhere: sidebar status
(`styles.css:624`), empty-state hints (1651), recent-folder paths (2533),
kbd shortcut hints (2404), section titles (1321, 1862, 2489), info-bar
separators (1469). `--color-text-secondary` (`#94a3b8`) measures ≈ 7.2:1 and
is fine. Fix: lift muted to roughly `#7d8b9f` (≈ 4.6:1 on chrome) or restrict
muted to ≥ 14px semibold usage and move small text to secondary. This is the
"WCAG AA contrast audit" item the plan already lists — the measurement above
is the evidence it needs.

### 4.2 What already passes

- Focus-visible: consistent 2px ring, offset 1–2px, on every interactive
  element including listbox items, chevrons, HUD buttons, menu items.
- `prefers-reduced-motion`: global block kills animations/transitions and
  flattens skeleton shimmer (`styles.css:2585-2599`).
- Icon-only buttons: aria-label + title on all of them.
- Roles: dialog/aria-modal with labelledby, listbox/option, menu/menuitem,
  toolbar, status/alert regions, aria-pressed on toggles, aria-expanded on
  the recent popover.
- Focus trap with restoration (`useFocusTrap.ts`) including disabled-control
  exclusion and fresh queries per Tab.

---

## 5. Interaction & render responsiveness

### 5.1 Skeleton shimmer animates `background-position` (P2)

`@keyframes skeleton-shimmer` moves the gradient's background position
(`styles.css:1558-1572`) — a paint-only animation running continuously across
every visible skeleton (sidebar list, viewer placeholder, metadata lines).
The plan's "animate only transform/opacity" item is open for exactly this
reason. Replace with a translating overlay (a pseudo-element with
`transform: translateX`) or a static pulse; both composite instead of paint.

### 5.2 Stacked `backdrop-filter` surfaces cost frames during transitions (P2)

Blur(12–14px) is applied to the chevrons, zoom HUD, EXIF panel, context menu,
recent popover, toast, drop overlay, and modal backdrop simultaneously. Each
is a separate backdrop snapshot; during a slideshow crossfade the image
underneath changes every frame, so every visible blur layer re-renders per
frame. Mitigations: disable backdrop-filter while `isSlideshowPlaying` (the
quiet HUD already dims), or reduce the number of simultaneously visible blur
surfaces (e.g. no blur on the toast).

### 5.3 Metadata batches are strictly sequential (P3)

`fillMetadata` awaits 500-file batches one after another
(`useDirectory.ts:40-85`) — a 20k-file folder means 40 round-trips. The main
process already concurrency-limits internally, so overlapping two or three
batches would cut wall-clock without adding load. Streaming already hides
most of this; low priority.

### 5.4 Filename filter is O(n) per keystroke (P3)

`filteredImages` re-filters the whole sorted list on every query change
(`App.tsx:290-320`). Fine to ~50k images; for very large folders debounce the
query (~120ms) or push filtering to the main process.

### 5.5 `stageSize` updates re-evaluate the display URL every resize tick (P3)

The ResizeObserver writes `stageSize` state on every frame of a window drag
(`Viewer.tsx:250-264`), and `displayUrl` depends on it (`Viewer.tsx:174-177`) —
so the preview/original choice is re-decided per frame during a resize, which
can flip the URL mid-drag and cause a reload flash. Debounce `stageSize`
(~100ms) or only commit changes above a few pixels.

### 5.6 Full-viewport image shadow (P3)

`.viewer-image` carries `box-shadow: 0 18px 48px` (`styles.css:977`) even when
the image fills the stage — a large blurred shadow that re-rasterizes on
paint. Picture mode already removes it. Drop the shadow when the rendered
image is ≥ stage size, or lighten it.

### 5.7 What is already fast (keep)

For the record, these are the mechanisms doing the heavy lifting and should
not be regressed: two-phase streaming load; zero-copy protocol cache hits;
priority decode scheduler; preview→original hot-swap with preloader; neighbor
prefetch LRU 64 + warmer horizon 150; sidebar virtualization (overscan 8);
rAF pan; wheel accumulator (threshold 100 / lockout 200ms / quiet 150ms);
cached name-sort order; watcher coalescing; crash-capped reload; deferred
cache eviction; quit-time flush.

---

## 6. Prioritized recommendation list

**Quick wins (CSS/markup only, ~1 day):**

1. Lift `--color-text-muted` to AA (4.1).
2. Unify the bottom notification stack (2.8).
3. Platform-conditional title bar padding; fix or remove the dead 800/600px
   breakpoints (2.1, 2.2).
4. Info-bar shrink/ellipsis behavior; thumbnail-size vs sidebar-width guard
   (2.4, 2.5).
5. Transform-based skeleton shimmer (5.1).
6. Drop the duplicate empty-folder error banner (3.8).

**Medium (component work, ~2–3 days):**

7. Picture-mode exit affordance on pointer movement (2.7).
8. Cursor-anchored Ctrl+wheel zoom; rAF-throttled pinch (3.3, 3.4).
9. Load cancel + scanned-count progress (3.1).
10. Listbox arrow-key navigation; context-menu arrow keys (2.11, 3.9).
11. Theme popover instead of cycle button (3.5).
12. Coarse-pointer chevrons + swipe navigation (2.10).

**Larger (feature work):**

13. Multi-select and batch operations in the filmstrip (3.2).
14. Breadcrumb / parent-folder navigation (2.13).
15. Path input suggestions from recent folders (2.12).
16. Toolbar overflow menu below 1100px (2.6).

---

## 7. Notes on things that look like bugs but are intentional

- Pure black in picture mode (`styles.css:908`) — documented justified
  exception in the plan.
- Inter font, dark-only mode — documented overrides in the plan.
- No menu accelerators for navigation keys (`menu.ts:10-12`) — deliberate;
  the renderer owns those bindings.
- Wheel lockout capping sustained flicks at 5 navigations/second — deliberate
  gesture shaping (`wheel.ts`).
- `viewer-image { pointer-events: none }` — deliberate; the stage owns all
  pointer handling so drag/zoom never fights the image element.