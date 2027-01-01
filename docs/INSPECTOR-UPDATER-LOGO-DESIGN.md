# Design Doc: Concept C Logo, Darkroom Inspector (Histogram + 90° Rotate) & Multi-Platform Silent Auto-Update (`v2.2.0`)

**Target:** Feature release `v2.2.0` (**do not bump version, tag, or release until reviewed**)  
**Recommended commit split:** Three clean commits (or one cohesive wave if preferred):
1. **Logo polish**: commit the already-generated Concept C `build/icon.png` + multi-res `build/icon.ico`, replace `TitleBar.tsx`'s generic mountain icon with a matching SVG mark, and replace the legacy blue-mountains `scripts/generate-icon.cjs` with an ICO packer (`build/icon.png` → `build/icon.ico`).
2. **Darkroom Inspector**: Live RGB/Luminance Histogram inside `ExifPanel.tsx` + Non-Destructive Quick 90° View Rotation (`R` / `Shift+R`).
3. **Multi-Platform Silent Auto-Update**: `electron-updater` (Windows NSIS + Linux AppImage) + graceful GitHub Releases notify-only fallback (unsigned macOS + Linux `.deb`).

---

## Part 1: Concept C Logo (Darkroom Slide Frame)

### 1.1 Already Generated Assets
`build/icon.png` (`512×512` transparent-corner RGBA PNG) and `build/icon.ico` (multi-resolution PNG-in-ICO with `16, 24, 32, 48, 64, 128, 256px` frames) are already built and in place in `build/`. **Do not run the old `scripts/generate-icon.cjs`** — it would overwrite them with the old blue-mountains placeholder!

### 1.2 Tasks
1. **Update `scripts/generate-icon.cjs`**: Replace the blue-mountains pixel generator with a `sharp`-based packer that reads `build/icon.png` as the master asset and regenerates multi-resolution `build/icon.ico` (`16, 24, 32, 48, 64, 128, 256px`, applying mild `.sharpen({ sigma: 0.6 })` on sizes `<= 48px`) so the script stays useful and never destroys the artwork.
2. **Title Bar Brand Mark (`src/components/TitleBar.tsx`)**:
   - Replace `<Image size={14} ... />` from `lucide-react` with a crisp `14×14` custom inline `<svg>` echoing Concept C (rounded darkroom slide frame outer border + recessed dark inner aperture with a subtle warm accent/stroke via `currentColor` + `var(--color-accent)` inner highlight). Keep `aria-hidden="true"`.

---

## Part 2: Darkroom Inspector — Live Histogram & Quick 90° View Rotation

### 2.1 Live RGB / Luminance Histogram (inside `ExifPanel.tsx`)

#### Protocol & CSP Prerequisite (Critical!)
To compute the histogram client-side from the already-cached `320×240` EXIF-rotated, ICC-preserved thumbnail (`pbthumb://`) with **zero extra IPC channels** and **zero canvas tainting**:
1. **`electron/protocols.ts`**: Add `'access-control-allow-origin': '*'` to the headers returned by `jpegResponse()` so `fetch('pbthumb://...')` succeeds from both `http://127.0.0.1:5173` (dev) and `file://` (prod).
2. **`index.html`**: Add `pbthumb:` to `connect-src` in the Content-Security-Policy meta tag (`connect-src 'self' pbthumb: http://127.0.0.1:5173 ws://127.0.0.1:5173;`) — without this, Chromium's CSP blocks `fetch('pbthumb://...')`.

#### Pure Computation (`src/utils/histogram.ts`)
```ts
export interface HistogramData {
  r: Uint32Array       // length 256
  g: Uint32Array       // length 256
  b: Uint32Array       // length 256
  luma: Uint32Array    // length 256, Rec.709: Math.round(0.2126*r + 0.7152*g + 0.0722*b)
  maxChannel: number   // max bin height across r/g/b (excluding extreme 0/255 spike or clamped cleanly)
  maxLuma: number      // max bin height across luma
  totalPixels: number
  shadowsClipped: boolean    // true when > 1% of pixels have luma === 0
  highlightsClipped: boolean // true when > 1% of pixels have luma === 255
}

export function computeHistogramFromRgba(rgba: Uint8ClampedArray): HistogramData
export function buildHistogramPath(bins: Uint32Array, maxVal: number, width: number, height: number): string
```
- **Peak scaling**: Use the 99th-percentile or interior max (`bins[1..254]`, falling back to `bins[0..255]` if an image is pure black/white) so a solid black border or blown-out white background doesn't crush the entire midtone curve down to 2 pixels tall! Clamp each plotted bin to `height`.
- **Client-side loader (`src/hooks/useHistogram.ts` or helper inside `ExifPanel`)**:
  - Runs **only when `isOpen && image`** (zero work while Photo Info is closed!).
  - Keeps a 64-entry LRU `Map<string, HistogramData | null>` keyed on `${image.path}|${image.modifiedTime}|${image.size}`.
  - Fetches `getThumbnailUrl(image)` with an `AbortController` (cancelled cleanly on rapid arrow navigation!), decodes via `createImageBitmap(blob)`, draws onto a reusable offscreen `<canvas>` (capped at `256×256`), reads `getImageData`, and runs `computeHistogramFromRgba` (~1.5 ms).
  - Gracefully returns `null` in environments without `createImageBitmap` / 2D canvas (e.g. happy-dom unit tests), where `ExifPanel` simply omits the histogram section or renders supplied `histogram` prop for testing.

#### Minimal Darkroom Chart UI (`src/components/Histogram.tsx` inside `ExifPanel.tsx`)
- Sits cleanly at the top of `.exif-panel-body` (above the Exposure pills), inside a `~256 × 84px` inset dark well (`.histogram-card`, `--color-bg-inset`, `1px` `--color-border-subtle` border).
- Renders an SVG (`viewBox="0 0 256 80"`, `preserveAspectRatio="none"`):
  - Subtle vertical quarter-stop guide lines at `x = 64, 128, 192`.
  - In **`rgb` mode (default)**: translucent R (`rgba(239, 68, 68, 0.42)`), G (`rgba(34, 197, 94, 0.42)`), B (`rgba(59, 130, 246, 0.45)`) filled area paths (`mix-blend-mode: screen`) + crisp light luminance hairline (`rgba(240, 244, 248, 0.75)`).
  - In **`luma` mode**: clean neutral translucent luminance fill + bright top stroke.
  - Clicking the chart toggles `rgb` ↔ `luma` (with a tiny corner label `RGB` / `Luma` and `aria-label="Toggle histogram mode"`).
  - Tiny subtle clipping indicator dots at the top-left (`shadowsClipped`) and top-right (`highlightsClipped`) corners with explanatory `title` tooltips (`Shadow clipping (>1% pure black)` / `Highlight clipping (>1% pure white)`).
- Works automatically in both Loupe Mode and Compare Mode (since `ExifPanel` already tracks the active pane!).

---

### 2.2 Non-Destructive Quick 90° View Rotation (`R` / `Shift+R`)

Darkframe is a **viewer, not an editor**: rotation is strictly a non-destructive session view transform — original files on disk are never modified.

#### Pure Helper (`src/utils/rotation.ts`)
```ts
export type RotationDegrees = 0 | 90 | 180 | 270

export function rotateClockwise(deg: RotationDegrees): RotationDegrees
export function rotateCounterClockwise(deg: RotationDegrees): RotationDegrees
export function getEffectiveDimensions(
  size: { width: number; height: number },
  rotation: RotationDegrees,
): { width: number; height: number }
// Swaps width & height when rotation === 90 || rotation === 270.
```

#### State & Shortcuts (`src/App.tsx`, `src/components/HelpDialog.tsx`)
- Session-only state in `App.tsx`: `rotations: Map<string, RotationDegrees>` (default empty; `rotation = selectedImage ? (rotations.get(selectedImage.path) ?? 0) : 0`). Rotating back to `0` deletes the map entry.
- **Shortcuts (in Loupe View, when `!anyModalOpen`)**:
  - **`R`** (unshifted): rotate current image 90° CW.
  - **`Shift+R`**: rotate current image 90° CCW.
  - In Fullscreen or Picture Mode, show a brief toast (`Rotated 90°` / `Rotated 180°` / `Rotated 270°` / `Rotation reset`).
- **Minimal UI entry points**:
  - Quiet `RotateCw` icon button in `.viewer-info-bar` (next to the `Tag` and `Info` buttons; active accent highlight + tooltip `Rotate 90° (R)` or `Rotated 90° — click to rotate (R)` when `rotation !== 0`).
  - Context Menu items in `App.tsx` (in Loupe View): `Rotate 90° CW` (`R`, `RotateCw` icon) and `Rotate 90° CCW` (`Shift+R`, `RotateCcw` icon).
  - `HelpDialog.tsx`: `R` → `Rotate 90° clockwise`, `Shift + R` → `Rotate 90° counter-clockwise`.

#### Critical Geometry & Transform Invariants (`src/components/Viewer.tsx`, `src/hooks/useViewerTransform.ts`)
1. **Effective natural dimensions**: Pass `rotation` into `useViewerTransform` and `Viewer`. Compute `effectiveNaturalSize = getEffectiveDimensions(naturalImageSize, rotation)` for `getRenderedImageSize`, `getDisplayZoomPercent`, `getClampedPicturePan`, and `fit-screen` scaling so a rotated landscape photo fills the vertical viewport properly instead of overflowing or shrinking.
2. **Normal-mode & Picture-mode layout when `rotation !== 0`**:
   - When `rotation === 0`: keep the exact existing CSS layout (zero overhead, zero visual change).
   - When `rotation !== 0`:
     - Compute the unrotated `<img>` pixel box `(imgW, imgH)` so that after `rotate(${rotation}deg)` its visual bounding box matches the desired `renderedSize` (in `fit-screen`: `scale = Math.min(stageW / effW, stageH / effH)`, `imgW = natW * scale`, `imgH = natH * scale`; in `actual`: `imgW = natW`, `imgH = natH`; in `custom`: `imgW = natW * zoom/100`, `imgH = natH * zoom/100`; in `fit-width`: `scale = stageW / effW`; in `fit-height`: `scale = stageH / effH`).
     - In non-Picture Mode, size `.viewer-canvas` to the **rotated** visual dimensions (`visualW`, `visualH`) with `display: flex; align-items: center; justify-content: center; overflow: visible` so scrollbars (when zoomed) and `.viewer-canvas:has(.viewer-image)::before` drop-shadow match the **rotated** visual rectangle cleanly!
3. **Imperative pan transform preservation**:
   - In `useViewerTransform.ts`, every direct `img.style.transform = ...` write (drag rAF and wheel-pan rAF) MUST read `rotationRef.current` and format:
     ```ts
     const rot = rotationRef.current
     img.style.transform = rot
       ? `translate(${pan.x}px, ${pan.y}px) rotate(${rot}deg)`
       : `translate(${pan.x}px, ${pan.y}px)`
     ```
     so dragging or wheel-panning a rotated image never snaps its rotation back to `0°`.

---

## Part 3: Multi-Platform In-App Silent Auto-Update

### 3.1 Platform Capability Matrix (`electron/updater.ts`)
`electron-updater` does **not** work identically on every OS/packaging format (for example, `Squirrel.Mac` strictly requires Apple Developer ID code signing, and Linux `.deb` packages are managed by `apt`/`dpkg`). Handle all platforms cleanly via an explicit capability check:

| Environment | Capability | Behavior |
| --- | --- | --- |
| `!app.isPackaged` (dev / Vitest) | `'unsupported'` | Startup check is a complete no-op; manual `Help → Check for Updates…` reports `'Updates are only checked in installed builds'`. |
| Windows (`win32` NSIS) or Linux AppImage (`linux` with `process.env.APPIMAGE`) | `'auto'` | Full `electron-updater` flow: 8s deferred startup check, silent `.blockmap` delta download (`autoDownload = true`), `autoInstallOnAppQuit = true`, dismissible `Restart to update` pill calling `quitAndInstall(true, true)`. |
| macOS (unsigned `.dmg`/`.app`) or Linux non-AppImage (`.deb` / unpacked) | `'notify-only'` | Lightweight `fetch` to `https://api.github.com/repos/emiltsoi/Darkframe/releases/latest` comparing semver against `app.getVersion()`. Never invokes `Squirrel.Mac` or attempts in-place root writes. Shows a quiet dismissible pill `Darkframe vX.Y.Z available · [Download] · [×]` that opens the release URL in the browser via `shell.openExternal`. |

### 3.2 Pure Semver & Dependency-Injected Updater (`electron/updater.ts`)
Extract pure helpers and inject dependencies so the entire updater state machine is unit-testable without real network or `electron-updater` calls:

```ts
export type UpdateCapability = 'auto' | 'notify-only' | 'unsupported'

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking'; manual: boolean }
  | { state: 'available'; version: string; releaseUrl?: string; mode: 'auto' | 'notify-only' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'up-to-date'; manual: boolean }
  | { state: 'error'; message: string; manual: boolean }

export function compareSemver(a: string, b: string): number
// Parses "v2.2.0" / "2.2.0" -> returns >0 if a > b, <0 if a < b, 0 if equal. Ignores prerelease tags unless exact.

export function getUpdateCapability(env: {
  isPackaged: boolean
  platform: NodeJS.Platform
  envVars: NodeJS.ProcessEnv
}): UpdateCapability
```

**Runtime contract:**
- **Lazy import `electron-updater`**: Only dynamically `import('electron-updater')` inside `'auto'` mode (never at module top level!) so startup latency (`bench:startup`) and non-auto platforms pay zero import cost!
- **Deferred startup check**: Schedule once via `setTimeout(..., 8000)` (with `.unref()`) after `ready-to-show`, gated on `autoCheckEnabled` (default `true`).
- **Silent background error handling**: When `manual === false`, log network/offline/rate-limit errors via `console.warn` and emit `{ state: 'idle' }` (or `{ state: 'error', manual: false }` ignored by renderer UI) — never interrupt photo browsing with an error toast or native dialog!
- **Manual check**: Always reports status back to the renderer (`checking` → `up-to-date` / `available` / `downloading` → `downloaded` / `error`).

### 3.3 Packaging & Build Config (`package.json`)
1. Add `"electron-updater": "^6.3.9"` (or latest v6) to `dependencies`.
2. Add `build.publish` pointing to the renamed repo:
   ```json
   "publish": [
     {
       "provider": "github",
       "owner": "emiltsoi",
       "repo": "Darkframe"
     }
   ]
   ```
3. Update `scripts.dist:win` to `"npm run build && electron-builder --win nsis --x64 --publish never"` so local installer builds generate `Darkframe-Setup-{version}.exe`, `Darkframe-Setup-{version}.exe.blockmap`, and `latest.yml` without requiring `GH_TOKEN`.
4. Note in `README.md` Release Workflow that GitHub Releases now attach all three files (`Darkframe-Setup-{version}.exe`, `.blockmap`, `latest.yml`).

### 3.4 Menu, IPC & Minimal Renderer UI
- **`electron/menu.ts`**:
  - Under `Help`, above `About Darkframe`:
    - `Check for Updates…` (triggers manual update check in main process)
    - `Automatically Check for Updates` (`type: 'checkbox'`, `checked: autoCheckUpdates`, forwards toggle to renderer/updater)
    - separator
- **`electron/preload.cts` & `src/vite-env.d.ts`** (all optional on `window.pictureBrowserAPI` so existing test mocks stay green!):
  - `checkForUpdates?: () => Promise<void>`
  - `installUpdateNow?: () => Promise<void>`
  - `openExternalUrl?: (url: string) => Promise<boolean>` (validates `https://github.com/emiltsoi/Darkframe/` prefix before calling `shell.openExternal` — never open arbitrary URLs!)
  - `setAutoCheckUpdates?: (enabled: boolean) => Promise<void>`
  - `onUpdateStatus?: (cb: (status: UpdateStatus) => void) => () => void`
- **Renderer UI (`src/App.tsx`, `src/styles.css`)**:
  - Persist `autoCheckUpdates` via `usePersistedState<boolean>('pictureBrowser.autoCheckUpdates', true)` and sync to main process on mount/change (`api?.setAutoCheckUpdates?.(autoCheckUpdates)`).
  - **Quiet Update Pill (`.update-pill` inside `.notification-stack`)**:
    - Shown ONLY when `status.state === 'downloaded'` (`auto` mode) OR `status.state === 'available' && status.mode === 'notify-only'`, and not dismissed for that version:
      - `downloaded`: `Darkframe v{version} ready` · `[Restart]` button (`api.installUpdateNow()`) · `[×]` dismiss (still installs silently on app quit!).
      - `notify-only available`: `Darkframe v{version} available` · `[Download]` button (`api.openExternalUrl(releaseUrl)`) · `[×]` dismiss.
  - **Manual check toasts**:
    - `checking` (manual): `Checking for updates…`
    - `up-to-date` (manual): `Darkframe is up to date`
    - `downloading` (manual): `Downloading Darkframe v{version}…` (shown once when download starts, not spammed per percent)
    - `error` (manual): `Update check failed: {message}` (or `'Updates are only checked in installed builds'` in dev)

---

## Part 4: Acceptance Criteria & Test Plan

1. **Logo & TitleBar**:
   - `build/icon.png` (`512×512`) and multi-resolution `build/icon.ico` present; `scripts/generate-icon.cjs` packs from `build/icon.png` cleanly.
   - `TitleBar.tsx` renders the custom Darkframe slide-frame SVG mark (`aria-hidden="true"`).
2. **Protocol & CSP (`tests/unit/protocols.test.ts`)**:
   - `pbthumb://` and `pbprev://` JPEG responses include `access-control-allow-origin: *`.
   - `index.html` CSP `connect-src` includes `pbthumb:`.
3. **Histogram tests (`tests/unit/histogram.test.ts`, `tests/components/ExifPanel.test.tsx`)**:
   - `computeHistogramFromRgba` accurately bins pure red/green/blue/black/white pixels, computes Rec.709 luma, detects `shadowsClipped` and `highlightsClipped` above 1% threshold, and scales cleanly even with large pure-black/white borders.
   - `ExifPanel` renders the histogram chart when data is present, toggles `RGB` ↔ `Luma` on click, and shows clip indicators when clipped.
4. **Rotation tests (`tests/unit/rotation.test.ts`, `tests/components/ViewerTransform.test.tsx`, `tests/components/App.test.tsx`)**:
   - `rotateClockwise`, `rotateCounterClockwise`, `getEffectiveDimensions` cover all 4 angles (`0, 90, 180, 270`).
   - `R` / `Shift+R` rotate the viewed image in Loupe View, remember per-path rotation across navigation within the session, show active state on the info-bar button, and preserve `rotate(${deg}deg)` during Picture Mode drag / wheel-pan rAF writes.
5. **Updater tests (`tests/unit/updater.test.ts`, `tests/components/App.test.tsx`)**:
   - `compareSemver` handles `v` prefix, multi-digit minor/patch (`2.10.0 > 2.2.0`), equal, and malformed versions.
   - `getUpdateCapability` maps `dev` → `'unsupported'`, `win32` packaged → `'auto'`, `linux` with `APPIMAGE` → `'auto'`, `linux` without `APPIMAGE` → `'notify-only'`, `darwin` → `'notify-only'`.
   - `createAppUpdater` (with mocked `autoUpdater` & `fetch`):
     - Defers startup check and respects `autoCheckEnabled = false`.
     - Emits `downloaded` in `'auto'` mode and calls `quitAndInstall(true, true)` on `installNow()`.
     - Emits `available` (`notify-only`) in macOS/Linux `.deb` mode when GitHub API returns a newer tag, and `up-to-date` when current.
     - Suppresses errors on background checks (`manual: false`) and surfaces them on manual checks (`manual: true`).
   - `App.test.tsx`: renders the `.update-pill` on `downloaded` (clicking `Restart` calls `installUpdateNow`) and on `notify-only` `available` (clicking `Download` calls `openExternalUrl`), dismisses cleanly on `×`, and toasts on manual `up-to-date` / `error`.
6. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass cleanly with zero warnings/errors.
