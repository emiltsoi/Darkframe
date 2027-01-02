// Touch tap geometry shared by the Loupe transform hook and the Compare panes
// (docs/MOBILE-SAFARI-DESIGN.md §4.1/§4.2). iOS Safari suppresses the
// synthetic dblclick when `touch-action: none` is set, so taps are driven from
// pointer events instead. The thresholds were duplicated verbatim in
// useViewerTransform.ts and CompareView.tsx; this module is the single source.
export const TOUCH_TAP_MOVE_THRESHOLD_PX = 10
export const TOUCH_TAP_MAX_DURATION_MS = 350
export const TOUCH_DOUBLE_TAP_WINDOW_MS = 300
export const TOUCH_DOUBLE_TAP_DISTANCE_PX = 36
// Taps starting inside any of these never zoom or toggle the chrome.
export const INTERACTIVE_TAP_SELECTOR =
  'button, a, input, select, .viewer-info-bar, .viewer-zoom-hud, .viewer-nav-chevron, .exif-panel'