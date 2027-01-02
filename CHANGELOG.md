# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.2.1] - 2027-01-02

Performance, cache/sandbox hardening, and cross-layer reliability pass.

### Performance
- **Faster cold interactive previews (`-32%`)**: interactive preview generation
  returns immediately and detaches opportunistic thumbnail derivation (capped
  at 2 concurrent derivations and skipped when already cached or in flight).
- **Batched warming walks (`32×` faster over network RTT)**: deduplicated
  batched existence checks replace serial `fs.access` loops in the preview
  warmer.
- **Contact-sheet & UI hot paths**: `GridView` quantizes scroll updates to
  row-window changes (`-99%` scroll commits); `TagEditor` hoists folder-wide
  tag counts out of per-keystroke filtering (`2×` faster); `Histogram` memoizes
  only the active mode's SVG paths; `CompareView` rAF-coalesces touch pinch and
  memoizes individual panes; `Sidebar` uses `decoding="async"` and ref-backed
  roving navigation.
- **Headless server throughput**: short-TTL (3 s) LRU path-sandbox cache,
  concurrent `/api/dirs` and batch path resolution, RFC 9110 weak/multi-value
  `If-None-Match` (`304`) with `Cache-Control` on static assets and originals,
  and scheduled thumbnail-cache cleanup in `server/cli.ts`.

### Fixed
- **Web hot-swap**: `isSamePreviewMetadataHydration` and
  `isPreviewToOriginalUpgrade` now recognize web `/media/preview?` and
  `/media/original?` URLs alongside desktop `pbprev:`/`pbimg:`.
- **Directory loading & tags safety**: folder display no longer waits on
  `_tags.json`, late-resolving `_tags.json` reads cannot clobber in-session
  tag/favorite edits or trigger unhandled rejections, coalesced watcher reloads
  follow the newly loaded folder, and `tags-store` refuses to overwrite a
  structurally invalid `_tags.json`.
- **Cache, drag-out & file-ops integrity**: quit handling waits for in-flight
  metadata flushes; `pb*` protocols and caches reject non-finite `Infinity`
  identities and key in-flight decodes by content identity; `file:start-drag`
  uses cached thumbnails + a 1×1 PNG fallback on macOS without blocking the UI
  thread on `statSync`; case-only rename checks use `fs.lstat` with 64-bit
  bigint inodes and fail closed on symlinks/hardlinks.
- **Server streaming, sandbox & watcher resilience**: `pipeline()` streaming
  tears down source FDs cleanly on client abort or read errors; `path-sandbox`
  never caches `forWrite` misses and evicts symlinked/Windows paths properly;
  `watcher-hub` uses bounded exponential backoff on transient errors and stops
  on permanent errors; `web-bridge` guards out-of-order loads with a sequence
  counter and keeps the 30 s fetch timeout active through body reads.
- **Viewer, Grid & Compare edge cases**: fixed `GridView` scroll-to-selection
  recovery after empty/filtered states, `CompareView` `pointercancel` discarding
  queued pinch zoom, rotated photos snapping during drag/wheel gestures,
  Picture Mode touch swipe when not overflowing, native wheel re-binding after
  Grid → Loupe switches, and `Compare` pane container queries.

### Changed
- Consolidated duplicated `_tags.json` queue/store logic into
  `electron/tags-store.ts` and shared popover dismiss logic into
  `useDismissablePopover`; extracted `useHotSwapUrl`, `src/utils/gesture.ts`,
  and `getFolderName`; removed dead `tags:add` IPC / exports and 7 unused CSS
  selectors.

## [3.2.0] - 2027-01-01

iPhone Duo Safari fixes and inline Grid subfolders.

### Added
- **Inline subfolder navigation in Grid View**: a horizontally scrollable
  subfolder strip between the header and the scroll container (outside the
  virtualization math), tappable folder cards on photo-less folders with an
  Up-one-level pill, and touch single-tap drill-in in the Folder Browser.
- **`supportsSvgSharpen` capability gate**: Sharpen hides cleanly on WebKit
  (iOS/iPadOS/macOS Safari), where the `feConvolveMatrix` filter renders solid
  black; a persisted `sharpen = true` can never apply on those browsers.

### Fixed
- The `...` More popover: flat darkroom menu rows inside sections, internal
  scrolling within safe-area bounds, and the toolbar stacked above the viewer
  chevrons so the popover is never painted over.
- Coarse-pointer touch targets no longer overflow the path bar on folded
  phones; path-bar buttons sit centered at 32px inside a 38px bar.
- The unfolded portrait (`769–1100px`) toolbar aligns to two clean rows with
  no orphan separator, while the folded phone stays a single row.

## [3.1.0] - 2027-01-01

Mobile, tablet, and iPhone Duo Safari optimization.

### Added
- **iOS Safari PWA fidelity**: `viewport-fit=cover`, safe-area insets, `100dvh`,
  a Web App Manifest, and a 180×180 Apple touch icon so Add-to-Home-Screen gives
  true edge-to-edge fullscreen.
- **iPhone Duo posture-aware layout**: folded cover screen defaults to Grid with
  a collapsed sidebar and a bottom culling bar; unfolded dual canvas reflows
  live via `ResizeObserver` without losing selection, filters, or the Compare
  pair, and Compare sits side-by-side across the fold with progressive
  `horizontal-viewport-segments` crease alignment.
- **Native-feeling touch gestures**: 1-finger swipe/pan, 2-finger pinch-zoom
  (synchronized across both Duo halves when Sync Lock is on), pointer-driven
  double-tap zoom, single-tap immersive chrome hide, and Compare pane stepping
  buttons for keyboards-less phones.
- **Touch multi-select** in Grid View via a Select/Done toggle, plus a slim
  mobile toolbar tier, EXIF bottom sheet, slide-over sidebar, and coarse-pointer
  16px inputs and 40–44px touch targets.

### Fixed
- CSS cascade order that hid the mobile sidebar backdrop and EXIF sheet
  grabber/scrim; dead slim-toolbar conditional that dropped the Tag and
  Favorites filters; gesturestart guard that never bound when booting in Mobile
  Grid View; touch-select cleanup that wiped desktop multi-selections.

## [3.0.0] - 2027-01-01

Headless web server: the same Darkframe UI in any desktop browser.

### Added
- **Zero-Electron HTTP server** (`npm run serve`): `node:http` only, serving a
  single photo root as virtual POSIX `/` with strict realpath confinement, an IP
  allowlist (loopback, RFC1918, Tailscale, Docker bridge), a drive-by CSRF guard
  on every POST, and an optional `--token` passphrase gate exchanged for an
  HttpOnly session cookie.
- **Shared backend core**: the thumbnail, preview, and metadata caches and the
  scan/EXIF/tags/scheduler/protocols modules are now pure Node, imported by both
  the Electron shell and the server with zero behavioral change to the desktop.
- **Web-mode renderer**: a fetch transport bridge, a server folder browser, an
  auth unlock gate, root-label breadcrumbs, `?dir=` deep-linking, and a
  curate-only UI (browse, zoom, sharpen, rotate, EXIF + histogram, tags,
  favorites, search, slideshow, download) with no remote delete or rename.
- **Docker packaging**: multi-stage `node:22-slim` image plus a Synology
  Container Manager compose template; watchers hibernate when no tab is
  connected and the preview cache honours `--cache-max-mb`.
- **SSE live reload**: directory changes stream to connected tabs and the
  watcher closes the moment the last tab disconnects.

### Fixed
- Media routes reject non-image files instead of streaming them on the decode
  fallback; Download original uses RFC 5987 filenames so non-ASCII names work.
- The server config loads only after auth, so token servers keep their root
  label and read-only mode, and no app chrome flashes before the unlock gate.

## [2.3.0] - 2027-01-01

Keyboard-first favorites across every view.

### Added
- **`Shift+F` favorite toggle** in Loupe, Grid (single and multi-selection), and
  Compare (active pane), with `F` still toggling fullscreen and the filmstrip
  typeahead bypassing `Shift+<letter>` so the shortcut never collides.
- **Favorites filter** in the toolbar (and the compact More menu): a quiet star
  button with a live count badge that appears once a folder has favorites,
  composing orthogonally with the tag filter, Untagged mode, and filename
  search.
- **Warm-amber star badges** on favorited photos in the filmstrip, the contact
  sheet, the viewer info bar, and each Compare pane, over a dark halo that
  stays crisp on bright photos; per-theme `--color-favorite` tokens.
- **Batch Bar and context-menu** Favorite / Unfavorite entries honoring the
  whole multi-selection, and a `Shift + F` row in the Help dialog.
- **Backward-compatible storage**: an optional `favorite` flag inside the
  existing `_tags.json` — no second file, no schema bump, never written as
  `false`, and migrated automatically on rename.

### Fixed
- Relaxing one filter now restores the first image under the remaining
  filters instead of stranding the viewer on the empty card.
- The context-menu favorite label always describes what the click will do to
  the whole multi-selection.
- The filtered-empty card reads "active filters" / "Clear filters" for tags,
  filename search, and favorites alike.

## [2.2.0] - 2027-01-01

Concept C logo, darkroom inspector, and silent auto-update.

### Added
- **Live histogram in the Photo Info drawer**: an RGB/Luminance chart computed
  client-side from the cached thumbnail (zero extra IPC), with quarter-stop
  guides, a click-to-toggle RGB/Luma mode, and shadow/highlight clipping dots.
- **Non-destructive 90° view rotation (`R` / `Shift+R`)**: a session-only view
  transform with full geometry through every zoom/pan/fit path, an info-bar
  button, and context-menu entries. Originals on disk are never modified.
- **Multi-platform silent auto-update**: `electron-updater` on Windows NSIS and
  Linux AppImage (silent delta download, install on quit, restart pill), a
  notify-only GitHub Releases fallback for unsigned macOS and Linux `.deb`, and
  a Help-menu check/auto-check pair with a persisted preference.
- **Concept C logo**: the darkroom slide-frame mark in the title bar and a
  multi-resolution ICO packer over the committed master artwork.

### Fixed
- Histogram charts plot peaks at the top and empty bins on the baseline.
- 180° rotation no longer stretches non-square photos.
- The notify-only Download button works from sandboxed preloads.
- The auto-check preference survives restarts when toggled from the Help menu.

## [2.1.0] - 2027-01-01

Side-by-side compare mode.

### Added
- **Compare Mode (`C`)**: a third view mode comparing any two photos from the
  loaded folder side by side — Left as the benchmark, Right as the candidate.
  Enter from `C`, the toolbar Compare button, or the Batch Bar; exit with `C`
  or `Esc` back to where you came from, `Enter` into Loupe, `G` into Grid.
- **Synchronized zoom & pan**: double-click anchors both panes to 100% on the
  clicked point; drag and Ctrl+wheel move both panes through one rAF-coalesced
  direct DOM transform write. The Sync Lock (`L`) flips between `Synced` and
  `Independent`; re-locking preserves the relative offset created while
  unlocked.
- **Culling loop**: `←`/`→` step the active pane skipping the opposite, `Tab`
  flips panes, `X` swaps, `Del` trashes the active pane and advances, `F2`
  renames in place, `T`/`I`/`Ctrl+C` track the active pane, and Sharpen is
  shared across both panes.
- **Per-pane chrome**: slim compare header (sync pill, swap, zoom controls,
  Done), 50/50 split with divider, A/B corner badges and active top bar, and
  compact footer strips with position, filename, resolution, size, and
  clickable tag chips.
- Each pane hot-swaps the 2560px preview for the full original when zoomed,
  holding the previous frame until the new one loads.

## [2.0.1] - 2027-01-01

Grid view width fix.

### Fixed
- **Contact sheet spans the full panel width**: with the sidebar hidden in
  Grid View the two-track layout stranded the viewer panel in the empty
  auto track, collapsing the grid to a single column on every screen. The
  single-column template now applies whenever the sidebar is hidden, so the
  grid computes its real column count at any window width.

## [2.0.0] - 2027-01-01

Darkframe rebrand and the contact sheet / grid view.

### Changed
- **Rebrand to Darkframe**: every user-facing surface — window title, About
  dialog, empty states, installer name (`Darkframe-Setup-{version}.exe`),
  AppUserModelId, and CI/shipcheck paths — now reads Darkframe. Internal
  identity is untouched on purpose: the package name stays `picture-browser`,
  all `pictureBrowser.*` preferences, recent folders, tags, and disk caches
  survive the upgrade with zero migration.
- **Crisp thumbnails**: the sidebar/grid thumbnail cache is now `320×240`
  under an isolated `v3|` cache key, so stale `192×144` entries regenerate
  automatically without invalidating the `v2|` preview cache.

### Added
- **Contact Sheet / Grid View (`G`)**: a virtualized multi-column grid with
  smart startup modes (a launched file opens Loupe, a launched folder opens
  the contact sheet, same-folder reloads preserve your view), density
  persistence (`S`/`M`/`L`, Ctrl+wheel steps), a header bar with live count,
  cancel, inline `/` search, and skeleton/empty states.
- **Full 2D keyboard in Grid View**: arrows move by cell, Shift+arrows extend
  the selection range, PageUp/PageDown jump pages, Home/End jump ends,
  `Enter` or double-click drills into Loupe, and the layered Escape stack
  closes modals, collapses selection, then exits the grid.
- Grid View pauses preview warming and neighbor prefetching, hides the
  sidebar, and unmounts the viewer so browsing a large contact sheet costs
  nothing beyond the thumbnail window.

## [1.8.0] - 2027-01-01

Keyboard-first tagging system.

### Added
- **Quick Tag Editor (`T`)**: one unified control for the active photo and for
  multi-selections — solid chips for tags every target carries, dashed `k/N`
  partial chips for tags only some carry (chip body promotes to all, `×`
  removes), an upward autocomplete sorted by folder usage, and full keyboard
  ergonomics (`Tab`/`Enter`/comma to commit, `Backspace` on empty input to
  remove the last chip, `Esc` to dismiss). No backdrop: the photo stays
  unobstructed while tagging.
- **Tag Filter upgrades (`Shift+T`)**: live per-tag counts for the loaded
  folder, an **Untagged** filter mode (with checkboxes that switch back to AND
  on click), auto-focused search, and a Clear action that also resets the mode.
- **`Ctrl+A`** selects every filtered image in the filmstrip.
- **Instant-save tagging**: every add/remove writes `_tags.json` atomically
  through a per-directory serialized queue and returns the updated index
  straight into React state — no folder rescan, and the directory watcher
  suppresses its own writes so no redundant reload fires.
- **Rename synchronization**: renaming a file (`F2` or batch sequence)
  migrates its `_tags.json` entry to the new name automatically.
- New entry points: `Edit tags…` in the right-click menu and a quiet `+`
  button in the viewer status bar.

## [1.7.3] - 2027-01-01

Sharpen strength slider.

### Added
- **Sharpen strength popover**: the toolbar Sharpen button now opens an anchored
  popover with an On/Off switch and a continuous `0–200%` strength slider
  (default 50%; double-click or the Reset button restores it). Strength is
  persisted as `pictureBrowser.sharpenStrength`, and `S` still toggles instantly
  while preserving the remembered strength — confirming with a toast in
  fullscreen/picture mode. Dragging the slider previews the convolution kernel
  imperatively through a single coalesced rAF (zero re-renders of App/Viewer/
  Sidebar) and commits on release. The compact More menu carries the same
  toggle and slider.

## [1.7.2] - 2026-12-31

Sharpen toggle for the main canvas.

### Added
- **Sharpen toggle (`S` / toolbar button)**: a GPU-composited SVG convolution
  filter (`feConvolveMatrix`) applied to the decoded bitmap on the main canvas —
  no re-encode, no second cache, instant toggle. Sharpens the screen-size
  preview and the full original alike, and animated images too. Persisted across
  restarts; exposed as a toolbar button and in the compact More menu.

## [1.7.1] - 2026-12-31

Review-driven performance pass across the renderer, the Electron main process, and
packaging. Numbers below are measured on the benchmark album (`bench-data/album`,
1000 images) and the packaged Windows x64 build unless noted.

### Performance

**Renderer — interaction latency**
- Ctrl+wheel zoom and picture-mode wheel pan now commit at most once per frame
  (rAF-coalesced, mirroring pinch) instead of per event; the zoom-anchor rects are
  read before the commit so they no longer force layout after a style write.
- The filename filter is deferred (`useDeferredValue`): the input stays synchronous
  while the list re-filters at low priority; per-item name lowercasing is hoisted.
- `Viewer`, `Sidebar`, and `ExifPanel` are memoized against stable gesture-handler
  identities; cursor-hide, mode-exit, and drag-over flags moved off root state to
  direct DOM writes, so high-frequency UI no longer reconciles the whole tree.
- The sorted-order cache now covers every sort field — non-name sorts stop re-running
  an O(N log N) sort on each streamed metadata batch.
- Sidebar resize is rAF-batched and preference writes are debounced (300 ms trailing);
  preview warming waits for the metadata stream to settle instead of walking
  placeholder-heavy lists mid-stream.

**Main process — startup**
- `sharp` and `exifr` are lazy-loaded on first use instead of at boot, and the window
  uses `show: false` + `ready-to-show`. Cold start (bench:startup, 5 runs): total
  median **1253.4 ms → 615.2 ms (−50.9%)**, p95 **1557.8 ms → 676.5 ms (−56.6%)**;
  ready→first-image **776.6 ms → 358 ms (−53.9%)**.

**Packaging**
- `react`, `react-dom`, and `lucide-react` moved to devDependencies (renderer-only,
  inlined by Vite): `app.asar` **30.34 MB → 2.50 MB (−92%)**.
- Locale packs pruned to `en-US` only: **41.6 MB → 0.48 MB**. `asarUnpack` narrowed
  to `@img/sharp-win32-x64`. Installer **80.36 MB**.

**Measured end-to-end (bench:e2e, 20 navigations)**
- First image **862 ms → 662 ms (−23.3%)**; navigation mean **90.7 ms → 75.7 ms
  (−16.5%)**, p50 61 ms. Main-process RSS peak rose 513.5 MB → 699.9 MB (+36.3%) as
  the lazy-loaded libvips stays resident after first decode — a deliberate
  startup-for-steady-state tradeoff, flagged for the record.
- Installed-binary smoke test: first image renders, warm navigation flips in
  single-digit ms, and the EXIF/ICC probe confirms `sharp` runs inside the packaged
  `asarUnpack` (no `nativeImage` fallback).

### Added
- `bench:startup` cold-start benchmark (spawn → ready-to-show → first image, N runs,
  median/p95) and memory sampling in `bench:e2e`; bench freshness guard, a recorded
  results file, and a mixed-format album; a packaged-app CI job that launches the
  built exe.

### Changed
- `shipcheck.cjs` relocated from gitignored `bench-data/` to `scripts/` with
  env-var-driven paths, and hardened: it now picks the first *image* in the album
  (a stray `Thumbs.db` previously sorted first and left the viewer empty), polls for
  the CDP page target, and waits for the first image before asserting.
- `eslint` enforces `no-console` (error/warn allowed) in prod code; tsconfig uses
  `moduleResolution: "Bundler"` and incremental Electron builds.

## [1.7.0] - 2026-12-27

UI/UX responsiveness and workflow pass: WCAG AA contrast and stacked notifications; immersion affordances, cursor-anchored zoom, and load cancellation; multi-select batch operations, breadcrumb navigation, path suggestions, and compact toolbar overflow.

### Added
- **Multi-select and batch operations**: Ctrl/Cmd-click toggles, Shift-click
  ranges; batch bar offers Copy, Add tags (new `tags:add` IPC writing
  `_tags.json`), Rename sequence with a confirmation dialog and live
  preview, and Trash with confirmation. Escape collapses the selection first.
- **Breadcrumb navigation**: up-one-level button and clickable folder
  segments (UNC-aware) inside the path bar; the input swaps in on edit.
- **Path suggestions**: recent-folder dropdown while typing, arrow-key
  selection; plain Enter always opens the typed path.
- **Picture-mode exit pill**, **load cancel**, **swipe navigation** with
  coarse-pointer chevrons, **theme picker popover**, and **keyboard
  coverage** for the thumbnail listbox and context menu.
- **Compact toolbar overflow**: More menu below 1100px via `matchMedia`.

### Changed
- Ctrl+wheel zoom anchors to the cursor; pinch zoom commits once per frame.
- Path-bar Open/Browse/Open-picture stay enabled during a load.
- Selected thumbnails show an inset accent outline in multi-selection.

### Fixed
- WCAG AA muted text in every theme, with an automated contrast assertion.
- One stacking notification column for error/toast/slideshow messages.
- Windows-only title-bar caption reserve; unreachable breakpoints removed.
- Info-bar and thumbnail degradation instead of silent clipping.
- Empty-folder double report; compositor-only skeleton shimmer.

## [1.6.0] - 2026-12-25

Color & orientation accuracy, on-demand EXIF Photo Info, and daily workflow glue.

### Added
- **On-demand EXIF Photo Info drawer (`I`)**: parses EXIF/ICC headers on demand via `exifr` (`file:read-exif` IPC) with zero folder-scan overhead, showing focal length, aperture, shutter speed, ISO, camera, lens, exposure bias, date taken, color profile (e.g. Display P3 / Adobe RGB / sRGB), and file details
- **Recent folders**: persists the last 10 opened folders across `File → Open Recent`, a Path Bar history popover, and the empty state
- **Clipboard, OS Reveal & Native Drag-Out**: selection-safe `Ctrl+C` Copy Image (EXIF-rotated via `sharp`), Copy File Path, Reveal in Explorer (`shell.showItemInFolder`), and synchronous native file drag-out (`webContents.startDrag`) from viewer and filmstrip
- **Safe file operations**: validated inline Rename (`F2`, preserving extensions and blocking overwrites/illegal/reserved names) and recoverable Move to Trash (`Del` via `shell.trashItem`) with smooth selection advance
- **Frosted right-click Context Menu & toasts**: viewport-clamped context menu on viewer stage and filmstrip thumbnails with confirmation toast feedback
- **Viewer position indicator & fast filtering**: persistent `1 / N` counter in the viewer status bar (visible when the sidebar is collapsed), `/` shortcut to expand and focus the filename filter, and sidebar-focused typeahead (`dsc_`) with auto-clearing prefix badge

### Fixed
- **EXIF orientation & ICC color profile fidelity**: switched preview and thumbnail decoding to `sharp` (`.rotate()`, `withoutEnlargement: true`, `.keepIccProfile()`, `.jpeg()`) with logged `nativeImage` fallback for formats libvips doesn't decode (e.g. BMP) and `asarUnpack` for packaged builds — eliminating Display P3 / Adobe RGB saturation shifts on preview → original hot-swap and preventing small-image upscaling
- **Post-rotation dimensions**: `electron/scan.ts` now swaps `width`/`height` for EXIF orientations 5–8; bumped disk cache keys (`v2|`) and metadata snapshot (`metadata-cache-v2.json`) so stale pre-rotation/untagged cache entries refresh cleanly
- **Wasted warming on small images**: `previewWarmOrder` now skips images `<= 2560px` that are served directly as originals

## [1.5.0] - 2026-12-25

UI & UX modernization release: layered dark theme spectrum, integrated dark Windows title bar, compact single-row icon toolbar, floating viewer HUD, and richer browsing controls — with all existing keyboard shortcuts preserved.

### Added
- **Three built-in dark themes**: switch between **Obsidian** (default cool studio dark), **Darkroom** (zero-chroma carbon + warm amber), and **Mid-Gray** (exposure-neutral studio gray), persisted across restarts with theme-synced Windows title bar colors
- **Integrated dark Windows title bar**: `titleBarStyle: 'hidden'` + `titleBarOverlay` paired with a draggable 32px title bar that auto-hides in fullscreen and picture mode
- **Resizable & collapsible sidebar**: drag the right-edge handle (`220–480px`, persisted) or collapse the filmstrip from the toolbar without entering picture mode
- **Quick filename filter**: filter the current folder by filename right from the sidebar header, composing cleanly with tag filters
- **Floating frosted-glass Viewer HUD**: bottom-right Zoom pill (`-` / live zoom `%` / `+` / `Fit` / transparency checkerboard toggle for PNG/WebP/SVG) and hover-revealed prev/next edge chevrons
- **True zoom-at-cursor on double-click**: double-clicking toggles between fit and 100% centered on the clicked image coordinate in both normal and picture mode
- **Clickable tag chips & drag-over overlay**: click any tag in the viewer status bar to toggle filtering directly; dragging files or folders over the window shows a translucent drop overlay; empty states include direct `Open Folder` and `Open Image` actions

### Changed
- **Compact 48px single-row toolbar (`lucide-react`)**: unified Path Bar with inline Open / Browse / Open Picture / Refresh buttons, compact Sort / Fit / Thumbnail controls, theme switcher, and hotkey tooltips
- **Modernized filmstrip, status bar & modals**: borderless thumbnail cards with left accent selection rail (replacing the neon glow), custom 6px dark scrollbars, tabular monospace metadata (`--font-mono`), compact 32px viewer status strip, frosted modal backdrop with motion-safe entrance, `<kbd>` keycap grid in `HelpDialog`, segmented pills + custom toggle switches in `SlideshowConfig`, and segmented `AND | OR` pills + search icon/clear + focus ring in `TagFilter`

## [1.4.7] - 2026-12-25

Performance, resource allocation, and architecture simplification release.

### Performance
- **Zero-blocking, zero-copy cache serving**: identity-keyed local disk-cache hits in `pbthumb://` and `pbprev://` now bypass the CPU decode scheduler completely and stream zero-copy `Uint8Array` views instead of copying full JPEG buffers
- **No Phase A → Phase B reload churn**: sentinel (`v=0&sz=0`) and unversioned protocol responses emit `no-store` instead of `immutable`, and the viewer preserves the hydrated preview URL on Phase B arrival while still reloading on subsequent on-disk edits
- **Faster startup and cold scans**: deferred initial cache cleanup by 30 seconds so cold boot doesn't contend with first paint; parallelized preview cache eviction (concurrency 32); reused Phase B file stats in Phase C dimension reads with bounded concurrency; dropped redundant `fs.access` before reading `_tags.json`
- **O(1) decode scheduler**: replaced linear scans and per-dequeue sorting with immediate interactive dispatch and head-indexed FIFO queues
- **Bounded warming and prefetch**: capped `previewWarmOrder` to a 150-item horizon with signature deduplication; capped `useNeighborPrefetch` to a 64-entry LRU set with automatic continuation when decode slots free up
- **Smoother UI and large-folder streaming**: `requestAnimationFrame`-driven DOM panning in picture mode (eliminating per-pixel `App` re-renders); range-gated `Sidebar` scroll updates without a hidden duplicate list under skeletons; cached name-sort path order to skip O(N log N) `Intl.Collator` re-sorts across metadata batches; O(1) pre-indexed tag `Set` filtering; referentially stable `useImageNavigation` callbacks and memoized `Toolbar`; throttled cursor auto-hide

### Fixed
- **Preview warmer concurrency and memo cliff**: removed the dead drain loop that stole semaphore wakeups from `acquire()`, guarded against stale-generation submissions after wakeup, skipped sentinel `(0, 0)` entries, and replaced the 5,000-entry `memo.clear()` wipe with oldest-entry eviction
- **Metadata cache**: promoted LRU recency on hit, avoided allocating temporary `Object.entries` arrays on load, and switched flush scheduling to trailing debounce
- **Single-instance startup & shell guards**: gated `app.whenReady()` inside the single-instance lock, validated `directoryPath` types on IPC handlers, and guarded `pendingAssociationPath` after initial consumption
- **Viewer & slideshow correctness**: aborted cancelled hot-swap original preloads, cancelled both outer and inner `requestAnimationFrame` IDs on slideshow transitions, fixed `stopAtEnd` / `!loop` termination in shuffle mode, fixed drag-to-pinch pointer handoff, and replaced the hardcoded `calc(100vh - 180px)` `fit-height` rule with real stage height

### Changed
- Extracted shared `electron/disk-cache.ts` (memoized `ensureDir` with `ENOENT` recovery, inflight thumbnail deduplication, reused joint-thumbnail cache keys) and `src/components/SlideshowTransition.tsx`
- Unified mouse drag, touch drag, and pinch zoom on Pointer Events (removing `onMouseDown` and always-on global mouse listeners)
- Shared IPC contract types in `src/types.ts` directly from `electron/types.ts`; removed dead `bg=2` protocol path, redundant `readValidPreview`, unused `selectedImageUrl`, and dead/duplicate CSS rules

## [1.4.6] - 2026-12-25

Hotfix — **v1.4.5 could not load any folder at all** and should not be used.

### Fixed
- **`directory:load` returned the bare images array on the success path** while the renderer expected the new discriminated `{ ok, images }` shape — so every load was treated as a failure. The round-4 wave changed both sides of the contract but not the wire between them: unit tests mocked both ends in the new shape, `ipcMain.handle` is untyped, and the pre-release smoke test was accidentally run against the previously installed binary, so nothing caught it. The handler now carries an explicit `DirectoryLoadResult` return-type annotation — the mismatch is a compile error from here on — and the preload boundary casts were brought in line with the real contract

## [1.4.5] - 2026-12-25

The review-round release: file watching, shell hardening, error fidelity, cache and warming throughput — plus test coverage of the composition core (60% → 76% lines). **Broken: see 1.4.6.**

### Added
- **File watching**: the loaded folder is watched (debounced, best-effort) and reloads itself when it changes on disk — same-folder reloads keep content on screen and preserve the selection by path; events during an in-flight load coalesce into one trailing reload
- **Edit menu** (cut/copy/paste/select-all) so the standard accelerators work in the renderer's inputs
- **Content-security policy** on the renderer document
- **Discriminated directory-load errors**: the banner now reports why a load failed ("not a directory", "permission denied") instead of a generic message
- **Benchmark npm scripts** (`bench:dataset`, `bench:scan`, `bench:thumbs`, `bench:decode`, `bench:e2e`)

### Fixed
- **Cache keys normalised for Windows**: case and separator variants of the same file collapsed to one cache entry and one decode across thumbnails, previews and the metadata cache
- **Cache caps enforced during the session**, not only at startup; thumbnail cleanup runs at bounded concurrency instead of an unbounded fan-out
- **Warming throughput**: generations submit to the scheduler in bounded batches instead of one at a time, and existence checks are memoised per content identity so re-walks cost nothing
- **Metadata cache**: snapshot keys normalised on load as well as write; the quit-time flush and the debounced flush can no longer clobber each other's temp file
- **Association opens no longer dropped**: paths arriving before the renderer's listener attaches are parked and handed over by the first `get-initial-path` call; `initialFilePath` clears after first use
- **Tag index shape validated** before reaching the renderer; a hand-edited `_tags.json` with a wrong shape is ignored with a log instead of poisoning the filter UI
- **Metadata stream now carries mimeType and isAnimated**, so animated originals are recognised without a second pass
- **Neighbor prefetch**: bounded to four in-flight decodes (the prefetch URL is byte-identical to the display URL and rides the interactive lane), measured against the real viewer stage instead of the window, and cleared when the folder changes
- **Touch pan**: one-finger drag pans an overflowing image; the grab cursor only shows while the image can actually pan
- **Error banner** sits above the viewer info bar; **thumbnail tag rows** no longer clip at small sizes; **filled toolbar buttons** meet WCAG AA contrast on the darker accent
- **Benchmarks tell the truth**: the cold scan phase runs in a child process (the old in-process "cold" run was a warm number), the e2e userData directory is wiped between runs, and the dataset weight note matches measurement
- **Warming memo completes on success**: a generated preview now updates the existence memo — previously every post-navigation re-walk re-submitted generations for exactly the files warming itself produced; failed generations deliberately retry next walk
- **Renderer crash-loop guard**: crash recovery caps at three reloads per minute — a renderer that crashes deterministically no longer loops forever
- **Zero-coverage cores tested**: `App.tsx` composition and the viewer transform gain real tests — boot, keyboard ownership, drop-to-open, touch pan, pinch, cursor affordance

### Changed
- CI gains a concurrency group and a timeout; the renderer build and coverage were already gated
- Planning documents closed out; UI plan checkboxes synced with verified reality

## [1.4.4] - 2026-12-25

Hardening release — fifteen correctness fixes from an independent code review, plus tooling that makes the next review redundant.

### Fixed
- **Sidebar scroll lock**: the filmstrip re-centered on the selection in response to *any* scroll — you literally could not scroll away from the current image. It now re-centers only when the selection actually changes
- **Status invisible in picture mode**: the error banner and slideshow indicator layered underneath the picture-mode stage; both now sit on a proper notification rung of the z-index scale
- **Zombie slideshow**: emptying the image list stopped the timer but left the "Slideshow playing" indicator running forever
- **One corrupt tag index took the whole folder down with it** — tag data now fails independently of the folder load
- **Hotkeys fired inside selects and on modified combos**: Ctrl+F typeahead, arrow keys in dropdowns, and Alt/Ctrl/Meta combinations no longer trigger navigation or the slideshow
- **Files at drive roots opened the wrong folder**: the parent of `C:\photo.jpg` resolved drive-*relative* instead of to `C:\` — and the test suite was verifying a copy of the logic rather than the real thing
- **Replaced files kept showing stale bytes** for the rest of the session: original-image URLs now carry content identity like the cache tiers do
- **Crash-corrupted caches**: a mid-write crash left truncated JPEGs that then served as valid cache hits. All cache writes are atomic now, undecodable files no longer poison the thumbnail cache, and zero-length entries self-heal
- **Metadata cache lost the last seconds of work on quit** and a failed flush was never retried; quit now flushes pending entries exactly once
- **Decode scheduler lane leak**: synchronously-throwing tasks leaked their lane permanently — enough of them silently starved thumbnails and warming
- **Stuck spinner on memory-cached images**: the loading-state reset could fire *after* the load event, leaving the spinner up and dimensions zeroed forever
- **"No images loaded" lies**: filters that exclude everything now say so — with a Clear filters button — instead of claiming no folder is open
- **Descending sorts reversed ties**: equal-sized files appeared backwards
- **Modal close dropped focus to `<body>`**, stranding keyboard users; focus now returns to whatever had it before the dialog opened

### Tooling
- **Tests are typechecked now** — wiring that in surfaced 28 latent type errors, all fixed
- **CI runs the production build** and **measures coverage** (baseline: 58% statements, report as artifact; no thresholds to game)
- Copied-implementation tests rewired to import the real modules; a phantom test file describing a nonexistent function was deleted
- Stale planning documents closed out

## [1.4.3] - 2026-12-24

UX overhaul release — fifteen cold-read findings addressed, from broken promises to missing affordances.

### Added
- **Drag-and-drop opening**: dropping a folder or image anywhere in the window opens it — the hint in the empty state finally tells the truth
- **Session persistence**: window size/position/maximized state, last opened folder, sort field and direction, thumbnail size, and fit mode all survive restarts; launching the app picks up where you left off
- **Native menu bar** (File / View / Help, press Alt) with an About dialog reporting the running version; the window title now shows the current file or folder
- **"Open with" support**: the installer registers image type associations, and the app ships with a real icon instead of the Electron default
- **Double-click zoom** toggle, wheel-pan while zoomed (Shift+wheel pans horizontally), pinch-zoom capture, and a zoom percentage readout
- **Slideshow feedback**: a quiet "Slideshow playing" pill while running, a "paused" flash when stopped, and the cursor auto-hides after 2.5s of stillness in fullscreen, picture mode, and slideshow
- **Version display** in the help dialog
- PageUp/PageDown navigation, F1/? for help, Enter in the path bar opens the typed folder, and browse dialogs start in the current folder

### Fixed
- **Trackpad over-skipping**: wheel navigation now accumulates gestures instead of firing per raw event — one flick is one flip
- **Pan reset on every zoom step**: zoom-into-a-corner works now
- **Hotkeys firing behind open dialogs**: Space no longer toggles the slideshow invisibly while a modal is open, and Escape follows a sane priority order (modal → slideshow → fullscreen → picture mode)
- **Refresh silently wiped active tag filters**, and a failed folder load destroyed your current session — failures now report without destroying state
- **Corrupt/undecodable images looked like a blank viewer** — load errors surface in the viewer itself, the error banner is dismissable, and the skeleton grid no longer renders on top of stale thumbnails
- **Filmstrip re-centering on every keypress**, tag collisions on shared basenames, and invisible active tag filters (the Tags button now shows a badge)
- **Slide transitions contradicted reverse navigation** — they now mirror the actual direction of travel, even for shuffle and reverse-order playback
- **"0 B / Unknown" placeholder lies**: grid cards show streaming shimmer until real metadata arrives
- A transition duration can no longer be configured to outlast its slide interval

### Changed
- Thumbnail list uses proper listbox/option semantics with live position announcements; sort direction shows an arrow glyph; help content documents the actual current feature set

## [1.4.2] - 2026-12-23

Network-drive performance release. Measured over real SMB (`\\localhost` loopback exercises the full protocol stack) on the 1000-image 24MP benchmark album.

### Fixed
- **Idle preview warming never actually worked**: it was gated on a UI mode that is off in normal browsing, and its pacing mechanism (requestIdleCallback) barely fires in a static viewer. Warming now runs in the main process at real speed — measured ~4 previews/sec sustained, so a cold album becomes a warm album within minutes of browsing (previously: approximately never)
- Cache hits no longer stat the original file: thumbnail/preview URLs carry the scan-observed content identity, so serving a cached image requires zero filesystem roundtrips on the source. On network drives every stat is a network roundtrip — warm browsing used to pay several per navigation
- Browsed files are no longer read twice over the network: generating a screen-size preview now derives the filmstrip thumbnail from the same decode in one pass

### Measured (loopback SMB, before → after)
- Cold machine-gun navigation: 380ms → 188ms mean
- Warm machine-gun navigation: 70ms → 20ms p50
- Idle warming throughput: ~0 → 116 previews in 30s

Note: loopback measurements cannot include network latency — on real drives the roundtrip elimination matters more than these numbers suggest.

## [1.4.1] - 2026-12-23

### Added
- Zooming into detail no longer blanks the viewer: the original preloads in the background and hot-swaps in over the preview when ready
- Preview cache disk usage is now capped (4GB) with LRU eviction — previously unbounded, potentially tens of gigabytes on large libraries
- Continuous integration: typecheck, lint, and tests run on every push

### Changed
- Warming requests for undecodable images no longer stream megabytes of original bytes pointlessly

## [1.4.0] - 2026-12-23

### Added
- Screen-size preview cache: 2560px JPEG renditions, disk-cached per file content, used for fit-mode browsing — measured ~6x cheaper decode than full originals. Originals are still used automatically for animated images, SVG, actual-size view, deep zoom, extreme-aspect images, and images small enough not to need a preview
- Neighbor prefetching (±2 images) through the preview cache, so navigating onto a prefetched image is typically instant
- Idle-time background preview warming, ordered by distance from the current position — albums quietly become fast while you browse
- Priority-aware decode scheduler in the main process: the image being viewed always preempts thumbnail and warming work
- Persistent metadata cache: image dimensions survive restarts, so resolution sorting is correct within milliseconds of opening a repeat-visited folder
- Benchmark harnesses (`scripts/bench/`) with a synthetic 1000-image 24MP dataset for repeatable performance measurement

### Changed
- Directory loading is now streaming: the file list appears immediately after readdir while stats and dimensions fill in progressively
- Scan stats are gathered at high concurrency instead of serialized batches of 20 — large difference on network shares
- Thumbnails are generated at one canonical size regardless of the UI size selection — changing thumbnail size no longer regenerates the cache
- Name sorting reuses a single collator — measured 21x faster per comparison pass

### Performance
Measured on a 1000-image album of 24MP JPEGs (end-to-end, real application):
- Next-photo navigation: 188ms → 10ms mean (225ms → 9ms p50)
- Resolution sort correct after opening a folder: 508ms → 10.4ms
- 1000-item name sort: 4.3ms → 0.2ms

## [1.3.0] - 2026-12-23

### Added
- Skeleton loading placeholder in the main viewer while images load
- On-disk thumbnail cache integrated into thumbnail generation for much faster repeat browsing
- Comprehensive vitest + Testing Library suite (167 tests) covering hooks, utilities, Electron scanning, and thumbnail caching
- eslint flat config with `lint` and `typecheck` npm scripts

### Fixed
- Resolution information now populates progressively in background batches, fixing the missing resolution data without the directory-scan performance regression on image-heavy albums
- Reduced unnecessary re-renders via memoized thumbnail items and computed viewer styles

### Changed
- Major internal refactor: renderer logic extracted from the monolithic `App.tsx` into focused hooks (`useDirectory`, `useImageLoader`, `useImageNavigation`, `useViewerTransform`)
- Electron main process split into `scan`, `thumbnail-cache`, and `file-types` modules; preload consolidated into a single `preload.cts`
- Toolbar controls grouped with visual separators

## [1.2.1] - 2026-07-23

### Fixed
- Keyboard shortcuts going stale after tag filtering
- Slideshow `stopAtEnd` behavior

### Changed
- Deduplicated shared utilities (format, zoom, image, mime) across main and renderer processes
- Extracted `useFocusTrap` hook and applied it to dialogs
- Removed dead code and unused IPC APIs (`toDataUrl`, `loadDimensions`)
- Thumbnail disk cache now cleans up entries older than 30 days

## [1.2.0] - 2026-06-19

### Fixed
- Tag filter navigation now uses the filtered image list instead of the full album
- Tag filter performance by preloading thumbnails of filtered-list neighbors
- Help dialog now correctly shows Space as the slideshow toggle key
- Slideshow transitions: image distortion during transitions, animation jumping, crossfade black flicker, and zoom sizing now use actual viewer dimensions
- Directory now reloads when the sort field or direction changes

## [1.1.0] - 2026-06-19

### Added
- Slideshow mode with configurable interval, play order (forward/reverse/shuffle), transitions (none/crossfade/slide), loop, and stop-at-end options
- Tag filtering with AND/OR matching, backed by a per-folder tag index
- Design tokens and refreshed CSS

### Fixed
- Stale image dimensions when switching between images
- Thumbnail sidebar scrollbar accuracy

### Changed
- Refactored monolithic `App.tsx` into extracted components and custom hooks, with accessibility improvements
- Performance: batch directory scanning to avoid I/O overwhelm
- Performance: `file://` URLs instead of base64 for WebP images
- Performance: image URL caching

## [1.0.2] - 2026-05-21

### Fixed
- Fit screen mode now scales up small images to fill the viewport (previously only shrank large images)
- Thumbnail sidebar scrollbar now accurately reflects file list position

### Changed
- Removed `content-visibility: auto` from thumbnail cards for accurate scroll calculations

## [1.0.1] - 2026-05-21

### Fixed
- Application no longer crashes on startup when opened via file association on Windows
- File association support for Windows, macOS, and Linux
- Single instance lock to prevent multiple app windows
- Fixed temporal dead zone error causing "Cannot access 'We' before initialization" error
- Fixed toolbar layout squashing at small window sizes
- Added responsive CSS for better mobile/small screen support
- Added macOS `open-file` event handling for file associations

### Added
- Unit tests for file association handling
- `getInitialFilePath()` and `onFileOpenedFromAssociation()` IPC methods
- Cross-platform file association support (Windows, macOS, Linux)

### Changed
- Improved toolbar responsiveness with flexbox wrapping
- Reduced default element sizes for better small-screen experience
- Added media queries for 1100px, 800px, and 600px breakpoints

## [1.0.0] - 2026-05-20

### Added
- Initial release
- Browse local image folders and Windows network share paths
- Open a single picture and automatically browse the rest of its folder
- Thumbnail sidebar with selected-picture auto-centering
- Sort by name, file size, resolution, or modified date
- Fullscreen mode
- Picture mode for distraction-free viewing
- Fit modes: actual size, fit width, fit height, fit screen, and custom zoom
- Ctrl + mouse wheel zoom
- Mouse drag panning for oversized images
- Keyboard navigation
- Dark UI optimized for image viewing
- Windows x64 installer build support
- Vitest unit test suite
