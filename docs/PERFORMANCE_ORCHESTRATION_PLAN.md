# Performance Orchestration Plan

Source: the 2026-12-31 comprehensive performance review of this repo (items cited below as
"R#-n" refer to the numbered improvement list delivered in that review). This plan sequences
the work on those review comments **first**, ahead of any other planned work (the UI
improvement plan items remain untouched).

## 1. Ground rules

1. **Disjoint write scopes.** Each workstream owns an explicit file list (section 3). No
   workstream edits a file owned by another; if a change genuinely needs it, message the
   owner and let them apply it. This is what makes the workstreams safely parallel.
2. **Every workstream ends green on its own:** `npm run typecheck`, `npm run lint`, and
   `npm run test:run` (full suite — it is fast enough that scoping is not worth the risk of
   a broken cross-import). A workstream is not done until its own tests pass and new
   behaviour has test coverage.
3. **No regression against the recorded baselines.** Warm navigation p50 ≤ 20 ms, cold
   machine-gun navigation mean ≤ 188 ms, next-photo navigation mean ≤ 10 ms (CHANGELOG
   1.4.0/1.4.2). The integration gate (section 5) re-measures with `bench:e2e` and
   `bench:startup`.
4. **The lead integrates.** Workstreams report completion; the lead reviews the combined
   diff, runs the full validation matrix, and only then do packaging/bench comparisons
   count as done.
5. **Behaviour-preserving by default.** These are performance changes; anything that
   changes UX (e.g. deferred search rendering) must be called out in the workstream report
   and get a test.

## 2. Workstream map

| WS | Items (review list) | Theme | Agent |
| --- | --- | --- | --- |
| R1 | 2, 4, 12 (Viewer part), 3 (Viewer memo) | Viewer interaction: zoom/pan coalescing, layout-read elimination | renderer-react |
| R2 | 1, 3 (App/Sidebar/ExifPanel), 5, 6, 7, 10, 11, 12 (App/Sidebar part) | Root-state and data-pipeline churn | renderer-react |
| R3 | 8, 9, 12 (scrollbar scoping) | Paint/compositor cost in styles.css | css-bench-ci |
| C  | 13, 14, 18 (window show) | Main-process startup: lazy sharp/exifr, ready-to-show | electron-packaging |
| D  | 15, 16, 17, 18 (vite target), 22 (@vitest/ui removal) | Packaging: asar weight, locales, asarUnpack | electron-packaging |
| E  | 19, 20, 21 | Measurement: startup/memory benches, bench hygiene, packaged-app CI | css-bench-ci |
| F  | 22 (eslint rule, tsconfigs, shipcheck move) | Hygiene | css-bench-ci |
| INT | — | Integration gate, lead-owned, blocked by all | lead |

**Bundling:** inference concurrency is limited to 3 subagents, so the seven workstreams are
bundled into three agents. `renderer-react` owns R1+R2 — all React renderer code — which
makes the App.tsx/Viewer.tsx memo coordination internal to one agent instead of a
cross-agent handshake. `css-bench-ci` owns R3+E+F. `electron-packaging` owns C+D.

**Cross-agent coordination points:**
- The `bench:startup` npm script entry lives in `package.json`, which `electron-packaging`
  owns; `css-bench-ci` writes the script file and messages the script entry over.
- If R3's image-shadow underlay fix needs a DOM element in `Viewer.tsx`, `css-bench-ci`
  messages `renderer-react` (via lead) rather than editing across the boundary.
- All three agents run typecheck/lint/tests concurrently in the same checkout; that is
  read-only and safe, but a transient failure caused by another agent's in-flight edit
  should be retried once before being treated as real.

## 3. Workstream detail

### R1 — Viewer interaction (owner: renderer-react)

**Write scope:** `src/hooks/useViewerTransform.ts`, `src/components/Viewer.tsx`,
`src/utils/wheel.ts`, `src/utils/zoom.ts`,
`tests/components/Viewer.test.tsx`, `tests/components/ViewerTransform.test.tsx`,
`tests/unit/zoom.test.ts`, `tests/unit/wheel.test.ts`.

**Items:**
- R1-2: Ctrl+wheel zoom — accumulate deltas in a ref and commit `setCustomZoomPercent`
  once per rAF (mirror the pinch path at `useViewerTransform.ts:426–437`); read the anchor
  rects **before** committing the new zoom so the reads don't force layout after a style
  change; remove the redundant rect read in `getCurrentDisplayZoomPercent` when starting
  from a non-custom fit mode.
- R1-4: Picture-mode wheel pan — route through the same rAF-coalesced direct
  `img.style.transform` write the drag path already uses (`396–408`); commit to
  `picturePan` state on pointer-up/quiet, not per wheel event.
- R1-12a: `Viewer.tsx` per-render `new URL()` parses (lines 102–117, 457–459) — compare
  `path=`/`v=`/`sz=` params by string slicing or memoise the parse.
- R1-3a: `memo` the `Viewer` default export (the one line in `Viewer.tsx:119`); verify
  props are stable so memo actually hits during non-navigation renders.
- R1-12b: the two window-`resize` listeners in `useViewerTransform.ts:581–595,624–635` —
  bind once, read latest values from refs, re-run only the update on geometry change.

**Acceptance:** zoom/pan gestures produce ≤ 1 React commit per frame; no
`getBoundingClientRect` after a style write within the same tick; Viewer memo hit verified
by a test that re-renders App with unrelated state and asserts Viewer did not re-render.

### R2 — Root state and data pipeline (owner: renderer-react)

**Write scope:** `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/ExifPanel.tsx`,
`src/hooks/usePersistedState.ts`, `src/hooks/useDirectory.ts`,
`src/hooks/usePreviewWarmer.ts`, `src/utils/sort.ts`, `src/utils/format.ts`,
`tests/components/App.test.tsx`, `tests/components/Sidebar.test.tsx`,
`tests/unit/use-directory.test.ts`, `tests/unit/sort-utils.test.ts`,
`tests/unit/format-utils.test.ts`.

**Items:**
- R2-1: filename filter — `useDeferredValue` around `filenameQuery` for the
  `filteredImages`/`displaySelectedIndex`/`selectedImages` chain (App.tsx:127, 298–333,
  601–604); input stays synchronous, filtering renders at low priority. Also hoist the
  per-item `name.toLowerCase()` into a memo keyed on the query.
- R2-3: `memo` `Sidebar` and `ExifPanel` exports; split the high-churn root state
  (cursor-hidden/mode-exit at App.tsx:954–1004, drag-over, sidebar resize width) out of
  the root reconcile path — direct DOM class writes for the cursor/pill flags, local
  state or a subscription for the resize drag.
- R2-5: sidebar resize — rAF-batch the width commit (Sidebar.tsx:282–290) and debounce
  the `usePersistedState` localStorage write (~300 ms trailing, usePersistedState.ts:26–32).
- R2-6: extend the sorted-order cache (App.tsx:251–285) to all sort fields — cache the
  comparator key array and rebuild only when sort-key values change; non-name sorts stop
  re-sorting O(N log N) per metadata batch.
- R2-7: `usePreviewWarmer` — key the effect on position + cheap content signature instead
  of `images` array identity; skip while the metadata stream is in flight.
- R2-10: cursor auto-hide / mode-exit flags — direct DOM writes or a tiny subscribed
  component instead of two root states re-rendering the tree every 250 ms.
- R2-11: EXIF IPC — LRU-cache `readExif` results per path in a ref (App.tsx:216–249).
- R2-12c: `getThumbnailUrl` `encodeURIComponent` per visible item per render — compute
  inside the memoised `ThumbnailItem` from its `image` prop; `formatDate` — memoise per
  `modifiedTime`.

**Acceptance:** typing in the filter box on a 10k-image fixture does not re-render
Viewer/Toolbar; a metadata batch does not re-sort when the sort field is `size`;
localStorage receives ≤ 1 write per 300 ms during a resize drag.

### R3 — Stylesheet paint cost (owner: css-bench-ci)

**Write scope:** `src/styles.css` only.

**Items:**
- R3-8: `.viewer-zoom-hud` (styles.css:1244–1261) — drop `backdrop-filter` for the solid
  `--color-hud-bg` (it is already 78% opaque) or gate blur to `:hover`; same treatment
  check for `.viewer-nav-chevron` (1196–1197) — confirm whether the opacity-0 rest state
  still composites the blur and gate if so.
- R3-9: `.viewer-image` box-shadow (styles.css:1090) — move to a transformed underlay or
  suppress during zoom gestures.
- R3-12d: universal `*` scrollbar styling (styles.css:130–152) — scope to the real
  scroll containers (`.thumbnail-list`, `.viewer-stage`, `.exif-panel-body`,
  `.help-dialog`, `.tag-filter-list`).

**Acceptance:** visual diff of HUD/chevron/shadow states against the three themes; no
backdrop-filter on always-mounted elements over the image stage.

### C — Main-process startup (owner: electron-packaging)

**Write scope:** `electron/main.ts`, `electron/thumbnail-cache.ts`,
`electron/preview-cache.ts`, `electron/exif.ts`,
`tests/unit/preview-cache.test.ts`, `tests/unit/thumbnail-cache.test.ts`,
`tests/unit/exif.test.ts`.

**Items:**
- C-13: lazy cached `getSharp()` dynamic-import helper; used by thumbnail-cache,
  preview-cache, and the `file:copy-image` clipboard path. sharp's 18.35 MB libvips DLL
  must not load until the first decode or clipboard copy.
- C-14: `file:read-exif` handler dynamic-imports `./exif.js` (exifr, 1.17 MB) on demand.
- C-18a: window `show: false` + `ready-to-show` show (main.ts:99–127).

**Acceptance:** no top-level `import sharp`/`import exifr` anywhere in `electron/`;
first-thumbnail and first-EXIF paths still work (existing tests plus a new lazy-load
test); window still appears without a visible flash.

### D — Packaging (owner: electron-packaging)

**Write scope:** `package.json`, `vite.config.ts`, `scripts/after-pack.cjs` (new).

**Items:**
- D-15: move `react`, `react-dom`, `lucide-react` to `devDependencies` (or add
  `build.files` negations — prefer devDependencies; verify electron-builder ships
  production deps only). Target: asar node_modules ≈ 3 MB instead of 48.5 MB.
- D-16: `afterPack` hook deleting `locales/*.pak` except `en-US.pak` (41.6 MB unpacked
  today).
- D-17: narrow `asarUnpack` to `node_modules/@img/sharp-win32-x64/**` only.
- D-18b: `build.target: 'chrome132'` in vite.config.ts.
- D-22a: remove unused `@vitest/ui` devDependency.
- D-22b: add the npm script `bench:startup` -> `node scripts/bench-startup.mjs` (the
  script file is written by css-bench-ci; `package.json` is owned here).

**Acceptance:** a test `dist:win` produces an asar whose listing contains no
react/react-dom/lucide-react and exactly one locale pak; sharp native binaries present
outside the asar and `require('sharp')` works from the packaged app; installer size
delta recorded (expected −10 to −20 MB).

### E — Measurement and CI (owner: css-bench-ci)

**Write scope:** `scripts/bench/**`, `scripts/bench-startup.mjs` (new),
`.github/workflows/ci.yml`.

**Items:**
- E-19: `bench:startup` — spawn → ready-to-show → first image, performance marks, N≥5
  runs, median/p95; memory sampling (`process.memoryUsage()` main, `getAppMetrics()`
  renderer) during `bench:e2e` navigation.
- The `bench:startup` npm script entry is added by electron-packaging (package.json
  owner); this workstream writes the script file only.
- E-20: bench hygiene — freshness guard on `dist-electron` imports, drop hardcoded
  v1.3.0 baselines in favour of a results file, add a small non-JPG format album.
- E-21: CI — add a packaged-app job (`electron-builder --win nsis --x64 --dir` + launch
  the exe with the e2e probe), cache the Electron binary download, and (stretch) add
  macos/ubuntu typecheck+build jobs.

**Acceptance:** `npm run bench:startup` runs and reports phases; `bench:e2e` reports
memory peaks; CI config validates and the packaged job launches the installed exe.

### F — Hygiene (owner: css-bench-ci)

**Write scope:** `eslint.config.js`, `tsconfig.json`, `tsconfig.electron.json`,
`tsconfig.test.json`, `scripts/shipcheck.cjs` (moved out of gitignored `bench-data/`).

**Items:**
- F-22b: `no-console` rule for prod code (error/warn allowed); remove the dead
  `'*.config.js'` ignore pattern.
- F-22c: `moduleResolution: "Bundler"` in tsconfig.json; `incremental: true` +
  `tsBuildInfoFile` in tsconfig.electron.json.
- F-22d: move `shipcheck.cjs` to `scripts/` with env-var-driven install/fixture paths;
  note it in the README release workflow.

**Acceptance:** typecheck/lint/tests green; shipcheck runs on a fresh clone given env
vars.

### INT — Integration gate (owner: lead, blocked by R1–F)

1. Review the combined diff for scope violations and cross-workstream interactions
   (especially the two memoisation changes and the App.tsx state splits).
2. Full validation: `npm run build`, `npm run test:run`, `npm run lint`.
3. Bench comparison against pre-change numbers: `bench:e2e` (navigation latency must not
   regress; memory peaks recorded), `bench:startup` (validates C-13/C-14).
4. Packaging validation: fresh `dist:win`, asar listing check, installer size delta.
5. Installed-binary smoke test (`shipcheck.cjs`) per the README release workflow.
6. Record measured before/after numbers in the CHANGELOG under a new "Performance"
   section and update this plan's status table.

## 4. Phasing

- **Phase 1 (parallel, now):** three agents start together — renderer-react (R1+R2),
  css-bench-ci (R3+E+F), electron-packaging (C+D). Workstreams within one agent run
  sequentially; scopes across agents are disjoint, so no ordering constraints between
  agents.
- **Phase 2 (after all report):** INT integration gate.
- **Phase 3 (after INT):** release hygiene — fresh installer, smoke test, CHANGELOG.

E's startup bench is written in Phase 1 but its before/after comparison runs in Phase 2
against the pre-change and post-change builds, so C and D wins are quantified, not assumed.

## 5. Validation matrix

| Gate | Command | Where |
| --- | --- | --- |
| Types | `npm run typecheck` | every workstream, before reporting done |
| Lint | `npm run lint` | every workstream |
| Tests | `npm run test:run` | every workstream |
| Build | `npm run build` | INT |
| Navigation latency | `npm run bench:e2e` | INT (vs 188 ms cold / 20 ms warm p50 baselines) |
| Startup | `npm run bench:startup` | INT (validates C) |
| Packaging | `npx electron-builder --win nsis --x64` + asar listing | D (test build), INT (final) |
| Smoke | `node scripts/shipcheck.cjs` | INT / Phase 3, against the installed binary |

## 6. Risks and mitigations

- **Memoisation breaks updates** (stale props): each memo change gets a re-render test
  asserting the component updates when its real inputs change.
- **`useDeferredValue` search shows stale results briefly**: acceptable and intended; the
  input remains controlled and synchronous. Test asserts the deferred list converges.
- **Lazy sharp changes error paths** (undecodable file, BMP fallback): existing
  preview/thumbnail tests cover fallbacks; add a test that the lazy load rejects cleanly.
- **devDependencies move breaks a future main-process import**: grep confirms none exists
  today; the packaged-app CI job (E-21) is the guard for tomorrow.
- **Locale pruning breaks a non-en-US system menu**: the app has no i18n; the native menu
  is built in English. Accepted risk, noted for the record.
- **Concurrent edits to App.tsx**: only R2 owns it; R1's Viewer memo line is the single
  exception and is R1's to apply.

## 7. Status

| WS | Status |
| --- | --- |
| R1 | done (renderer-react, 2026-12-31; suite 571/571) |
| R2 | done (renderer-react, 2026-12-31; suite 571/571) |
| R3 | done (css-bench-ci, 2026-12-31; suite 571/571) |
| C  | done (electron-packaging, 2026-12-31; suite 571/571, window verified live) |
| D  | done (electron-packaging, 2026-12-31; asar 30.34→2.50 MB, locales 41.6→0.48 MB, installer 80.36 MB) |
| E  | done (css-bench-ci, 2026-12-31; bench:startup + memory sampling + packaged-app CI) |
| F  | done (css-bench-ci, 2026-12-31; no-console, Bundler/incremental tsconfig, shipcheck moved) |
| INT | done (lead, 2026-12-31; see below) |

## 8. Integration gate result (2026-12-31)

All seven workstreams merged; scopes were disjoint and no cross-boundary edits were
needed. Validation: `npm run build` (typecheck + renderer + electron) green;
`npm run lint` clean; `npm run test:run` 571/571 across 48 files.

Measured gates:
- bench:e2e (20 navs): first image 862 → 662 ms (−23.3%), nav mean 90.7 → 75.7 ms
  (−16.5%), p50 61 ms. Main RSS peak 513.5 → 699.9 MB (+36.3%, lazy libvips resident
  after first decode — flagged tradeoff).
- bench:startup (5 runs): total median 1253.4 → 615.2 ms (−50.9%), p95 1557.8 →
  676.5 ms (−56.6%), ready→first-image 776.6 → 358 ms (−53.9%).
- Packaging (fresh `--dir` build): asar 30.34 → 2.50 MB, locales 41.6 → 0.48 MB,
  installer 80.36 MB; zero react-family entries in the asar; only
  `@img/sharp-win32-x64` unpacked.
- Smoke test (installed-binary equivalent): first image renders, warm navigation
  single-digit ms, EXIF/ICC probe confirms sharp inside the packaged asar.

Integrator fixes during the gate:
- `scripts/shipcheck.cjs` hardened — it selected the first directory entry as the
  album file, and a stray `Thumbs.db` (sorting before lowercase names) left the
  viewer empty; it now filters to image files, polls for the CDP page target, and
  waits for the first image before asserting. (Pre-existing probe bug, not a
  regression from this change set.)
- Numbers recorded in CHANGELOG.md under [Unreleased] → Performance.
