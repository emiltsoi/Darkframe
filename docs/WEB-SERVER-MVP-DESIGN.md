# Design Doc: Darkframe Headless Web Server (Phase 1 MVP)

**Target:** Next major/minor wave (`v3.0.0` or `v2.4.0` — **do not bump version, tag, or release until reviewed**)  
**Primary Deployment Target:** Synology DS1821+ (Docker Compose, `linux/amd64`, 64 GB ECC RAM) + portable standalone Node.js CLI (`npm run serve`) for Linux / macOS / Windows over Tailscale and local LAN.  
**Scope:** Add a lightweight, zero-Electron Node.js HTTP server (`server/`) and a browser transport adapter (`src/api/web-bridge.ts`) so the existing Darkframe React UI runs remotely in desktop browsers over Tailscale / LAN — sharing 100% of the pure-Node backend core (`scan-directory`, `sharp` thumbnail/preview caches, `metadata-cache`, `exif`, `tags-write`, `scheduler`, `protocols`) with **zero behavioral change to the Electron desktop app**.

---

## 1. Goals & Non-Goals

### Goals
- **Shared Core, Two Thin Shells**: Decouple the 3 backend cache modules from top-level `electron` imports so Desktop (`electron/`) and Web (`server/`) import the exact same pure-Node modules. Desktop Electron stays native, fast, and zero-port.
- **Single Root, Virtual Paths**: Server serves a single configured `--root <dir>` as virtual POSIX root `/` (e.g. `/`, `/2026/kyoto`, `/2026/kyoto/DSC_0001.jpg`). Real host filesystem paths are never exposed to the browser, and every request is strictly confined to `realpath(root)`.
- **Curate-Only Web Mode (No File Management)**: Browse (Loupe, Grid, Compare), zoom/pan, Sharpen, Rotate, EXIF + Histogram, Tags (`T` / `Shift+T`), Favorites (`Shift+F`), Filename search (`/`), Slideshow, and **Download original**. **No remote Delete and no remote Rename** — the server can never delete or move photo files on disk (only read photos and update `_tags.json`, or zero disk writes under `--read-only`).
- **Low Resource Footprint**:
  - Zero Electron, zero Express/framework bloat (`node:http`), zero database.
  - Bounded `sharp` budget (`--concurrency 2` default + `sharp.cache({ memory: 32, items: 50 })`) and configurable `--cache-dir` + `--cache-max-mb`.
  - **Zero-client hibernation**: `fs.watch` directory watchers attach only while ≥ 1 browser tab holds an SSE connection to that folder and tear down immediately when the last client disconnects (0% idle CPU, NAS drives sleep).
- **Private-Network Security by Default**:
  - Default IP allowlist covers loopback (`127.0.0.0/8`, `::1`), RFC1918 LAN (`192.168.0.0/16`, `10.0.0.0/8`, `172.16.0.0/12` — including Docker bridge gateways), and Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), overridable via `--allow-cidr`.
  - Drive-by LAN CSRF protection on all `POST` endpoints (`X-Darkframe-Client: 1` header + same-origin `Origin` check).
  - Optional passphrase/token gate (`--token` / `DARKFRAME_TOKEN`), off by default; when set, exchanges for an `HttpOnly`, `SameSite=Strict` session cookie so `fetch()`, `EventSource`, and `<img>` all work without leaking secrets in URLs.

### Non-Goals (Deferred to Phase 2+)
- Mobile/tablet touch gestures (swipe, pinch-zoom), iOS Safari PWA fullscreen & bottom thumb bar (Phase 2).
- Multi-root configuration or user accounts / multi-user ACLs.
- Remote Delete / Trash or Rename.
- Embedded "Share on Network" toggle inside Desktop Electron (Phase 3 optional).
- Full-text recursive search across subdirectories or database indexing.

---

## 2. Decoupling the Shared Backend Core (Zero Desktop Regression)

Currently only 3 shared modules import `'electron'`:
- `electron/metadata-cache.ts` (`app.getPath('userData')`)
- `electron/thumbnail-cache.ts` (`app.getPath('userData')`, `nativeImage.createThumbnailFromPath`)
- `electron/preview-cache.ts` (`app.getPath('userData')`, `nativeImage.createThumbnailFromPath`)

### 2.1 New Pure-Node Runtime Config (`electron/cache-runtime.ts`)
Zero Electron imports. Holds injectable cache directory and optional fallback decoders:

```ts
export interface CacheRuntimeConfig {
  /** Base directory for metadata-cache-v2.json, thumbnails/, and previews/. */
  getCacheRootDir: () => string
  /** Optional fallback decoder (Electron injects nativeImage; headless Node omits it). */
  fallbackThumbnail?: (filePath: string, width: number, height: number) => Promise<Buffer | null>
  fallbackPreview?: (filePath: string, maxEdge: number) => Promise<Buffer | null>
  /** Optional sharp resource tuning applied once when sharp loads (used by server mode). */
  sharpOptions?: {
    concurrency?: number
    cacheMemoryMb?: number
    cacheItems?: number
  }
}

export function configureCacheRuntime(config: Partial<CacheRuntimeConfig>): void
export function getCacheRootDir(): string
export function getCacheRuntime(): CacheRuntimeConfig
export function resetCacheRuntimeForTests(): void
```

**Behavior rules:**
1. **`electron/main.ts` (startup, before any cache call)**: calls `configureCacheRuntime({ getCacheRootDir: () => app.getPath('userData'), fallbackThumbnail: ..., fallbackPreview: ... })` wrapping `nativeImage.createThumbnailFromPath` cleanly. Desktop behavior — including BMP fallback and `isEmpty()` guards — is byte-for-byte identical.
2. **`electron/metadata-cache.ts` / `electron/thumbnail-cache.ts` / `electron/preview-cache.ts`**:
   - Remove top-level `import { ... } from 'electron'`.
   - Use `getCacheRootDir()` instead of `app.getPath('userData')`.
   - In `thumbnail-cache.ts`: when `sharp` throws/returns empty, call `getCacheRuntime().fallbackThumbnail?.(filePath, ...)` if configured; if no fallback is configured (headless Node) or it returns `null`, throw `Could not decode thumbnail for ${filePath}` cleanly so the HTTP handler can decide whether to fall back to original bytes or 404.
   - In `preview-cache.ts`: when `sharp` throws/returns empty, call `getCacheRuntime().fallbackPreview?.(filePath, PREVIEW_LONG_EDGE)` if configured; otherwise return `null` (which `createPbprevHandler` already handles by streaming the original file!).
   - In `thumbnail-cache.ts` `getSharp()`: after resolving `sharp`, if `getCacheRuntime().sharpOptions` is set, apply `sharp.concurrency(opts.concurrency)` and `sharp.cache({ memory: opts.cacheMemoryMb, items: opts.cacheItems })` once.
3. **Unit tests (`tests/unit/metadata-cache.test.ts`, `tests/unit/thumbnail-cache.test.ts`, `tests/unit/preview-cache.test.ts`)**:
   - Configure runtime via `configureCacheRuntime(...)` in `beforeEach` (injecting mock `getCacheRootDir` and mock `fallbackThumbnail`/`fallbackPreview`) instead of `vi.mock('electron')` — proving the shared core has zero Electron runtime dependency.

---

## 3. Headless HTTP Server Architecture (`server/`)

Separate TypeScript build target (`tsconfig.server.json` → `dist-server/`) including `server/**/*.ts` plus the pure-Node shared modules it imports (never importing `electron/main.ts`, `electron/menu.ts`, `electron/preload.cts`, or `'electron'`). Add `"build:server": "tsc -p tsconfig.server.json"` and `"serve": "node dist-server/server/cli.js"` to `package.json`, and include `tsconfig.server.json` in `npm run typecheck`.

### 3.1 CLI & Configuration (`server/cli.ts`)
Zero third-party CLI parser needed (`node:util` `parseArgs`):

| Flag | Env Var | Default | Notes |
| --- | --- | --- | --- |
| `--root <path>` | `DARKFRAME_ROOT` | *(required)* | Single photo root directory; resolved via `fs.realpathSync` at startup. Exit non-zero if missing or not a directory. |
| `--host <ip>` | `DARKFRAME_HOST` | `0.0.0.0` | Listen address (use `127.0.0.1` for Tailscale Serve). |
| `--port <num>` | `DARKFRAME_PORT` | `4173` | HTTP listen port. |
| `--cache-dir <path>` | `DARKFRAME_CACHE_DIR` | `os.tmpdir()/darkframe-cache` (Docker: `/cache`) | Local SSD directory for thumbnails, previews, metadata cache. |
| `--cache-max-mb <num>` | `DARKFRAME_CACHE_MAX_MB` | `2048` | Preview disk cache LRU cap in MB (run cleanup at startup + periodically). |
| `--concurrency <num>` | `DARKFRAME_CONCURRENCY` | `2` | Passed to `createScheduler(concurrency)` and `sharp.concurrency(concurrency)`. |
| `--token <secret>` | `DARKFRAME_TOKEN` | *(unset)* | Optional shared passphrase/API key enabling session-cookie auth. |
| `--read-only` | `DARKFRAME_READ_ONLY` | `false` | Disables `_tags.json` writes (tags & favorites become read-only). |
| `--allow-cidr <list>` | `DARKFRAME_ALLOW_CIDR` | Loopback + RFC1918 + Tailscale | Comma-separated CIDR override (or `any` to disable IP filtering). |
| `--root-label <name>` | `DARKFRAME_ROOT_LABEL` | `path.basename(root)` | Display name for `/` in the UI breadcrumb & folder browser. |

### 3.2 Virtual Path Sandboxing (`server/path-sandbox.ts`)
All paths exchanged over HTTP are **canonical POSIX virtual paths** starting with `/`:
- `/` → `realRoot`
- `/2026/kyoto` → `path.join(realRoot, '2026', 'kyoto')`
- `/2026/kyoto/DSC_0001.jpg` → `path.join(realRoot, '2026', 'kyoto', 'DSC_0001.jpg')`

**Strict invariants (unit-tested thoroughly):**
1. Reject non-strings, null bytes (`\0`), and backslashes (`\`).
2. Normalize with `path.posix.normalize('/' + input)` and reject any segment equal to `..`, starting with `.` (hidden dotfiles/dirs), or matching Synology/NAS system directories (`@eaDir`, `#recycle`, `#snapshot`).
3. Map onto `realRoot`, call `fs.realpath(candidate)` (for existing paths) or `fs.realpath(path.dirname(candidate))` (for `_tags.json` creation), and verify `resolved === realRoot || resolved.startsWith(realRoot + path.sep)`. Any symlink pointing outside `realRoot` is rejected with `403`.
4. `realToVirtual(realPath)`: strips `realRoot` prefix and converts `path.sep` to `/` with leading `/`. Never leaks host paths in JSON responses or error messages.

### 3.3 Security Middleware (`server/security.ts`)
1. **IP Allowlist**:
   - Normalize `req.socket.remoteAddress` (strip `::ffff:` IPv4-mapped IPv6 prefix).
   - Default allowed CIDRs: `127.0.0.0/8`, `::1/128`, `192.168.0.0/16`, `10.0.0.0/8`, `172.16.0.0/12`, `100.64.0.0/10`, `fd7a:115c:a1e0::/48`.
   - Reject disallowed IPs immediately with `403 Forbidden` before touching disk or auth.
2. **CSRF Guard (all `POST` routes)**:
   - Require header `X-Darkframe-Client: 1` (browsers block cross-origin sites from attaching custom headers without a CORS preflight, and Darkframe never serves permissive CORS on `/api/*`).
   - If `Origin` header is present, verify `new URL(origin).host === req.headers.host`. Reject mismatches with `403`.
3. **Optional Token Auth (`--token`)**:
   - Session cookie `df_session` stores `HMAC-SHA256(token, "darkframe-session-v1")` (stateless, survives server restarts while token is unchanged, zero session DB!).
   - Compare with `crypto.timingSafeEqual`.
   - `GET /api/auth/status` (unauthenticated OK): `{ authRequired: boolean, authenticated: boolean }`.
   - `POST /api/auth/login` (CSRF-guarded): validates `{ token }`, sets `Set-Cookie: df_session=...; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (adding `; Secure` when `req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https'`).
   - `POST /api/auth/logout`: clears `df_session`.
   - When `--token` is set and cookie is missing/invalid: `/api/*` (except `/api/auth/*`) and `/media/*` return `401 Unauthorized`. Static SPA assets (`index.html`, `/assets/*`) still load so the browser renders the Darkroom unlock screen cleanly without leaking any folder/image data.

### 3.4 HTTP Routes (`server/app.ts` — pure `createDarkframeServer(options)` factory)
Exported as a testable factory returning `{ server, close, listen }` so integration tests can spin up ephemeral `port: 0` servers on temp directories!

| Method & Path | Purpose | Notes |
| --- | --- | --- |
| `GET /api/config` | Server capabilities & metadata | Returns `{ version, rootLabel, readOnly, capabilities: { browseSubdirs: true, tags: !readOnly, rename: false, trash: false, reveal: false, dragOut: false, autoUpdate: false, download: true } }`. |
| `GET /api/auth/status` | Auth state | `{ authRequired, authenticated }`. |
| `POST /api/auth/login` | Exchange token for `HttpOnly` cookie | Timing-safe comparison. |
| `POST /api/auth/logout` | Clear session cookie | — |
| `GET /api/dirs?path=/...` | List subdirectories for Folder Browser | Returns `{ path, parent, dirs: Array<{ name, path, hasSubdirs? }> }`, sorted case-insensitively, skipping dot-dirs, `@eaDir`, `#recycle`, `#snapshot`, and symlinks outside root. |
| `GET /api/directory?path=/...` | Phase A fast skeleton scan | Calls `scanDirectory(realDir)`, converts `image.path` to virtual paths via `realToVirtual`. Returns `DirectoryLoadResult`. |
| `POST /api/metadata` | Phase B stat + cached dims | Body `{ paths: string[] }` (max 1000 per batch), validates every path in sandbox, returns metadata array with virtual paths. |
| `POST /api/dimensions` | Phase C header reads | Body `{ paths: string[] }` (max 500 per batch), validates in sandbox, returns dimensions with virtual paths. |
| `POST /api/previews/warm` | Background preview warming | Body `{ items: Array<{ path, mtime, size }> }`, translates to real paths, feeds `createPreviewWarmer` at `TIER_BACKGROUND`. |
| `GET /api/tags?dir=/...` | Read `_tags.json` | Returns `TagIndex \| null` using the same `isTagIndex` validation as Electron. |
| `POST /api/tags/update` | Update tags & favorites | Returns `403` when `--read-only`. Serialized per-directory queue + `watcher.suppressFor(800)` + atomic `writeFileAtomic` (exact same logic extracted/shared with Electron!). Returns `{ ok: true, index }` or `{ ok: false, message }`. |
| `GET /api/exif?path=/...` | Read EXIF metadata | Calls shared `readExifMetadata(realPath)`. |
| `GET /media/thumb?path=...&v=...&sz=...` | Canonical `320×240` JPEG thumbnail | Reuses `createPbthumbHandler(deps)`! On `sharp` decode failure for unsupported formats (e.g. BMP) without `nativeImage`, falls back to streaming the original file instead of broken image icon. |
| `GET /media/preview?path=...&v=...&sz=...` | `2560px` JPEG preview | Reuses `createPbprevHandler(deps)` directly! |
| `GET /media/original?path=...&v=...&sz=...` | Full original image | Reuses `createPbimgHandler(deps)` with `fs.createReadStream` + proper `Content-Type`, `Content-Length`, and `ETag`/`Cache-Control`. Supports `&download=1` → sets `Content-Disposition: attachment; filename="..."` for **Download original**. |
| `GET /api/events?dir=/...` | SSE directory change stream | Ref-counted `fs.watch` per `realDir`: starts on first subscriber, **closes watcher immediately when last subscriber disconnects**. Debounced 250 ms, suppressed for 800 ms around own `_tags.json` writes, sends `: keepalive\n\n` every 25 s. |
| `GET /` & static files | Compiled Vite `dist/` SPA | Immutable caching for `/assets/*`, `no-cache` for `index.html`. |

**Body size limit**: Cap JSON POST bodies at 512 KB so malformed/oversized requests can't exhaust memory.

---

## 4. Renderer Adaptation (Web Bridge, URL Adapter & UI)

### 4.1 URL Adapter (`src/utils/urls.ts`)
Detect runtime once (`isElectronRuntime()`, i.e. whether Electron preload injected `window.pictureBrowserAPI` before app bootstrap, or via a `runtime: 'electron' | 'web'` flag on the bridge):
- **Electron**: unchanged `pbimg://local/?path=...`, `pbthumb://local/?path=...`, `pbprev://local/?path=...`.
- **Web**: `/media/original?path=...`, `/media/thumb?path=...`, `/media/preview?path=...` (same-origin, works seamlessly with `index.html` CSP `'self'`, session cookies, and `useHistogram`'s `fetch(thumbnailUrl)`!).
- Add `getDownloadOriginalUrl(filePath: string): string` → `/media/original?path=${encodeURIComponent(filePath)}&download=1`.

### 4.2 Web Bridge (`src/api/web-bridge.ts`)
Installed in `src/main.tsx` **only when `window.pictureBrowserAPI` is undefined** (i.e., running in a regular browser, never overriding Electron's preload or Vitest test mocks!):
- Sets `document.documentElement.dataset.runtime = 'web'`.
- Implements `window.pictureBrowserAPI` over `fetch()` (always attaching `X-Darkframe-Client: 1` on `POST` requests, `credentials: 'same-origin'`):
  - `loadDirectory`, `loadMetadata`, `loadDimensions`, `warmPreviews`, `readTagIndex`, `updateTags` (omitted or returns read-only error when `readOnly`), `readExif`, `getVersion`, `listSubdirectories` (new optional method for Folder Browser modal), `getServerConfig` (new optional method returning `{ rootLabel, readOnly, capabilities }`).
  - `toggleFullscreen` / `isFullscreen` implemented via standard Fullscreen API (`document.documentElement.requestFullscreen()` / `document.exitFullscreen()` / `Boolean(document.fullscreenElement)`), returning `false` gracefully if unsupported.
  - `onDirectoryChanged`: manages an `EventSource('/api/events?dir=' + encodeURIComponent(currentDir))` that reconnects automatically when the active folder changes and cleans up on unmount.
  - **Explicitly omits desktop-only optional methods**: `trashFile`, `renameFile`, `revealInExplorer`, `copyFilePath`, `startFileDrag`, `setTitleBarTheme`, `checkForUpdates`, `installUpdateNow`, `openExternalUrl`, `setAutoCheckUpdates`, `onUpdateStatus`, `onAutoCheckChanged`.
  - `copyImageToClipboard`: only exposed when `window.isSecureContext && typeof navigator.clipboard?.write === 'function'`; otherwise omitted cleanly.

### 4.3 New UI Components (Minimal Darkroom Style)
1. **Server Folder Browser Modal (`src/components/FolderBrowserModal.tsx`)**:
   - Triggered by the Toolbar **Browse** button (`Ctrl+O`) and Empty-State **Open Folder** when in web mode (`api.listSubdirectories` is present).
   - Displays clickable breadcrumb path starting at `rootLabel` (`/`), an "Up" button (disabled at `/`), scrollable list of child folders (double-click or Enter to drill in; keyboard `↑`/`↓`/`Enter`/`Backspace`/`Escape`), and **"Open this folder"** primary button (plus single-click + Open or double-click-and-open workflow).
   - Uses existing `useFocusTrap` and Darkroom modal CSS tokens so it feels 100% native to Darkframe.
2. **Auth Unlock Gate (`src/components/WebAuthGate.tsx`)**:
   - Rendered in `App` only when in web mode and `GET /api/auth/status` reports `{ authRequired: true, authenticated: false }`.
   - Minimal centered Darkroom card: Darkframe logo/title, password input (`Enter` to submit), error line on invalid token, zero leakage of app chrome/data until authenticated.

### 4.4 Web-Mode UI Adaptations (`src/App.tsx`, `src/components/Toolbar.tsx`, `src/components/HelpDialog.tsx`, `src/components/Viewer.tsx`)
All gated cleanly on capability presence (`isWebMode` / optional bridge methods) so **Electron desktop UI is 100% unchanged**:
- **TitleBar**: Do not render `<TitleBar />` in web mode; CSS rule `html[data-platform="windows"]:not([data-runtime="web"]) .titlebar` ensures Windows browsers never get phantom caption padding.
- **Startup folder & URL deep-linking (web mode only)**:
  - Read `?dir=...&file=...` from `window.location.search` on mount.
  - Precedence: URL `?dir` → `localStorage` `pictureBrowser.lastFolder` (if valid virtual path starting with `/`) → default `'/'` (automatically loads the server root so opening `http://nas:4173` lands directly on your photos!).
  - When the loaded folder changes in web mode, update URL via `history.replaceState` (`?dir=/2026/kyoto`), so refreshing the page or sharing a link over Tailscale restores the exact folder.
- **Breadcrumbs at virtual root `/`**:
  - Update `Toolbar.tsx` `breadcrumbSegments` + `getFolderName` when `rootLabel` is provided (or `dirPath === '/'`): show `rootLabel` (e.g., `Photos`) as the clickable `/` root chip so navigating back to root from `/2026/kyoto` is always 1 click and `/` is never an empty breadcrumb!
- **Curate-only Context Menu, Batch Bar & Keyboard**:
  - Context Menu: omit `Rename` (`F2`), `Move to Trash` (`Del`), `Reveal in Explorer`, and `Copy file path` when their bridge methods are absent; omit `Copy Image` when `api.copyImageToClipboard` is absent; omit `Edit tags…` / `Favorite` when `readOnly` is true; add **`Download original`** (`Download` icon) in web mode!
  - Viewer `.viewer-info-bar`: in web mode, show a quiet `Download` icon button next to Favorite/Tag/Rotate/Info.
  - Batch Bar: omit `Delete` button when `!api?.trashFile`; omit `Copy` when `!api?.copyImageToClipboard`; omit `Favorite` / `Add tags…` when `readOnly`.
  - Keyboard: `F2` (Rename) and `Delete` (Trash) are no-ops when `!api?.renameFile` / `!api?.trashFile`; `T` and `Shift+F` toast `"Server is in read-only mode"` if `readOnly`; `F` syncs `isFullscreen` via `fullscreenchange` event in web mode.
  - `Toolbar`: omit `Open Picture` (`onOpenPicture`) when `!api?.pickImageFile`; omit `UpdatePill` when `!api?.checkForUpdates`.
  - `HelpDialog`: omit `F2` (Rename) and `Del` (Move to Trash) rows in web mode (and `T`/`Shift+F` if `readOnly`).

---

## 5. Docker & Synology DS1821+ Packaging

Add two tiny, clean deployment files at repo root:
1. **`Dockerfile`** (multi-stage, `node:22-slim`, `linux/amd64` + `linux/arm64`):
   - Stage 1 (`builder`): `npm ci`, `npm run build:renderer`, `npm run build:server`.
   - Stage 2 (`runtime`): `node:22-slim`, installs ONLY production deps (`sharp`, `exifr`, `image-size` — explicitly omitting `electron`, `electron-builder`, `electron-updater`, devDeps!), copies `dist/` and `dist-server/`, runs as non-root `node` user (or configurable `PUID`/`PGID` doc note for Synology permissions), exposes `4173`, `HEALTHCHECK` against `/api/auth/status`, `ENTRYPOINT ["node", "dist-server/server/cli.js"]`.
2. **`docker-compose.yml`** (ready-to-edit Synology Container Manager template):
   - Mounts `/volume1/photos:/photos:rw` (or `:ro` with `DARKFRAME_READ_ONLY=true`) and `/volume1/docker/darkframe-cache:/cache:rw`.
   - Sets `DARKFRAME_ROOT=/photos`, `DARKFRAME_CACHE_DIR=/cache`, `DARKFRAME_CONCURRENCY=2`, `DARKFRAME_CACHE_MAX_MB=2048`.
   - Includes commented `DARKFRAME_TOKEN` and `mem_limit: 512m` guardrail.
3. **`.dockerignore`**: excludes `node_modules`, `release`, `dist*`, `bench-data`, `.git`, `.agents`, `tests`, `docs`.

---

## 6. Seams & Interaction Matrix

Every cross-boundary interaction between Web Mode, Desktop Electron, and existing features — explicitly specified so no edge case falls between agents:

| Seam | Interaction / Edge Case | Required Behavior |
| --- | --- | --- |
| **Desktop × Web Core** | Existing Electron BMP/fallback & Vitest mocks | `cache-runtime.ts` has zero `electron` imports. `electron/main.ts` configures `userData` + `nativeImage` fallbacks at startup before any cache/protocol call. Headless Node omits `nativeImage`; `/media/thumb` falls back to original bytes on `sharp` failure so BMPs still render in browsers. |
| **Windows Browser × Custom TitleBar** | User opens Web UI in Chrome/Edge on Windows | `main.tsx` still sets `data-platform="windows"`, so `data-runtime="web"` MUST suppress `<TitleBar />` and the `padding-right: 138px` caption-button CSS rule. |
| **Virtual Paths × `Toolbar` Breadcrumbs** | User is at `/` or `/2026/kyoto` | `isRootDirectory('/')` is `true` (disables Up button); `breadcrumbSegments` renders `[{ path: '/', label: rootLabel }, { path: '/2026', label: '2026' }, ...]`. On `/` alone, renders `[{ path: '/', label: rootLabel }]` (never blank). |
| **Virtual Paths × `useDirectory` Startup** | Stale Windows `C:\...` path in `localStorage` or first visit | In web mode, ignore any `localStorage` path not starting with `/`, prefer `?dir=` query param, and fall back to `/` automatically. If `?dir=` fails to load (deleted folder), show error toast and fall back to `/` instead of stranding on empty state. |
| **Virtual Paths × Symlinks & Synology DSM** | `@eaDir`, `#recycle`, `#snapshot`, dot-dirs, symlink to `/etc/passwd` | `path-sandbox.ts` rejects all dot/DSM segments and verifies `realpath` prefix against `realRoot` on EVERY `/api/*` and `/media/*` route. `GET /api/dirs` filters them out cleanly. |
| **Token Auth × `<img>` & `EventSource` & Histogram** | Browser `<img src="/media/thumb?...">` and `fetch(thumbnailUrl)` | Auth uses `HttpOnly; SameSite=Strict` cookie (`df_session`), NOT `Authorization: Bearer` headers and NOT `?token=` on media URLs. Cookies ride automatically on `<img>`, `fetch()`, and `EventSource` on the same origin. |
| **LAN/Tailscale × Browser CSRF** | Malicious web tab tries `POST http://192.168.1.x:4173/api/tags/update` | Every `POST` requires `X-Darkframe-Client: 1` header AND matching `Origin` host. Simple cross-origin form/fetch requests cannot set custom headers without CORS preflight (and no `Access-Control-Allow-Origin` is sent on `/api/*`). |
| **Docker Bridge × IP Allowlist** | Synology Container Manager bridge rewrites client IP to `172.17.0.1` | Default IP allowlist includes `172.16.0.0/12`, `10.0.0.0/8`, `192.168.0.0/16`, `100.64.0.0/10`, `fd7a:115c:a1e0::/48`, `127.0.0.0/8`, `::1` (stripping `::ffff:` prefix). Configurable via `--allow-cidr`. |
| **SSE Watcher × `_tags.json` Writes × Idle NAS** | User presses `Shift+F` or edits tags; or closes all browser tabs | `POST /api/tags/update` calls `watcherHub.suppressFor(realDir, 800)` before writing so the SSE client does NOT trigger a redundant folder reload. When the last SSE client for a directory disconnects, `fs.watch` closes immediately (zero open watchers at idle). |
| **HTML5 Fullscreen × `Esc` Key** | User enters fullscreen with `F` in browser, exits via browser's native `Esc` | Browser exits fullscreen natively without firing our `Esc` handler cleanly; `web-bridge.ts` listens to `document`'s `fullscreenchange` event (and notifies `App`) so `isFullscreen` UI state never drifts out of sync. |
| **Curate-Only Web Mode × Multi-Select & Modals** | User presses `Del`, `F2`, right-clicks, or selects 2+ photos in Grid | `Del` and `F2` are silent no-ops; Context Menu hides Rename/Trash/Reveal/Copy Path and shows `Download original`; Batch Bar hides Delete (and hides Favorite/Add tags if `--read-only`); `FolderBrowserModal` blocks global shortcuts via `anyModalOpen`. |
| **Plain HTTP LAN × Clipboard API** | User visits `http://192.168.1.50:4173` (non-secure context) vs `https://nas.tailnet.ts.net` | `navigator.clipboard.write` is undefined on non-HTTPS LAN IPs. `web-bridge.ts` only exposes `copyImageToClipboard` when `window.isSecureContext && navigator.clipboard?.write`, so the Context Menu & Batch Bar never show a broken Copy button on HTTP LAN. |
| **`readOnly` Mode × Favorites & Tags** | Server started with `--read-only` | `POST /api/tags/update` returns `403` server-side; client hides `Edit tags…`, `Favorite` / `Remove Favorite` buttons/menu items, and `T` / `Shift+F` show a `"Server is in read-only mode"` toast (while Tag Filter `Shift+T` and Favorites Filter still work for reading existing `_tags.json`!). |

---

## 7. Suggested Commit Split

Clean 3-commit sequence so each layer compiles, passes typecheck/tests independently, and is easy to review:
1. **Commit 1 — Decouple shared cache runtime**: `electron/cache-runtime.ts`, updates to `electron/{metadata,thumbnail,preview}-cache.ts`, `electron/main.ts`, and the 3 cache unit tests. Zero behavior change; full existing 895-test suite stays green.
2. **Commit 2 — Headless Node server (`server/`) + Docker packaging**: `tsconfig.server.json`, `server/{cli,path-sandbox,security,watcher-hub,tag-queue,app}.ts`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`, and comprehensive unit + live HTTP integration tests (`tests/server/*.test.ts`).
3. **Commit 3 — Web bridge, Folder Browser modal, Auth gate & UI adaptations**: `src/utils/urls.ts`, `src/api/web-bridge.ts`, `src/components/{FolderBrowserModal,WebAuthGate}.tsx`, `src/main.tsx`, `src/App.tsx`, `src/components/{Toolbar,Viewer,HelpDialog}.tsx`, `src/styles.css`, and component/composition tests.

---

## 8. Acceptance Criteria & Test Plan

1. **Path sandbox & security unit tests (`tests/server/path-sandbox.test.ts`, `tests/server/security.test.ts`)**:
   - Rejects `..`, backslashes, null bytes, `.hidden`, `@eaDir`, `#recycle`, `#snapshot`, and symlinks pointing outside `realRoot`.
   - Verifies IPv4, IPv4-mapped IPv6 (`::ffff:100.105.63.58`, `::ffff:192.168.1.5`), IPv6 loopback, and Tailscale IPv6 allowlist matching + rejects public IPs (`8.8.8.8`).
   - Verifies CSRF check blocks `POST` without `X-Darkframe-Client: 1` or with mismatched `Origin`.
   - Verifies timing-safe token login, `HttpOnly; SameSite=Strict` cookie issuance, `401` on `/api/*` & `/media/*` when unauthenticated, and logout.
2. **Live HTTP server integration tests (`tests/server/server.test.ts`)**:
   - Spins up `createDarkframeServer` on `port: 0` against a temp photo directory with nested subfolders, real small JPEG/PNG + orientation-6 JPEG + Synology `@eaDir` decoy folder.
   - Verifies `GET /api/dirs` hides `@eaDir` and dot-dirs, `GET /api/directory` returns virtual paths only (zero host path leakage), `POST /api/metadata` & `POST /api/dimensions` work, `GET /media/thumb` & `/media/preview` return valid auto-rotated JPEGs with `immutable` cache headers, `GET /media/original?download=1` sets `Content-Disposition: attachment`.
   - Verifies `POST /api/tags/update` writes `_tags.json` (tags + favorites) and returns `403` under `readOnly: true`.
   - Verifies SSE `/api/events` attaches a watcher on connect, suppresses self-writes during `tags/update`, emits change events on external file edits, and **closes the watcher (`activeWatcherCount === 0`) when the client disconnects**.
3. **Renderer web-mode tests (`tests/components/FolderBrowserModal.test.tsx`, `tests/components/WebAuthGate.test.tsx`, `tests/components/App.test.tsx`, `tests/unit/urls.test.ts`)**:
   - `urls.ts` emits `pb*://` in Electron mode and `/media/*` in web mode.
   - Web mode hides `<TitleBar />`, Rename (`F2`), Trash (`Del`), Reveal in Explorer, and shows `Download original` + `FolderBrowserModal` on Browse.
   - Breadcrumbs at `/` show `rootLabel` and allow clicking back to `/` from nested folders.
   - `WebAuthGate` blocks app content until login succeeds, then loads the folder cleanly.
   - `readOnly` mode hides write affordances while keeping Favorites Filter and Tag Filter (`Shift+T`) working for existing `_tags.json`.
4. **Full validation gate**:
   - `npm run typecheck` (including `tsconfig.server.json`), `npm run lint` (0 errors, 0 warnings), `npm run test:run`, `npm run build`, and `npm run build:server` all pass cleanly.
   - Zero Electron regressions across the entire existing test suite.
