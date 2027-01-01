# Darkframe

![Version](https://img.shields.io/badge/version-3.2.0-blue)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Darkframe is a fast desktop image viewer built with Electron, React, TypeScript, and Vite. It is designed for quick browsing of large local folders and Windows network shares, with disk-cached previews, background warming, thumbnail navigation, fullscreen viewing, and precise zoom/pan control.

![Darkframe — Obsidian theme](docs/screenshots/obsidian.png)

## Screenshots

| Darkroom theme (warm amber on neutral carbon) | Mid-Gray theme & Controls overlay |
| --- | --- |
| ![Darkframe — Darkroom theme](docs/screenshots/darkroom.png) | ![Darkframe — Controls overlay](docs/screenshots/controls-midgray.png) |

### Tagging & sharpening

| Quick Tag Editor (`T`) with autocomplete | Multi-selection: solid + partial `k/N` chips |
| --- | --- |
| ![Darkframe — Quick Tag Editor](docs/screenshots/tag-editor.png) | ![Darkframe — multi-select tag chips](docs/screenshots/tag-editor-multi.png) |

| Tag filter with live counts and Untagged mode | Sharpen strength popover |
| --- | --- |
| ![Darkframe — tag filter](docs/screenshots/tag-filter.png) | ![Darkframe — sharpen popover](docs/screenshots/sharpen-popover.png) |

### Contact sheet

![Darkframe — contact sheet grid view](docs/screenshots/grid-view.png)

### Favorites

![Darkframe — favorites filter with star badges](docs/screenshots/favorites.png)

### Mobile

![Darkframe — mobile-sized contact sheet at phone width](docs/screenshots/mobile-grid.png)

Captured against the installed binary with `node scripts/screenshots.cjs`.

## Download

Grab the latest installer from [GitHub Releases](https://github.com/emiltsoi/Darkframe/releases):

- **Windows**: `Darkframe-Setup-{version}.exe` — NSIS installer for Windows x64. Registers image file associations so Darkframe appears in the "Open with" menu (it does not hijack your existing defaults).
- **macOS / Linux**: buildable from source (see below); no prebuilt artifacts currently.

## Headless server & web mode

Darkframe also runs as a zero-Electron HTTP server so the same React UI works in
any desktop browser over Tailscale or the LAN:

```sh
npm run serve -- --root /path/to/photos          # http://localhost:4173
```

or with Docker on a Synology (see `docker-compose.yml`): the image serves a single
photo root as virtual `/`, caches thumbnails/previews/metadata under `--cache-dir`,
and hibernates its directory watchers when no browser tab is connected. Private
networks are allowed by default (loopback, RFC1918, Tailscale); `--token` adds an
optional passphrase gate, and `--read-only` makes tags and favorites read-only.
Web mode is curate-only: browse, zoom, sharpen, rotate, EXIF + histogram, tags,
favorites, search, slideshow, and download — no remote delete or rename.

## Features

**Performance**

- Screen-size preview cache powered by `sharp` (libvips): 2560px renditions with EXIF auto-rotation, preserved ICC color profiles (Display P3 / Adobe RGB), and no upscaling of small images; originals are used automatically for animated images, SVG, actual-size view, and deep zoom
- Neighbor prefetching (bounded LRU with automatic slot resumption) plus bounded-horizon background warming (skipping small `<= 2560px` originals) — albums become fast while you browse without stalling on huge folders
- Zero-roundtrip, zero-copy cache serving: disk-cached images serve straight from local disk without waiting behind CPU decode lanes or touching the source filesystem
- On-disk thumbnail, preview, and LRU metadata caches with deferred startup cleanup and parallel eviction
- Priority-aware O(1) decode scheduling: the image you're looking at preempts background work
- Range-gated virtualized filmstrip scrolling and `requestAnimationFrame`-driven picture-mode panning

**Browsing**

- Browse local folders and Windows network share paths (`\\server\share\photos`) with live folder watching
- Drag and drop a folder or image anywhere to open it, with a live full-window drop overlay
- Open a single picture and automatically browse the rest of its folder
- Resizable, collapsible thumbnail sidebar with virtualization, quick filename filtering (`/`), sidebar-focused typeahead, arrow-key list navigation, auto-scroll to selection, and live metadata streaming
- Multi-select in the filmstrip (Ctrl/Cmd-click toggles, Shift-click ranges) with a batch bar: copy, add tags to the folder's `_tags.json`, rename as a sequence (`name (1..N).ext`), and batch Move to Trash with confirmation
- Breadcrumb navigation in the path bar: up-one-level button and clickable folder segments
- Inline subfolder navigation in Grid View: a scrollable subfolder strip above the contact sheet, tappable folder cards on photo-less folders, and touch single-tap drill-in in the folder browser
- Path bar suggestions filter recent folders while you type, with arrow-key selection
- Cancel in-flight folder loads from the sidebar header; the session on screen is never destroyed by a failed or cancelled load
- Recent folders in the File menu, path bar history popover, and empty state
- Right-click context menu & daily file actions: copy image (`Ctrl+C`, EXIF-rotated), copy file path, reveal in Explorer, validated rename (`F2`), recoverable Move to Trash (`Del`), and native drag-out to other apps
- Sort by name, file size, resolution, or modified date, ascending/descending
- Tag filtering with AND/OR/Untagged matching, live per-tag counts, and clickable tag chips in the viewer status bar
- Keyboard-first tagging: `T` opens the Quick Tag Editor for the active photo or the whole multi-selection (solid + partial `k/N` chips, usage-sorted autocomplete, comma/Tab/Enter commits), `Shift+T` opens the tag filter, and every add/remove writes `_tags.json` atomically and updates in memory — no rescan; renaming a file migrates its tags automatically
- Session persistence: window position, theme, sidebar width/collapse state, last folder, sort order, thumbnail size, and fit mode all survive restarts

**Viewing**

- Fullscreen and distraction-free picture mode with an exit pill that fades in on pointer movement
- Three built-in dark themes (**Obsidian**, **Darkroom**, and **Mid-Gray**) with an integrated dark Windows title bar (caption-button space reserved only on Windows) and custom thin dark scrollbars; the theme picker is a swatch popover
- Fit modes: actual size, fit width, fit height, fit screen, and custom zoom with a floating frosted-glass Zoom HUD and transparency checkerboard toggle for PNG/WebP/SVG
- Ctrl+wheel zoom anchored to the cursor, true double-click zoom-at-cursor, pinch zoom (coalesced to one commit per frame), hover-revealed prev/next edge chevrons (always visible on touch), horizontal swipe navigation when the image fits, wheel/Shift+wheel panning while zoomed, unified mouse and touch drag panning with edge clamping
- Zooming into detail hot-swaps the preview for the full original without blanking the viewer
- Sharpen toggle (`S`) and a strength slider (toolbar popover, `0–200%`) sharpen the main canvas with a GPU convolution filter — no re-encode, strength persisted across restarts
- Side-by-side compare mode (`C`): two photos from the folder in a 50/50 split with synchronized zoom/pan, a toggleable Sync Lock, preview→original hot-swap per pane, and a keyboard culling loop (`←`/`→`, `Tab`, `X`, `Del`, `F2`)
- Slideshow with configurable interval, order (forward/reverse/shuffle), direction-aware transitions (crossfade/slide), an on-screen state indicator, and cursor auto-hide
- On-demand **Photo Info (`I`)** drawer displaying EXIF camera, lens, focal length, aperture, shutter speed, ISO, exposure bias, date taken, color profile, and file details
- Viewer status bar with persistent position counter (`1 / N`) even when the sidebar is collapsed
- Actionable empty state and inline load error feedback

**Integration**

- Integrated dark Windows title bar with compact single-row icon toolbar (`lucide-react`); below 1100px the action group collapses into a More menu
- Error banners, toasts, and the slideshow indicator share one stacking notification column instead of overlapping
- Native menu bar (File / Edit / View / Help) with About dialog
- Window title shows the current file or folder
- Keyboard-first navigation with a modernized `<kbd>` keycap help overlay (F1 or ?)

## Supported formats

- JPG / JPEG
- PNG
- GIF
- WebP
- BMP
- SVG
- TIFF / TIF

Animated GIF and animated WebP files are displayed through Chromium's native image rendering.

## Usage

- Type or paste a folder path and press Enter — local (`C:\Pictures`) or network (`\\server\share\photos`)
- Drag and drop a folder or image anywhere into the window
- Use File → Open Folder / Open Image, or the toolbar buttons
- Right-click an image in Explorer → Open with → Darkframe (after installing)
- Click thumbnails to switch images; the filmstrip follows your position
- Ctrl/Cmd-click or Shift-click thumbnails to build a selection; the batch bar appears for copy, tagging, renaming, and trashing
- Click a breadcrumb segment or the up button to move between folders without retyping paths

## Keyboard and mouse controls

| Control | Action |
| --- | --- |
| Left / Right Arrow or PageUp / PageDown | Previous / next image |
| Home / End | First / last image |
| F | Toggle fullscreen |
| P | Toggle picture mode |
| Space | Start / pause slideshow |
| Esc | Collapse multi-selection; then stop slideshow, exit fullscreen, or exit picture mode |
| Up / Down (filmstrip focused) | Move within the thumbnail list |
| Ctrl / Cmd + click thumbnail | Add or remove from selection |
| Shift + click thumbnail | Select the range from the anchor |
| 1 / 2 / 3 / 4 | Actual size / fit width / fit height / fit screen |
| I | Toggle Photo Info (EXIF metadata) drawer |
| S | Toggle sharpen (main canvas image) |
| T | Quick Tag Editor for the active photo or selection |
| Shift + T | Open the tag filter |
| Ctrl + A | Select all filtered images |
| / | Expand sidebar and focus filename filter |
| Ctrl + C | Copy image to clipboard (EXIF-rotated) |
| F2 | Rename current image |
| Del | Move current image to Trash / Recycle Bin |
| Right-click | Open image actions context menu |
| F1 or ? | Help overlay |
| Mouse wheel | Previous / next image (pans when zoomed in) |
| Horizontal swipe | Previous / next image when the image fits |
| Ctrl + mouse wheel | Zoom in / out anchored at the cursor |
| Shift + mouse wheel | Pan horizontally when zoomed in |
| Double-click | Toggle zoom at cursor |
| Left click + drag or one-finger drag | Pan oversized image |
| Pinch | Zoom |

## Development

### Requirements

- Node.js 20 or newer recommended
- npm

### Setup

```bash
npm install
npm run dev
```

This starts the Vite renderer dev server and launches Electron against it.

### Build and test

```bash
npm run build      # typecheck + renderer + main-process compile
npm run test:run   # vitest suite (500+ tests)
npm run lint       # eslint
```

CI runs typecheck, lint, and the test suite on every push.

### Package

```bash
npm run dist:win     # Windows x64 NSIS installer -> release/
npm run dist:mac     # macOS dmg (requires macOS)
npm run dist:linux   # Linux AppImage/deb (requires Linux)
```

The installer is unsigned unless a signing certificate is configured for electron-builder.

## Project structure

```text
electron/              Electron main process: scan, caches, protocols, warming, watcher, menu
src/                   React renderer source
tests/                 Vitest unit and component tests
scripts/               Benchmark harnesses and asset generators
dist/                  Generated renderer build output
dist-electron/         Generated Electron build output
release/               Generated installer/package output
```

Generated folders such as `node_modules`, `dist`, `dist-electron`, and `release` should not be committed.

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start Electron in development mode |
| `npm run build` | Build renderer and Electron main process |
| `npm run build:renderer` | Build the Vite renderer |
| `npm run build:electron` | Compile Electron TypeScript |
| `npm run typecheck` | Type-check renderer and Electron TypeScript |
| `npm run lint` | Run eslint |
| `npm run test` | Run the vitest suite in watch mode |
| `npm run test:run` | Run the vitest suite once |
| `npm run test:coverage` | Run the suite with v8 coverage (report in `coverage/`) |
| `npm run bench:dataset` | Generate the synthetic benchmark album into `bench-data/` |
| `npm run bench:scan` | Phased directory-load pipeline, cold (child process) vs warm |
| `npm run bench:thumbs` | Thumbnail generation latency and throughput |
| `npm run bench:decode` | Full-original decode latency over the pbimg protocol |
| `npm run bench:e2e` | End-to-end navigation latency over CDP against the built app |
| `npm run bench:startup` | Startup phases (spawn → ready-to-show → first image), N runs, median/p95 |
| `npm run preview` | Preview the Vite renderer build |
| `npm run dist:win` | Build the Windows x64 installer |
| `npm run dist:mac` | Build the macOS dmg (requires macOS) |
| `npm run dist:linux` | Build the Linux AppImage/deb (requires Linux) |

## Release workflow

1. Update version in `package.json` and `package-lock.json`
2. Update `CHANGELOG.md` with changes since the last release
3. Commit: `git add -A && git commit -m "Release v{version}"`
4. Tag and push: `git tag -a v{version} -m "v{version}" && git push && git push origin v{version}`
5. Build the installer, **install it, and smoke-test the installed binary** (`node scripts/shipcheck.cjs` — first image must render and navigation must be in the single-digit ms range), then create a GitHub Release for the tag and attach the installer. GitHub Releases now carry all three build artifacts — `Darkframe-Setup-{version}.exe`, its `.blockmap` (the delta feed `electron-updater` downloads), and `latest.yml` (the version manifest) — so the in-app updater can resolve both the manifest and the delta without a `GH_TOKEN` at build time. The probe lives in `scripts/` (not the gitignored `bench-data/`); machine-specific paths are env-var driven: `PB_SHIPCHECK_EXE` (installed binary), `PB_SHIPCHECK_USERDATA`, `PB_SHIPCHECK_FIXTURE_DIR`, `PB_SHIPCHECK_ALBUM`, `PB_SHIPCHECK_ALBUM_FILE` — defaults suit the standard per-user Windows install, so on a fresh clone point `PB_SHIPCHECK_EXE` at the installed exe.

The smoke test in step 5 is not optional, and it must run against the *newly installed* binary — the probe launches whatever is installed, so running it before the install silently validates the *previous* release. v1.4.5 shipped completely unable to load a folder because the IPC contract across the untyped preload boundary drifted in ways unit tests cannot see; the installed-binary smoke test is the only gate that covers that class.

## Notes

- Vite is configured with `base: './'` so packaged Electron builds can load renderer assets correctly from `file://`.
- The preload bridge exposes filesystem and window operations through `window.pictureBrowserAPI`.
- Source images are never modified by the app.
