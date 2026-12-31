# Design Doc: Sharpen Strength Slider Popover

**Target:** Next patch (`v1.7.3` — do not bump version or release until reviewed)  
**Scope:** Replace the fixed-strength Sharpen toolbar button with a minimal popover containing an On/Off toggle and a continuous strength slider (`0–200%`), while preserving instant `S` keyboard toggling and zero-churn 60fps dragging. Includes a small companion fix in `src/hooks/useDirectory.ts` from the `7509c35` review.

---

## 1. Goals & Non-Goals

### Goals
- Let users tune sharpening strength continuously from **`0%` to `200%`** (`a ∈ [0.0, 2.0]`), since perceived sharpness depends heavily on display DPI, panel subpixel layout, viewing distance, and lens/file characteristics.
- Keep the UI **minimal**: one toolbar button opening an anchored popover with just an On/Off toggle, live `%` readout, range slider, and a reset-to-default (`50%`) affordance. No preset chips.
- Keep **`S`** as an instant zero-chrome A/B toggle that remembers the user's preferred strength across toggles and app restarts.
- Keep slider dragging at **60fps with zero re-renders of `App`, `Viewer`, or `Sidebar`**, matching the `v1.7.1` performance bar.
- Support narrow windows (`< 1100px` compact More menu) and immersive modes (Fullscreen / Picture Mode).

### Non-Goals
- No preset buttons (`Subtle` / `Medium` / `Strong`) — only a single default (`50%`) and reset.
- No multi-pass unsharp mask (`feGaussianBlur`) or main-process image re-encoding — keep the GPU-composited single-pass 3×3 `feConvolveMatrix`.
- No floating on-canvas HUD over the photo.

---

## 2. State & Persistence Model

Two persisted preferences in `src/App.tsx` via `usePersistedState`:

| State | `localStorage` key | Type | Default | Validation / Clamping |
| --- | --- | --- | --- | --- |
| `isSharpened` | `pictureBrowser.sharpen` | `boolean` | `false` | Existing key; unchanged |
| `sharpenStrength` | `pictureBrowser.sharpenStrength` | `number` | `50` | Integer clamped to `1..200` (non-finite or `< 1` falls back to `50`) |

### Pure Utility Module (`src/utils/sharpen.ts`)
Create a small, unit-tested helper module so the kernel formula and clamping are shared cleanly:

```ts
export const MIN_SHARPEN_STRENGTH = 0
export const MAX_SHARPEN_STRENGTH = 200
export const DEFAULT_SHARPEN_STRENGTH = 50

export function clampSharpenStrength(value: number): number
// Clamps finite numbers to integer [0, 200]; non-finite -> DEFAULT_SHARPEN_STRENGTH.

export function normalizePersistedSharpenStrength(raw: unknown): number
// Validates persisted strength; returns integer in [1, 200], else DEFAULT_SHARPEN_STRENGTH.

export function buildSharpenKernelMatrix(strength: number): string
// Maps strength [0..200] -> a = strength / 100 in [0..2.0].
// Returns "0 -a 0 -a (1 + 4a) -a 0 -a 0" formatted cleanly (e.g. up to 4 decimals, no trailing zeros).
```

### Kernel Math
For strength `s ∈ [0, 200]` and `a = s / 100`:

```text
  0      -a       0
 -a    1 + 4a    -a
  0      -a       0
```

- Weight sum is `1 + 4a - 4a = 1` for all `a`, keeping overall image luminance invariant across the entire range.
- Reference points:
  - `0%` (`a = 0`): sharpening disabled — remove `.viewer-image-sharpened` class completely so Chromium skips the SVG filter pass.
  - `50%` (`a = 0.5`, default): `0 -0.5 0 -0.5 3 -0.5 0 -0.5 0` (exact continuity with `7509c35`).
  - `100%` (`a = 1.0`): `0 -1 0 -1 5 -1 0 -1 0`.
  - `200%` (`a = 2.0`): `0 -2 0 -2 9 -2 0 -2 0`.

---

## 3. UI & Interaction Design

### 3.1 Toolbar Trigger & Popover (`src/components/Toolbar.tsx`)
Follow the exact popover pattern already used by the Theme picker (`toolbar-theme-wrap` / `theme-popover` in `src/components/Toolbar.tsx`):

- **Trigger button**: Single icon button (`Contrast` icon, same slot as today) inside a `.toolbar-sharpen-wrap` container with its own `sharpenWrapRef` and `isSharpenOpen` local state.
  - Clicking the button toggles the popover open/closed (`aria-haspopup="dialog"`, `aria-expanded={isSharpenOpen}`).
  - Button shows `.toolbar-button-active` whenever `isSharpened || isSharpenOpen` (so active sharpening stays visibly signaled even after the popover closes).
  - Tooltip (`title`): ``isSharpened ? `Sharpen: ${displayStrength}% (S)` : 'Sharpen: Off (S)'``.
  - Disabled when `!hasSelectedImage` (and auto-close the popover if `hasSelectedImage` becomes `false`).
  - Close popover on outside `mousedown`/`pointerdown` and on `Escape` (calling `event.preventDefault(); event.stopPropagation()` on `document`, matching `isThemeOpen`, so `Escape` closes the popover without exiting fullscreen).

- **Popover layout** (`~220px` wide, reusing popover surface/border/shadow tokens from `.theme-popover`, right-aligned under the trigger so it never clips off the right edge of the window):

  ```text
  ┌──────────────────────────────┐
  │ Sharpen         50%  [Reset] │  ← label + live readout ("Off" or "{n}%") + Reset (shown when value !== 50)
  │ ────────●─────────────────── │  ← <input type="range" min={0} max={200} step={1} />
  │ [ Enable / Disable toggle ]  │  ← or compact pill toggle on the header row
  └──────────────────────────────┘
  ```

  Preferred minimal two-row layout:
  - **Row 1 (header)**: `Sharpen` title on the left; live readout (`Off` when disabled, `{n}%` when enabled) + compact switch/toggle button (`role="switch"`, `aria-checked={isSharpened}`) on the right.
  - **Row 2 (slider)**: `<input type="range" min={0} max={200} step={1} aria-label="Sharpen strength" />`.
    - When `isSharpened` is `false`, the slider displays `0`.
    - Dragging the slider from `0` to `> 0` immediately enables sharpening (`isSharpened = true`).
    - Dragging the slider to `0` disables sharpening (`isSharpened = false`) **without overwriting the remembered `sharpenStrength`** (so pressing `S` afterward restores the last non-zero strength).
    - Double-clicking the slider resets strength to `50%` (and enables sharpening if currently off).
  - **Row 3 (conditional footer, only when `isSharpened && displayStrength !== 50`)**: subtle `Reset to default (50%)` button so reset is discoverable without cluttering the default view.

### 3.2 Compact Mode (`< 1100px` More Menu)
Inside the `More` popover in `src/components/Toolbar.tsx`:
- Keep a compact Sharpen section at the bottom (separated by a thin hairline) with:
  - A toggle button (`Sharpen` + `Off` / `{n}%`, `role="menuitemcheckbox"`, `aria-checked={isSharpened}`) — clicking toggles without forcing the user to reopen the menu if they want to adjust the slider next.
  - The same `<input type="range" min={0} max={200} step={1} aria-label="Sharpen strength" />` directly underneath.
- Stop pointer/click propagation from the slider row so dragging does not dismiss the More menu.

### 3.3 Keyboard & Immersive Mode UX (`src/App.tsx`, `src/components/HelpDialog.tsx`)
- **`S` shortcut**:
  - Still toggles `isSharpened` immediately without opening the popover, preserving `sharpenStrength`.
  - When in Fullscreen or Picture Mode (`isFullscreen || isPictureMode`), call `showToast(next ? \`Sharpen on (${sharpenStrength}%)\` : 'Sharpen off')` so the user gets confirmation while the toolbar is hidden.
- **Slider keyboard safety**:
  - Native `<input type="range">` handles `ArrowLeft`/`ArrowRight`/`Home`/`End`. `shouldIgnoreKeyEvent` already ignores `INPUT` elements, so arrow keys on the focused slider will adjust strength instead of flipping images.
- **Help dialog**: Keep `S` → `Toggle sharpen` in `src/components/HelpDialog.tsx`.

---

## 4. Zero-Churn 60fps Drag Architecture

> **React gotcha to avoid:** In React, `<input type="range" onChange={...}>` fires on every native `input` event (every pixel during drag), NOT only on release. Updating `App` state inside `onChange` would re-render the root tree on every drag tick.

Wire the live preview imperatively while committing state once on release:

1. **In `src/App.tsx`**:
   - Hold `sharpenMatrixRef = useRef<SVGFEConvolveMatrixElement | null>(null)` on the `<feConvolveMatrix ref={sharpenMatrixRef} ... />` element.
   - Hold `sharpenPreviewRafRef = useRef<number | null>(null)` and `pendingSharpenStrengthRef = useRef<number | null>(null)`.
   - Provide a stable `useCallback` (`handlePreviewSharpenStrength(strength: number)`) that stores `pendingSharpenStrengthRef.current = strength` and schedules at most one `requestAnimationFrame` to write:
     ```ts
     sharpenMatrixRef.current?.setAttribute('kernelMatrix', buildSharpenKernelMatrix(pending))
     ```
   - Cancel `sharpenPreviewRafRef` on unmount.
   - Keep the JSX prop `kernelMatrix={buildSharpenKernelMatrix(sharpenStrength)}` synced for initial mount and committed updates, and also sync `sharpenMatrixRef.current?.setAttribute('kernelMatrix', buildSharpenKernelMatrix(sharpenStrength))` in a `useEffect([sharpenStrength])` so React re-renders or resets never drift from direct DOM writes.
   - Provide stable `handleSetSharpened(enabled: boolean)` and `handleCommitSharpenStrength(strength: number)` callbacks to `Toolbar`.

2. **In `src/components/Toolbar.tsx`**:
   - Maintain local `draftStrength: number | null` (only non-null while actively dragging/adjusting; resets to `null` on commit or when popover closes).
   - `displayStrength = draftStrength ?? (isSharpened ? sharpenStrength : 0)`.
   - On slider `onChange`:
     - Parse `next = clampSharpenStrength(Number(event.target.value))`.
     - Set `draftStrength = next`.
     - If `next === 0`: call `onSetSharpened(false)` (only if currently `isSharpened`).
     - If `next > 0`:
       - If `!isSharpened`, call `onSetSharpened(true)` (one transition render).
       - Call `onPreviewSharpenStrength(next)` (imperative rAF DOM write — **0 `App`/`Viewer`/`Sidebar` re-renders**).
   - On slider `onPointerUp`, `onKeyUp`, and `onBlur` (deduplicated via a helper `commitDraft()`):
     - If `draftStrength !== null && draftStrength > 0 && draftStrength !== sharpenStrength`, call `onCommitSharpenStrength(draftStrength)`.
     - Reset `draftStrength = null`.
   - On `Reset` click or slider `onDoubleClick`:
     - Clear `draftStrength = null`, call `onSetSharpened(true)`, `onCommitSharpenStrength(DEFAULT_SHARPEN_STRENGTH)`, and `onPreviewSharpenStrength(DEFAULT_SHARPEN_STRENGTH)`.

---

## 5. Styling (`src/styles.css`)

- Style `.toolbar-sharpen-wrap` (`position: relative; display: inline-flex;`) and `.sharpen-popover` reusing the existing popover design tokens (`--color-surface-elevated`, `--color-border-default`, `--shadow-popover`, `--radius-lg`, `z-index` matching `.theme-popover`, anchored `right: 0; top: calc(100% + 6px)`).
- Style `.sharpen-slider` with clean dark-theme accent track/thumb (`accent-color: var(--color-accent)` plus WebKit thumb/track polish matching the app's thin scrollbar and HUD aesthetic) and visible `:focus-visible` ring.
- Ensure all text inside the popover meets WCAG AA contrast across all three themes (`Obsidian`, `Darkroom`, `Mid-Gray`).

---

## 6. Companion Fix from `7509c35` Review (`src/hooks/useDirectory.ts`)

While touching the codebase, close the one remaining edge case from `7509c35`:
- In `src/hooks/useDirectory.ts`:
  - Call `setMetadataStreaming(false)` in `cancelLoad()`.
  - Call `setMetadataStreaming(false)` in the `!load.ok` and `catch` branches of `loadDirectory` (when `requestId === loadRequestIdRef.current`).
  - Reason: if Folder A is mid-metadata-stream (`metadataStreaming === true`) and the user cancels or attempts to open a broken Folder B, `loadRequestIdRef.current` increments so Folder A's `fillMetadata().finally()` skips clearing `metadataStreaming`, leaving preview warming disabled until another folder succeeds.

---

## 7. Acceptance Criteria & Test Plan

1. **Unit tests (`tests/unit/sharpen.test.ts`)**:
   - `buildSharpenKernelMatrix(0)` → identity (`0 0 0 0 1 0 0 0 0`), `50` → `0 -0.5 0 -0.5 3 -0.5 0 -0.5 0`, `100` → `0 -1 0 -1 5 -1 0 -1 0`, `200` → `0 -2 0 -2 9 -2 0 -2 0`.
   - Kernel weights always sum to `1` across sampled strengths `0..200`.
   - `clampSharpenStrength` and `normalizePersistedSharpenStrength` handle NaN, negatives, `0`, floats, `> 200`, and non-number persisted garbage.
2. **Component tests (`tests/components/Toolbar.test.tsx`)**:
   - Clicking the Sharpen button opens the popover; outside click and `Escape` close it.
   - Dragging the slider from `0` to `120` calls `onSetSharpened(true)` and `onPreviewSharpenStrength(120)` without calling `onCommitSharpenStrength` until pointer/key release.
   - Dragging to `0` calls `onSetSharpened(false)` without overwriting the remembered strength.
   - Double-clicking the slider or clicking `Reset` restores `50%`.
   - Compact mode (`< 1100px`) exposes both the toggle and the strength slider inside the More menu.
3. **Composition & performance tests (`tests/components/App.test.tsx`)**:
   - While sharpened, dragging the slider through multiple values updates `<feConvolveMatrix kernelMatrix>` via rAF **with 0 extra renders of `Viewer`** (`viewerRenders.count` unchanged).
   - Pressing `S` toggles sharpening off and back on while preserving the committed strength (e.g., `140%`), and persists both keys to `localStorage`.
   - Pressing `S` in fullscreen/picture mode shows the toast notification.
   - Focused slider ignores global `ArrowLeft`/`ArrowRight` navigation shortcuts.
4. **Directory test (`tests/unit/use-directory.test.ts`)**:
   - Cancelling or failing a folder switch while a previous folder's metadata stream is in flight resets `metadataStreaming` back to `false`.
5. **Full validation gate**:
   - `npm run typecheck`, `npm run lint`, `npm run test:run`, and `npm run build` all pass with zero warnings/errors.
