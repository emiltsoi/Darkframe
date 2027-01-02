import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Copy, Download, FolderOpen, Info, Link2, Pause, Pencil, Play, RotateCcw, RotateCw, Star, Tag, Trash2 } from 'lucide-react'
import type { ExifMetadata, ImageItem, SortDirection, SortField, SlideshowConfig } from './types'
import TitleBar from './components/TitleBar'
import Toolbar from './components/Toolbar'
import Sidebar from './components/Sidebar'
import Viewer from './components/Viewer'
import GridView from './components/GridView'
import CompareView from './components/CompareView'
import MobileActionBar from './components/MobileActionBar'
import ExifPanel from './components/ExifPanel'
import HelpDialog from './components/HelpDialog'
import Modal from './components/Modal'
import SlideshowConfigDialog from './components/SlideshowConfig'
import FolderBrowserModal from './components/FolderBrowserModal'
import WebAuthGate from './components/WebAuthGate'
import { TagFilter, type TagFilterMode } from './components/TagFilter'
import TagEditor from './components/TagEditor'
import ContextMenu, { type ContextMenuItem } from './components/ContextMenu'
import RenameDialog from './components/RenameDialog'
import { useDirectory } from './hooks/useDirectory'
import { usePersistedState } from './hooks/usePersistedState'
import { useImageLoader } from './hooks/useImageLoader'
import { useNeighborPrefetch } from './hooks/useNeighborPrefetch'
import { useImageNavigation } from './hooks/useImageNavigation'
import { usePreviewWarmer } from './hooks/usePreviewWarmer'
import { useSlideshow } from './hooks/useSlideshow'
import { useViewerTransform } from './hooks/useViewerTransform'
import { useViewport } from './hooks/useViewport'
import { classifyDroppedPath } from './utils/drop'
import { resolveComparePairAfterRemoval, stepCompareIndex, type CompareSide } from './utils/compare'
import { getEscapeAction } from './utils/escape'
import { moveGridIndex, type GridDensity, type GridMoveDirection } from './utils/grid'
import { rotateClockwise, rotateCounterClockwise, type RotationDegrees } from './utils/rotation'
import { normalizeSlideshowConfig } from './utils/slideshow'
import { shouldIgnoreKeyEvent } from './utils/keyboard'
import { getTagEntry, isImageFavorite } from './utils/tags'
import { getDownloadOriginalUrl } from './utils/urls'
import { buildSortedOrderCache, reuseCachedSortOrder, sortImages, type SortedOrderCache } from './utils/sort'
import {
  DEFAULT_SHARPEN_STRENGTH,
  buildSharpenKernelMatrix,
  normalizePersistedSharpenStrength,
  supportsSvgSharpen,
} from './utils/sharpen'
import {
  DEFAULT_THEME,
  applyTheme,
  getThemeConfig,
  normalizeThemeId,
  type ThemeId,
} from './utils/theme'
import { fetchAuthStatus, type ServerConfig, type SubdirectoryEntry, type WebBridgeApi } from './api/web-bridge'
import type { UpdateStatus } from '../electron/updater'

const DEFAULT_SLIDESHOW_CONFIG: SlideshowConfig = {
  intervalMs: 4000,
  order: 'forward',
  loop: true,
  stopAtEnd: false,
  transition: 'crossfade',
  transitionMs: 400,
}

const EMPTY_TAGS: string[] = []

// Session rotation cap (design doc Part 2.2): FIFO-evict past this many
// paths. Mirrors the main-process constant in electron/updater.ts.
const MAX_SESSION_ROTATIONS = 1000

// The manual-check report electron/updater.ts emits for dev/unpackaged runs;
// the toast shows it verbatim instead of wrapping it in "Update check
// failed: …". Keep in sync with UNSUPPORTED_UPDATE_MESSAGE there.
const UNSUPPORTED_UPDATE_MESSAGE = 'Updates are only checked in installed builds'

// Printable characters that own a keyboard binding and must therefore NOT be
// swallowed by the Grid View typeahead (they toggle/activate instead of jumping
// to a matching filename).
const TYPEAHEAD_BINDING_KEYS = new Set(['g', 't', 'p', 's', 'i', 'f', 'c', '/'])

function normalizeGridDensity(raw: unknown): GridDensity {
  return raw === 'small' || raw === 'medium' || raw === 'large' ? raw : 'medium'
}

// LRU bound for the readExif result cache: enough to cover a browsing
// session without growing without limit.
const EXIF_CACHE_LIMIT = 64

// Hoisted per-item lowercase names for the filename filter: computed once per
// filtered-list identity and reused across every query and filter pass,
// instead of re-lowercasing every name on every keystroke. WeakMap so the
// cache dies with the list it belongs to.
const lowercasedNamesCache = new WeakMap<ImageItem[], string[]>()

function getLowercasedNames(images: ImageItem[]): string[] {
  let cached = lowercasedNamesCache.get(images)
  if (!cached) {
    cached = images.map((image) => image.name.toLowerCase())
    lowercasedNamesCache.set(images, cached)
  }
  return cached
}

function normalizeSavedSlideshowConfig(raw: unknown): SlideshowConfig {
  // Persisted config can be hand-edited nonsense — validate ranges and
  // the interval/transition invariant rather than trusting it.
  return normalizeSlideshowConfig({
    ...DEFAULT_SLIDESHOW_CONFIG,
    ...(typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}),
  })
}

function getTagSet(map: Map<string, Set<string>>, fileName: string): Set<string> | undefined {
  const exact = map.get(fileName)
  if (exact) {
    return exact
  }
  const dotIndex = fileName.lastIndexOf('.')
  if (dotIndex > 0) {
    return map.get(fileName.slice(0, dotIndex))
  }
  return undefined
}

function normalizeSidebarWidth(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(480, Math.max(220, Math.round(raw)))
    : 300
}

function normalizeRecentFolders(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 10)
    : []
}

function isFileDragEvent(event: { dataTransfer?: DataTransfer | null }): boolean {
  const types = event.dataTransfer?.types
  if (!types) {
    return true
  }
  return Array.from(types).includes('Files')
}

// Imperative handle CompareView exposes to App (contract: applyZoom /
// toggleSync / swap). Declared here structurally so App does not depend on
// CompareView's internal export names.
type CompareViewHandle = {
  applyZoom: (mode: 'fit' | 'actual' | 'in' | 'out') => void
  toggleSync: () => void
  swap: () => void
}

export default function App() {
  const api = window.pictureBrowserAPI as WebBridgeApi | undefined
  // Web mode (design doc §4.4): the bridge stamps data-runtime="web" on install
  // (src/main.tsx). Every web-only affordance below gates on this plus the
  // presence of the relevant bridge method, so Electron is 100% unchanged.
  const isWebMode = typeof document !== 'undefined' && document.documentElement.dataset.runtime === 'web'
  // Viewport posture (docs/MOBILE-SAFARI-DESIGN.md §3.1): matchMedia-backed and
  // false/false/false wherever matchMedia is unavailable, so Electron and the
  // happy-dom suite never activate a mobile branch by accident.
  const { isMobile, isTouch } = useViewport()
  const viewerStageRef = useRef<HTMLDivElement | null>(null)
  const viewerImageRef = useRef<HTMLImageElement | null>(null)
  const sidebarSearchRef = useRef<HTMLInputElement>(null)
  const gridSearchRef = useRef<HTMLInputElement>(null)
  const renderedWidthRef = useRef<number>(0)
  const lastLoadedPathRef = useRef<string | null>(null)
  // GridView reports its measured layout here through a stable callback; the
  // 2D keyboard reads columns/rowStep/viewportHeight from this ref so a layout
  // change never re-renders memo(GridView).
  const gridLayoutRef = useRef({ columns: 1, rowStep: 0, viewportHeight: 0 })
  const dragEnterCountRef = useRef(0)
  const appShellRef = useRef<HTMLDivElement | null>(null)
  const dropOverlayRef = useRef<HTMLDivElement | null>(null)
  const modeExitPillRef = useRef<HTMLButtonElement | null>(null)

  // --- Web-mode server state (design doc §4.2/§4.3) ------------------------
  // Server config (rootLabel, readOnly, capabilities) drives the breadcrumb
  // root chip, the read-only affordance hiding, and the download button.
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null)
  // Auth gate state: 'checking' while /api/auth/status is in flight, 'locked'
  // when a token is required and not yet answered, 'ready' otherwise.
  const [authState, setAuthState] = useState<'checking' | 'locked' | 'ready'>(isWebMode ? 'checking' : 'ready')
  // Server Folder Browser modal (web mode replaces the native Open dialog).
  const [isFolderBrowserOpen, setIsFolderBrowserOpen] = useState(false)
  const rootLabel = serverConfig?.rootLabel
  const readOnly = serverConfig?.readOnly ?? false
  // The directory hook stays gated until the auth probe resolves 'ready' —
  // 'checking' must not leak the load through (a token server would 401).
  const isAuthReady = authState === 'ready'

  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isPictureMode, setIsPictureMode] = useState(false)
  // 'loupe' = the full-screen Viewer; 'grid' = the virtualized contact sheet;
  // 'compare' = the side-by-side compare stage. Initialized to 'loupe' and then
  // set by the first folder/file load (see the onLoaded rule below): file
  // launch -> loupe, folder launch -> grid, same-folder reload -> preserve.
  const [viewMode, setViewMode] = useState<'loupe' | 'grid' | 'compare'>('loupe')
  // Compare mode tracks its two photos by PATH, not array index, so re-sorts,
  // metadata fills, watcher refreshes, and filtering never point a pane at the
  // wrong photo. compareActiveSide defaults to 'right' on entry.
  const [compareLeftPath, setCompareLeftPath] = useState<string | null>(null)
  const [compareRightPath, setCompareRightPath] = useState<string | null>(null)
  const [compareActiveSide, setCompareActiveSide] = useState<'left' | 'right'>('right')
  const [compareSynced, setCompareSynced] = useState(true)
  // The mode Compare was entered from; C/Esc return there.
  const returnViewModeRef = useRef<'loupe' | 'grid'>('loupe')
  const compareViewRef = useRef<CompareViewHandle | null>(null)
  // Latest-value mirror of viewMode for the referentially-stable callbacks
  // (the stage-tap gate, compare stepping) that must not re-create — and so
  // must not re-attach listeners — on a mode flip.
  const viewModeRef = useRef(viewMode)
  // Immersive chrome hide (§5.1): a single tap on the photo in touch Loupe
  // fades out the Toolbar, the viewer info bar, the zoom HUD, and the Mobile
  // ActionBar. Reset whenever Loupe, touch, or web mode goes away, or when a
  // modal opens over it.
  const [isMobileChromeHidden, setIsMobileChromeHidden] = useState(false)
  // Touch multi-select mode in Grid (§5.6): taps toggle selectedPaths instead
  // of opening the Loupe. Leaving Grid or tapping Done clears it.
  const [isTouchSelectMode, setIsTouchSelectMode] = useState(false)
  const [isHelpOpen, setIsHelpOpen] = useState(false)
  const [isExifOpen, setIsExifOpen] = usePersistedState<boolean>('pictureBrowser.exifOpen', false)
  const [isSharpened, setIsSharpened] = usePersistedState<boolean>('pictureBrowser.sharpen', false)
  // WebKit sharpen gate (design doc §2.2): the dynamic feConvolveMatrix filter
  // renders high-res photos solid black on Safari/iOS, so the whole sharpen
  // surface hides there. Every consumer reads effectiveSharpened, never
  // isSharpened, so a persisted pictureBrowser.sharpen=true can never apply
  // .viewer-image-sharpened on WebKit.
  const supportsSharpen = useMemo(() => supportsSvgSharpen(), [])
  const effectiveSharpened = supportsSharpen && isSharpened
  const [sharpenStrength, setSharpenStrength] = usePersistedState<number>(
    'pictureBrowser.sharpenStrength',
    DEFAULT_SHARPEN_STRENGTH,
    normalizePersistedSharpenStrength,
  )
  // Live-preview plumbing for the strength slider: dragging writes the kernel
  // straight onto the <feConvolveMatrix> through one coalesced rAF, so no
  // App/Viewer/Sidebar render happens per drag tick. The committed strength
  // still flows through React for mount and release updates.
  const sharpenMatrixRef = useRef<SVGFEConvolveMatrixElement | null>(null)
  const sharpenPreviewRafRef = useRef<number | null>(null)
  const pendingSharpenStrengthRef = useRef<number | null>(null)
  const [exifData, setExifData] = useState<ExifMetadata | null>(null)
  const [isExifLoading, setIsExifLoading] = useState(false)
  // LRU cache of readExif results per path: reopening the panel for an image
  // already read this session answers from the cache instead of another IPC
  // roundtrip.
  const exifCacheRef = useRef<Map<string, ExifMetadata | null>>(new Map())
  const [theme, setTheme] = usePersistedState<ThemeId>(
    'pictureBrowser.theme',
    DEFAULT_THEME,
    normalizeThemeId,
  )
  const [sidebarWidth, setSidebarWidth] = usePersistedState<number>(
    'pictureBrowser.sidebarWidth',
    300,
    normalizeSidebarWidth,
  )
  const [isSidebarCollapsed, setIsSidebarCollapsed] = usePersistedState<boolean>(
    'pictureBrowser.sidebarCollapsed',
    false,
  )
  const [recentFolders, setRecentFolders] = usePersistedState<string[]>(
    'pictureBrowser.recentFolders',
    [],
    normalizeRecentFolders,
  )
  const [toastMessage, setToastMessage] = useState('')
  const toastTimerRef = useRef<number>(0)
  // Grid View typeahead: the same 800 ms auto-clearing prefix badge the Sidebar
  // filmstrip uses, driven from the global key handler while the grid is open.
  const [gridTypeaheadText, setGridTypeaheadText] = useState('')
  const gridTypeaheadRef = useRef('')
  const gridTypeaheadTimerRef = useRef<number | null>(null)
  const [renameTarget, setRenameTarget] = useState<ImageItem | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; image: ImageItem } | null>(null)
  const [filenameQuery, setFilenameQuery] = useState('')
  // The input stays synchronous; the filter chain renders at low priority so
  // typing never blocks on the filtered-list recomputation.
  const deferredFilenameQuery = useDeferredValue(filenameQuery)
  const [sortField, setSortField] = usePersistedState<SortField>('pictureBrowser.sortField', 'name')
  const [sortDirection, setSortDirection] = usePersistedState<SortDirection>('pictureBrowser.sortDirection', 'asc')
  const [thumbnailSize, setThumbnailSize] = usePersistedState<{ width: number; height: number }>('pictureBrowser.thumbnailSize', { width: 96, height: 72 })
  const [gridDensity, setGridDensity] = usePersistedState<GridDensity>('pictureBrowser.gridDensity', 'medium', normalizeGridDensity)
  const [isSlideshowPlaying, setIsSlideshowPlaying] = useState(false)
  const [isSlideshowConfigOpen, setIsSlideshowConfigOpen] = useState(false)
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set())
  const [tagFilterMode, setTagFilterMode] = useState<TagFilterMode>('and')
  // Favorites-only filter (design doc §4.1): user intent like selectedTags and
  // filenameQuery — survives same-folder reloads, resets when a genuinely
  // different folder opens (see the onLoaded rule below).
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [isTagFilterOpen, setIsTagFilterOpen] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [anchorPath, setAnchorPath] = useState<string | null>(null)
  // Unified quick-tag editor: one control for the active photo and for
  // multi-selections. targets carries the names + header title so the editor
  // mounts exactly when open and never holds stale selection state.
  const [isTagEditorOpen, setIsTagEditorOpen] = useState(false)
  const [tagEditorTargets, setTagEditorTargets] = useState<{ names: string[]; title: string } | null>(null)
  const [isBatchTrashOpen, setIsBatchTrashOpen] = useState(false)
  const [isBatchRenameOpen, setIsBatchRenameOpen] = useState(false)
  const [renameSequenceLabel, setRenameSequenceLabel] = useState('')
  const [slideshowConfig, setSlideshowConfig] = usePersistedState<SlideshowConfig>(
    'slideshowConfig',
    DEFAULT_SLIDESHOW_CONFIG,
    normalizeSavedSlideshowConfig,
  )
  // Session-only view rotation per image path (design doc Part 2.2): a
  // non-destructive transform the Viewer applies — files on disk never move.
  const [rotations, setRotations] = useState<Map<string, RotationDegrees>>(() => new Map())
  // Latest-value mirror for the referentially-stable rotate handler: reading
  // the live rotation through this ref keeps handleRotate/handleMobileRotate
  // from being recreated (and busting memo(Viewer) / memo(MobileActionBar))
  // every time a photo's rotation changes.
  const rotationsRef = useRef(rotations)
  useEffect(() => {
    rotationsRef.current = rotations
  }, [rotations])
  // Update state machine mirror (design doc Part 3): the main process owns
  // the checks; the renderer only renders the pill and toasts from these.
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  const downloadToastVersionRef = useRef<string | null>(null)
  // The downloading status carries no manual flag, so the toast effect
  // remembers whether the check that produced it was a manual one.
  const manualCheckActiveRef = useRef(false)
  // The renderer only reads this preference and mirrors it to main; the
  // toggle itself lives in the Help menu (main process), so the setter is
  // intentionally unused here.
  const [autoCheckUpdates, setAutoCheckUpdates] = usePersistedState<boolean>('pictureBrowser.autoCheckUpdates', true)

  useEffect(() => {
    applyTheme(theme)
    const cfg = getThemeConfig(theme)
    void api?.setTitleBarTheme?.(cfg.titleBarColor, cfg.titleBarSymbolColor)
    // Safari chrome blends into the theme (§2.2): mirror titleBarColor into
    // the theme-color meta so the Dynamic Island and Home Indicator match all
    // three themes instead of staying pinned to the obsidian canvas. Created
    // on demand so the sync also works before index.html's tag is parsed.
    let meta = document.querySelector('meta[name="theme-color"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.setAttribute('name', 'theme-color')
      document.head.appendChild(meta)
    }
    meta.setAttribute('content', cfg.titleBarColor)
  }, [theme, api])

  // Web mode: pull the server config once so the breadcrumb root label, the
  // read-only affordances, and the download button have their inputs (§4.2).
  useEffect(() => {
    // Wait for auth: on a --token server the config call 401s until the
    // session cookie exists, and a swallowed 401 would leave rootLabel and
    // readOnly stuck at their defaults forever.
    if (!isWebMode || !isAuthReady) {
      return
    }
    let cancelled = false
    void api?.getServerConfig?.()
      .then((config) => {
        if (!cancelled) setServerConfig(config)
      })
      .catch(() => {
        // Config unavailable: the defaults (no root label, writable) hold.
      })
    return () => {
      cancelled = true
    }
  }, [isWebMode, isAuthReady, api])

  // Web mode auth gate (§4.3): the initial folder load stays gated until the
  // server reports authenticated (or no token is required), so a
  // token-protected server never flashes a 401 error banner before unlock.
  useEffect(() => {
    if (!isWebMode) {
      return
    }
    let cancelled = false
    void fetchAuthStatus()
      .then((status) => {
        if (cancelled) return
        setAuthState(status.authRequired && !status.authenticated ? 'locked' : 'ready')
      })
      .catch(() => {
        // Status unreadable: assume ready rather than stranding on the gate.
        if (!cancelled) setAuthState('ready')
      })
    return () => {
      cancelled = true
    }
  }, [isWebMode])

  const showToast = useCallback((message: string) => {
    setToastMessage(message)
    window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMessage(''), 2200)
  }, [])

  const {
    directoryPath,
    loadedDirectoryPath,
    setDirectoryPath,
    images,
    selectedIndex,
    setSelectedIndex,
    tagIndex,
    setTagIndex,
    isLoading,
    contentStale,
    metadataStreaming,
    error,
    setError,
    loadDirectory,
    browseDirectory,
    openImageFile,
    cancelLoad,
  } = useDirectory({
    // Auth gate (§4.3): the directory hook stays inert — no load, no error —
    // until the unlock screen is answered in web mode.
    api: isAuthReady ? api : undefined,
    ready: isAuthReady,
    onError: (message) => showToast(message),
    // Tag and filename filters are user intent: they survive refreshes of the
    // same folder (refreshing to pick up new files must not silently drop the
    // filter) but reset when a genuinely different folder opens.
    onLoaded: (loadedPath, info) => {
      if (loadedPath !== lastLoadedPathRef.current) {
        setSelectedTags(new Set())
        setFilenameQuery('')
        setFavoritesOnly(false)
      }
      lastLoadedPathRef.current = loadedPath
      setRecentFolders((prev) => {
        if (prev[0] === loadedPath) {
          return prev
        }
        return [loadedPath, ...prev.filter((item) => item !== loadedPath)].slice(0, 10)
      })
      // Smart startup / navigation rule (design doc Part 3.1): a load triggered
      // by opening a specific file lands in Loupe; a genuinely different folder
      // lands in Grid; a same-folder reload (watcher, refresh, rename, trash)
      // preserves whatever mode the user is in.
      if (info.hasPreferredFile) {
        setViewMode('loupe')
      } else if (!info.isSameFolder) {
        setViewMode('grid')
        // Mobile web landing (§3.2): a folder launch on a phone/folded Duo
        // starts in Grid with the sidebar collapsed — the 280px drawer would
        // otherwise swallow most of the folded cover screen. Desktop Electron
        // and wide browsers keep their exact existing defaults.
        if (isWebMode && isMobile) {
          setIsSidebarCollapsed(true)
        }
      }
    },
  })

  useEffect(() => {
    void api?.setRecentFolders?.(recentFolders)
  }, [api, recentFolders])

  useEffect(() => api?.onOpenRecentFolder?.((folderPath) => {
    void loadDirectory(folderPath)
  }), [api, loadDirectory])

  // --- Inline subfolder navigation (design doc §4.1) ------------------------
  // subfolders and parentFolder live completely apart from images/filteredImages:
  // the photo pipeline (selection, Loupe, Compare, Slideshow, filters, the
  // "N images" count, GridView virtualization) never sees them. Every
  // loadedDirectoryPath change refetches the children with stale-response
  // cancellation; the folder switch clears the previous folder's entries
  // immediately so stale children never flash inside the new folder. An
  // unavailable or failing list resets to []/null.
  const [subfolders, setSubfolders] = useState<SubdirectoryEntry[]>([])
  const [parentFolder, setParentFolder] = useState<string | null>(null)

  useEffect(() => {
    setSubfolders([])
    setParentFolder(null)
    if (!isAuthReady || !loadedDirectoryPath) {
      return
    }
    const listSubdirectories = api?.listSubdirectories
    if (!listSubdirectories) {
      return
    }
    let cancelled = false
    void listSubdirectories(loadedDirectoryPath)
      .then((result) => {
        if (cancelled) return
        setSubfolders(result.dirs)
        setParentFolder(result.parent)
      })
      .catch(() => {
        if (cancelled) return
        setSubfolders([])
        setParentFolder(null)
      })
    return () => {
      cancelled = true
    }
  }, [isAuthReady, loadedDirectoryPath, api])

  useEffect(() => {
    return () => window.clearTimeout(toastTimerRef.current)
  }, [])

  useEffect(() => {
    return () => {
      if (gridTypeaheadTimerRef.current !== null) {
        window.clearTimeout(gridTypeaheadTimerRef.current)
      }
    }
  }, [])

  // The drop overlay is always mounted and shown/hidden by direct DOM write:
  // dragenter/dragleave fire per element boundary during a drag, and a root
  // state per flip re-rendered the whole tree for one overlay.
  const setDropOverlayVisible = useCallback((visible: boolean) => {
    const overlay = dropOverlayRef.current
    if (overlay) {
      overlay.style.display = visible ? '' : 'none'
    }
  }, [])

  useEffect(() => {
    void api?.isFullscreen().then(setIsFullscreen)
  }, [api])

  // Web mode (§6): the browser exits fullscreen natively on Esc without our
  // handler firing, so mirror the Fullscreen API state back into React on every
  // fullscreenchange — the F-key UI never drifts out of sync.
  useEffect(() => {
    if (!isWebMode) {
      return
    }
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [isWebMode])

  const selectedImage = images[selectedIndex] ?? null
  const selectedPath = selectedImage?.path ?? null

  // Design doc 2.2: rotation is derived per selected image; rotating back to
  // 0 deletes the entry so the map never accumulates dead keys.
  const rotation: RotationDegrees = selectedImage ? rotations.get(selectedImage.path) ?? 0 : 0

  // Mobile Loupe gate (§5.1/§5.2): web + touch + Loupe is the only surface
  // that gets the immersive tap, the compact info bar, and the action bar.
  const isMobileTouchLoupe = isWebMode && isTouch && viewMode === 'loupe'
  // iPhone Safari has no Element.requestFullscreen() on a <div> (§6), so the
  // Toolbar's Fullscreen button would be a dead button there — hide it.
  const supportsWebFullscreen =
    typeof document !== 'undefined' &&
    typeof document.documentElement.requestFullscreen === 'function'

  // Immersive chrome tap (§5.1): useViewerTransform owns the 260 ms
  // single-tap timer, the drag/pinch cancellation, and the interactive-target
  // exclusion; App only flips the flag. Gated on the live viewModeRef so the
  // callback never re-creates — and never re-attaches the hook's listeners —
  // across a view-mode flip.
  const handleStageTap = useCallback(() => {
    if (!isWebMode || !isTouch) return
    if (viewModeRef.current !== 'loupe') return
    setIsMobileChromeHidden((prev) => !prev)
  }, [isWebMode, isTouch])

  const applyRotationToPath = useCallback((path: string, next: RotationDegrees) => {
    // Ref-driven computation: build the next map from the LIVE mirror ref and
    // commit it synchronously, so two rapid handleRotate calls in the same
    // tick each read the previous step's result and advance 180° instead of
    // both reading a stale rotationsRef and dropping the second 90° step.
    const nextMap = new Map(rotationsRef.current)
    if (next === 0) {
      nextMap.delete(path)
    } else {
      nextMap.set(path, next)
    }
    // FIFO bound: evict the oldest entry once the cap is exceeded.
    while (nextMap.size > MAX_SESSION_ROTATIONS) {
      const oldest = nextMap.keys().next().value
      if (oldest === undefined) {
        break
      }
      nextMap.delete(oldest)
    }
    rotationsRef.current = nextMap
    setRotations(nextMap)
  }, [])

  const handleRotate = useCallback((direction: 'cw' | 'ccw', path?: string) => {
    const targetPath = path ?? selectedImage?.path
    if (!targetPath) {
      return
    }
    // Read the live rotation through the mirror ref instead of closing over
    // `rotations`: rotating one photo must not recreate this handler.
    const current = rotationsRef.current.get(targetPath) ?? 0
    const next = direction === 'cw' ? rotateClockwise(current) : rotateCounterClockwise(current)
    applyRotationToPath(targetPath, next)
    // Immersive modes hide the toolbar and info bar: confirm with a toast.
    if (isFullscreen || isPictureMode) {
      showToast(next === 0 ? 'Rotation reset' : `Rotated ${next}°`)
    }
  }, [selectedImage, applyRotationToPath, isFullscreen, isPictureMode, showToast])

  useEffect(() => {
    if (!isExifOpen || !selectedPath) {
      setIsExifLoading(false)
      if (!selectedPath) {
        setExifData(null)
      }
      return
    }
    const readExif = api?.readExif
    if (!readExif) {
      setExifData(null)
      setIsExifLoading(false)
      return
    }
    // Phase A skeletons carry metadataPending: their size/modifiedTime are
    // placeholders, so the cache key would be path|0|0 and the read would
    // repeat the moment Phase B hydrates the real stats. Show the loading
    // state and wait for the batch instead.
    if (selectedImage?.metadataPending === true) {
      setIsExifLoading(true)
      setExifData(null)
      return
    }
    const exifCache = exifCacheRef.current
    // Key on content identity, not just the path: an external edit (watcher
    // pickup) or an overwrite at the same path must invalidate the cached EXIF
    // instead of serving stale metadata for the rest of the session.
    const exifCacheKey = `${selectedPath}|${selectedImage?.modifiedTime ?? 0}|${selectedImage?.size ?? 0}`
    const cached = exifCache.get(exifCacheKey)
    if (cached !== undefined) {
      // LRU touch: re-insert to mark recency.
      exifCache.delete(exifCacheKey)
      exifCache.set(exifCacheKey, cached)
      setExifData(cached)
      setIsExifLoading(false)
      return
    }
    let cancelled = false
    setIsExifLoading(true)
    setExifData(null)
    void readExif(selectedPath)
      .then((result) => {
        if (!cancelled) {
          exifCache.set(exifCacheKey, result ?? null)
          if (exifCache.size > EXIF_CACHE_LIMIT) {
            const oldest = exifCache.keys().next().value
            if (oldest !== undefined) {
              exifCache.delete(oldest)
            }
          }
          setExifData(result)
          setIsExifLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExifData(null)
          setIsExifLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [api, isExifOpen, selectedPath, selectedImage?.modifiedTime, selectedImage?.size, selectedImage?.metadataPending])

  const sortOrderCacheRef = useRef<SortedOrderCache | null>(null)
  const sortedImages = useMemo(() => {
    // The cache covers every sort field: a metadata batch that does not move
    // the sort field's keys reuses the cached order instead of re-sorting
    // O(N log N) per batch.
    const reused = reuseCachedSortOrder(sortOrderCacheRef.current, images, sortField, sortDirection)
    if (reused) {
      return reused
    }
    const sorted = sortImages(images, sortField, sortDirection)
    sortOrderCacheRef.current = buildSortedOrderCache(sorted, sortField, sortDirection)
    return sorted
  }, [images, sortField, sortDirection])

  const tagSetByKey = useMemo(() => {
    if (!tagIndex) {
      return null
    }
    const map = new Map<string, Set<string>>()
    for (const [key, entry] of Object.entries(tagIndex.images)) {
      map.set(key, new Set(entry.tags))
    }
    return map
  }, [tagIndex])

  // Live per-tag counts for the TagFilter rows, computed against the loaded
  // folder: memoized on the images list and the tag map, so zoom, pan,
  // sharpen, and navigation never recompute it.
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!tagSetByKey) {
      return counts
    }
    for (const image of images) {
      const tagSet = getTagSet(tagSetByKey, image.name)
      if (!tagSet) {
        continue
      }
      for (const tag of tagSet) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    return counts
  }, [images, tagSetByKey])

  const favoriteNames = useMemo(() => {
    const names = new Set<string>()
    if (!tagIndex) {
      return names
    }
    for (const image of images) {
      if (isImageFavorite(tagIndex.images, image.name)) {
        names.add(image.name)
      }
    }
    return names
  }, [images, tagIndex])

  // Live folder favorites stats (design doc §4.1): favoriteCount drives the
  // Toolbar Star filter badge, favoriteNames drives the Sidebar/GridView star
  // badges. Both derive from [images, tagIndex] only — zoom, pan, sharpen, and
  // navigation never recompute them. The count is the set size, not a second
  // pass over the images.
  const favoriteCount = useMemo(() => favoriteNames.size, [favoriteNames])

  // Truthful "does this folder have tags" signal (design doc §4.1): the
  // Toolbar's Tag Filter button and the Shift+T toast must not claim tags just
  // because _tags.json exists — starring one photo in an untagged folder
  // creates the file with zero tags, and an empty filter icon would be a lie.
  const hasAnyTags = useMemo(() => {
    if (!tagIndex) {
      return false
    }
    if (tagIndex.curatedTags !== undefined && tagIndex.curatedTags.length > 0) {
      return true
    }
    // Short-circuit scan instead of allocating a flattened array + Set: the
    // first tagged entry answers the question.
    for (const entry of Object.values(tagIndex.images)) {
      if (entry.tags.length > 0) {
        return true
      }
    }
    return false
  }, [tagIndex])

  const filteredImages = useMemo(() => {
    const normalizedFilenameQuery = deferredFilenameQuery.trim().toLowerCase()
    const isUntaggedMode = tagFilterMode === 'untagged'
    const hasTagFilter = Boolean(tagSetByKey && selectedTags.size > 0)

    if (!normalizedFilenameQuery && !hasTagFilter && !isUntaggedMode && !favoritesOnly) {
      return sortedImages
    }

    const selectedTagsArray = hasTagFilter ? Array.from(selectedTags) : []
    const lowercasedNames = normalizedFilenameQuery ? getLowercasedNames(sortedImages) : null

    return sortedImages.filter((image, index) => {
      // favoritesOnly applies orthogonally alongside every other filter (doc
      // §4.1): starred-but-untagged photos carry entry.tags = [], so
      // favoritesOnly + Untagged cleanly surfaces starred winners that have
      // not been tagged yet.
      // O(1) lookup against the already-computed favoriteNames set instead of
      // a per-image tag-entry probe.
      if (favoritesOnly && !favoriteNames.has(image.name)) {
        return false
      }

      if (normalizedFilenameQuery && lowercasedNames && !lowercasedNames[index].includes(normalizedFilenameQuery)) {
        return false
      }

      if (isUntaggedMode) {
        const tagSet = tagSetByKey ? getTagSet(tagSetByKey, image.name) : undefined
        return !tagSet || tagSet.size === 0
      }

      if (!hasTagFilter || !tagSetByKey) {
        return true
      }

      const tagSet = getTagSet(tagSetByKey, image.name)

      if (!tagSet) {
        return false
      }

      if (tagFilterMode === 'and') {
        return selectedTagsArray.every((tag) => tagSet.has(tag))
      }
      return selectedTagsArray.some((tag) => tagSet.has(tag))
    })
  }, [sortedImages, tagSetByKey, selectedTags, tagFilterMode, deferredFilenameQuery, favoritesOnly, favoriteNames])

  const {
    selectFilteredIndex,
    goToPreviousImage,
    goToNextImage,
    directionRef: navigationDirectionRef,
    imagesIndexByPath,
    filteredIndexByPath,
  } = useImageNavigation(images, filteredImages, setSelectedIndex, selectedIndex)

  const displaySelectedIndex = useMemo(
    // O(1) path-map lookup instead of a findIndex scan over the filtered list.
    () => (selectedImage ? filteredIndexByPath.get(selectedImage.path) ?? 0 : 0),
    [filteredIndexByPath, selectedImage],
  )

  // Compare mode: derive the pane indices and images from the filtered list by
  // path (design doc §2.2).
  const compareLeftIndex = useMemo(
    () => (compareLeftPath ? filteredIndexByPath.get(compareLeftPath) ?? -1 : -1),
    [filteredIndexByPath, compareLeftPath],
  )
  const compareRightIndex = useMemo(
    () => (compareRightPath ? filteredIndexByPath.get(compareRightPath) ?? -1 : -1),
    [filteredIndexByPath, compareRightPath],
  )
  const compareLeftImage = compareLeftIndex >= 0 ? filteredImages[compareLeftIndex] : null
  const compareRightImage = compareRightIndex >= 0 ? filteredImages[compareRightIndex] : null

  // Last-known-good pane indices: when a pane's path vanishes from the filtered
  // list its derived index drops to -1, but resolveComparePairAfterRemoval
  // needs the removed image's previous index to pick the nearest survivor.
  const compareLeftIndexRef = useRef(0)
  const compareRightIndexRef = useRef(1)
  useEffect(() => {
    if (compareLeftIndex >= 0) compareLeftIndexRef.current = compareLeftIndex
    if (compareRightIndex >= 0) compareRightIndexRef.current = compareRightIndex
  })

  // Keep selectedIndex on the ACTIVE pane's photo while in Compare (design doc
  // §2.2): this wires the window title, the EXIF drawer (I), T, Ctrl+C, F2,
  // and the clean-exit selection automatically.
  useEffect(() => {
    if (viewMode !== 'compare') return
    const activePath = compareActiveSide === 'left' ? compareLeftPath : compareRightPath
    if (!activePath) return
    // O(1) path-map lookup instead of a findIndex scan over the master list.
    const absoluteIndex = imagesIndexByPath.get(activePath) ?? -1
    if (absoluteIndex >= 0 && absoluteIndex !== selectedIndex) {
      setSelectedIndex(absoluteIndex)
    }
  }, [viewMode, compareActiveSide, compareLeftPath, compareRightPath, imagesIndexByPath, selectedIndex, setSelectedIndex])

  // Reconciliation (design doc §2.3): a filter/watcher change while in Compare.
  // Fewer than two images left exits cleanly; one pane's path gone is replaced
  // by the nearest distinct survivor.
  useEffect(() => {
    if (viewMode !== 'compare') return
    if (filteredImages.length < 2) {
      setViewMode(returnViewModeRef.current)
      return
    }
    // O(1) path-map membership instead of a full scan per pane.
    const leftMissing = compareLeftPath !== null && !filteredIndexByPath.has(compareLeftPath)
    const rightMissing = compareRightPath !== null && !filteredIndexByPath.has(compareRightPath)
    if (!leftMissing && !rightMissing) return
    const preferredSide: CompareSide = leftMissing ? 'left' : 'right'
    const previousIndex = leftMissing ? compareLeftIndexRef.current : compareRightIndexRef.current
    const resolved = resolveComparePairAfterRemoval(
      filteredImages.map((img) => img.path),
      compareLeftPath,
      compareRightPath,
      preferredSide,
      previousIndex,
    )
    if (!resolved) {
      setViewMode(returnViewModeRef.current)
      return
    }
    setCompareLeftPath(resolved.leftPath)
    setCompareRightPath(resolved.rightPath)
  }, [viewMode, filteredImages, filteredIndexByPath, compareLeftPath, compareRightPath, returnViewModeRef])

  // When the selection falls outside the filtered list — because a filter
  // excluded it, or because the list came back after a filter was relaxed —
  // restore the first displayed image so the sidebar and viewer agree. One
  // effect covers both directions: a stranded selection (no match) and a
  // selection that never matched. Restoring filteredImages[0] (not raw
  // images[0]) keeps the correct image under non-default sort orders, and the
  // deferred-query race resolves itself: the stale-query render sees an empty
  // list and leaves the selection alone, then the restored list re-selects.
  useEffect(() => {
    if (images.length === 0) return
    if (selectedImage && filteredImages.some((img) => img.path === selectedImage.path)) return
    const firstDisplayed = filteredImages[0]
    const nextIndex = firstDisplayed
      ? images.findIndex((img) => img.path === firstDisplayed.path)
      : -1
    if (nextIndex !== selectedIndex) {
      setSelectedIndex(nextIndex)
    }
  }, [filteredImages, selectedImage, images, selectedIndex, setSelectedIndex])

  const { naturalImageSize, isImageLoading, imageLoadError, onImageLoad, onImageError } = useImageLoader({
    selectedImage,
    renderedWidthRef,
  })

  const {
    fitMode,
    customZoomPercent,
    picturePan,
    changeFitMode,
    setCustomZoomPercent,
    zoomIn,
    zoomOut,
    onDoubleClick,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
  } = useViewerTransform({
    isPictureMode,
    naturalImageSize,
    // Live session rotation: the hook's drag/wheel-pan transform writes read
    // it through rotationRef, so a rotated photo no longer snaps back to 0
    // mid-gesture, and pan/zoom bounds measure the rotated box.
    rotation,
    // The native wheel listener rebinds whenever the stage mounts — returning
    // from Grid/Compare to Loupe on the same image must re-attach it.
    isStageMounted: viewMode === 'loupe',
    selectedPath: selectedImage?.path ?? null,
    selectedIndex,
    viewerStageRef,
    viewerImageRef,
    renderedWidthRef,
    onNavigateNext: goToNextImage,
    onNavigatePrev: goToPreviousImage,
    onStageTap: handleStageTap,
  })

  // Neighbor warming needs the fit/zoom state above — prefetching the wrong
  // URL variant (preview when the viewer will display the original) is a
  // guaranteed memory-cache miss.
  useNeighborPrefetch(
    filteredImages,
    displaySelectedIndex,
    fitMode,
    customZoomPercent,
    viewerStageRef,
    loadedDirectoryPath,
    // Grid View unmounts the Viewer, so prefetching display-size neighbours
    // and Compare unmount the Viewer, so prefetching display-size neighbours
    // would be wasted work while they are on screen.
    viewMode === 'loupe',
  )

  const positionText = filteredImages.length > 0
    ? `${displaySelectedIndex + 1} / ${filteredImages.length}`
    : undefined

  const statusText = useMemo(() => {
    if (filteredImages.length === 0) {
      // Distinguish the lies from the truth: filters excluding everything is
      // not "nothing loaded".
      if (images.length > 0) {
        return 'No images match the active filters'
      }
      return 'No images loaded'
    }

    return `${displaySelectedIndex + 1} / ${filteredImages.length}`
  }, [filteredImages.length, displaySelectedIndex, images.length])

  const emptyStateReason = useMemo(() => {
    if (images.length > 0 && filteredImages.length === 0) {
      return 'filtered-empty' as const
    }
    // Loading is its own state: showing the cold-start "open a folder" copy
    // for the duration of a load is a lie — the user just opened one.
    if (images.length === 0 && isLoading) {
      return 'loading' as const
    }
    if (images.length === 0 && loadedDirectoryPath) {
      return 'folder-empty' as const
    }
    return 'no-folder' as const
  }, [images.length, filteredImages.length, loadedDirectoryPath, isLoading])

  useSlideshow({
    isPlaying: isSlideshowPlaying,
    config: slideshowConfig,
    imageCount: filteredImages.length,
    currentIndex: displaySelectedIndex,
    onNavigate: selectFilteredIndex,
    onStop: () => setIsSlideshowPlaying(false),
  })

  usePreviewWarmer(filteredImages, displaySelectedIndex, metadataStreaming, viewMode === 'loupe')

  const directoryPathRef = useRef(directoryPath)
  const selectedImagePathRef = useRef(selectedImage?.path)
  useEffect(() => {
    directoryPathRef.current = directoryPath
    selectedImagePathRef.current = selectedImage?.path
  })

  const handleOpen = useCallback(() => {
    void loadDirectory()
  }, [loadDirectory])

  const handleBrowse = useCallback(() => {
    // Web mode replaces the native Open dialog with the Folder Browser modal
    // (design doc §4.3); Electron keeps the native picker.
    if (isWebMode && api?.listSubdirectories) {
      setIsFolderBrowserOpen(true)
      return
    }
    void browseDirectory()
  }, [isWebMode, api, browseDirectory])

  const handleFolderBrowserOpen = useCallback((path: string) => {
    setIsFolderBrowserOpen(false)
    void loadDirectory(path)
  }, [loadDirectory])

  const handleDownloadOriginal = useCallback((image: ImageItem) => {
    // The server answers &download=1 with Content-Disposition: attachment; the
    // download attribute is belt-and-suspenders for same-origin navigation.
    const anchor = document.createElement('a')
    anchor.href = getDownloadOriginalUrl(image.path)
    anchor.download = image.name
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  }, [])

  const handleOpenPicture = useCallback(() => {
    void openImageFile()
  }, [openImageFile])

  const handleRefresh = useCallback(() => {
    void loadDirectory(directoryPathRef.current, selectedImagePathRef.current)
  }, [loadDirectory])

  const handleOpenRecentFolder = useCallback((folderPath: string) => {
    void loadDirectory(folderPath)
  }, [loadDirectory])

  // Grid View subfolder drill-in (§4.2): a pill/card tap loads that folder
  // through the same path as the breadcrumb and recent-folders navigation.
  const handleNavigateToSubfolder = useCallback((path: string) => {
    void loadDirectory(path)
  }, [loadDirectory])

  const handleCopyImage = useCallback(async (image: ImageItem) => {
    const ok = await api?.copyImageToClipboard?.(image.path)
    showToast(ok ? 'Copied image to clipboard' : 'Could not copy image')
  }, [api, showToast])

  const handleCopyPath = useCallback(async (image: ImageItem) => {
    const ok = await api?.copyFilePath?.(image.path)
    if (ok) {
      showToast('Copied file path')
    }
  }, [api, showToast])

  const handleRevealInExplorer = useCallback((image: ImageItem) => {
    void api?.revealInExplorer?.(image.path)
  }, [api])

  const handleStartFileDrag = useCallback((filePath: string) => {
    // Stamp the drag with the file's stats when it is on screen, so the drop
    // target can validate without re-statting (O(1) path-map lookup).
    const idx = imagesIndexByPathRef.current.get(filePath)
    const image = idx !== undefined ? imagesListRef.current[idx] : undefined
    api?.startFileDrag?.(filePath, image ? { mtime: image.modifiedTime, size: image.size } : undefined)
  }, [api])

  const handleSidebarItemDragStart = useCallback((image: ImageItem) => {
    api?.startFileDrag?.(image.path, { mtime: image.modifiedTime, size: image.size })
  }, [api])

  // Grid View drill-down: double-click (or Enter) on a tile opens that photo in
  // the Loupe. The tile index is into filteredImages; the Viewer's selection is
  // the absolute index into images, so translate before switching mode.
  const handleOpenImageFromGrid = useCallback(
    (index: number) => {
      const image = filteredImagesRef.current[index]
      if (!image) return
      // O(1) path-map lookup instead of a findIndex scan over the master list.
      const absoluteIndex = imagesIndexByPathRef.current.get(image.path) ?? -1
      if (absoluteIndex >= 0) setSelectedIndex(absoluteIndex)
      setViewMode('loupe')
    },
    [setSelectedIndex],
  )

  const handleGridDensityChange = useCallback(
    (density: GridDensity) => {
      setGridDensity(density)
    },
    [setGridDensity],
  )

  // Stable layout sink: writes the measured geometry into a ref so
  // memo(GridView) never re-renders on it and the 2D keyboard can read it.
  const handleLayoutChange = useCallback(
    (layout: { columns: number; rowStep: number; viewportHeight: number }) => {
      gridLayoutRef.current = layout
    },
    [],
  )

  const handleToggleViewMode = useCallback(() => {
    setViewMode((current) => (current === 'grid' ? 'loupe' : 'grid'))
  }, [])

  // ---- Compare mode (design doc §2.3 / §6) ------------------------------
  // Enter: C, the Toolbar compare button, or the Batch Bar Compare button.
  // Two+ selected images seed Left/Right from the selection; otherwise the
  // active image and its neighbour (previous when the active is last).
  const handleEnterCompare = useCallback((leftPath?: string, rightPath?: string) => {
    const list = filteredImagesRef.current
    if (list.length < 2) {
      showToast('Need at least 2 images to compare')
      return
    }
    const selected = selectedImagesRef.current
    let left: string
    let right: string
    if (leftPath && rightPath) {
      left = leftPath
      right = rightPath
    } else if (selected.length >= 2) {
      left = selected[0].path
      right = selected[1].path
    } else {
      const activePath = imagesListRef.current[selectedIndexRef.current]?.path
      const activeIndex = activePath ? filteredIndexByPathRef.current.get(activePath) ?? 0 : 0
      const active = list[activeIndex]
      if (!active) return
      left = active.path
      const nextIndex = activeIndex + 1 < list.length ? activeIndex + 1 : activeIndex - 1
      right = list[nextIndex].path
    }
    setCompareLeftPath(left)
    setCompareRightPath(right)
    setCompareActiveSide('right')
    setCompareSynced(true)
    // Collapse the multi-selection to the active (right) pane.
    setSelectedPaths(new Set([right]))
    setAnchorPath(right)
    const rightAbsolute = imagesIndexByPathRef.current.get(right) ?? -1
    if (rightAbsolute >= 0) setSelectedIndex(rightAbsolute)
    if (viewModeRef.current !== 'compare') {
      returnViewModeRef.current = viewModeRef.current
    }
    setViewMode('compare')
  }, [setSelectedIndex, showToast])

  const handleExitCompare = useCallback((targetMode?: 'loupe' | 'grid') => {
    // selectedIndex already tracks the active pane, so the exit lands on it.
    setViewMode(targetMode ?? returnViewModeRef.current)
  }, [])

  const handleToggleCompare = useCallback(() => {
    if (viewModeRef.current === 'compare') {
      handleExitCompare()
    } else {
      handleEnterCompare()
    }
  }, [handleEnterCompare, handleExitCompare])

  const handleBatchCompare = useCallback(() => {
    handleEnterCompare()
  }, [handleEnterCompare])

  const handleFocusCompareSide = useCallback((side: 'left' | 'right') => {
    setCompareActiveSide(side)
  }, [])

  // Swap the two pane paths. App owns the paths, so this flips them directly;
  // CompareView's header Swap button and the X key both funnel here (its
  // imperative swap() simply calls this back through onSwap).
  const handleCompareSwap = useCallback(() => {
    const left = compareLeftPathRef.current
    const right = compareRightPathRef.current
    setCompareLeftPath(right)
    setCompareRightPath(left)
  }, [])

  const handleToggleCompareSync = useCallback(() => {
    // The toast used to fire inside the state updater, which can double-fire
    // under StrictMode replays. Compute the next value outside and toast once.
    const next = !compareSynced
    setCompareSynced(next)
    showToast(next ? 'Zoom & pan synced' : 'Zoom & pan independent')
  }, [compareSynced, showToast])

  const handleComparePaneContextMenu = useCallback((image: ImageItem, event: ReactMouseEvent<Element>) => {
    event.preventDefault()
    setContextMenu({ x: event.clientX, y: event.clientY, image })
  }, [])

  const handleCloseExif = useCallback(() => {
    setIsExifOpen(false)
  }, [setIsExifOpen])

  // Step the ACTIVE pane by delta, skipping the opposite pane's image. Ref-
  // backed and useCallback-wrapped so the touch Compare bar's Prev/Next step
  // buttons (§5.4) and the ←/→ keys both drive one stable handler.
  const stepComparePane = useCallback((delta: 1 | -1) => {
    const list = filteredImagesRef.current
    if (list.length < 2) return
    const side = compareActiveSideRef.current
    const currentIndex = side === 'left' ? compareLeftIndexRef.current : compareRightIndexRef.current
    const otherIndex = side === 'left' ? compareRightIndexRef.current : compareLeftIndexRef.current
    if (currentIndex < 0) return
    const nextIndex = stepCompareIndex(currentIndex, otherIndex, list.length, delta)
    if (nextIndex === currentIndex) return
    const nextImage = list[nextIndex]
    if (!nextImage) return
    if (side === 'left') setCompareLeftPath(nextImage.path)
    else setCompareRightPath(nextImage.path)
  }, [])

  // Trash the ACTIVE pane's image, advance that pane to the next surviving
  // distinct image (previous when at the end), and reload the folder — the
  // same-folder reload preserves 'compare'. Fewer than two images left is
  // handled by the reconciliation effect, which exits Compare cleanly.
  const handleTrashCompareImage = useCallback(async (image: ImageItem) => {
    const list = filteredImagesRef.current
    // Resolve the pane from the image's own path: the context menu can trash
    // either pane, and the active side alone would advance the wrong one.
    const side = image.path === compareLeftPathRef.current ? 'left' : 'right'
    const oppositePath = side === 'left' ? compareRightPathRef.current : compareLeftPathRef.current
    const idx = list.findIndex((item) => item.path === image.path)
    let nextPath: string | undefined
    for (let i = idx + 1; i < list.length; i += 1) {
      if (list[i].path !== oppositePath) {
        nextPath = list[i].path
        break
      }
    }
    if (!nextPath) {
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (list[i].path !== oppositePath) {
          nextPath = list[i].path
          break
        }
      }
    }
    const result = await api?.trashFile?.(image.path)
    if (!result?.ok) {
      setError(result?.message ?? 'Could not move file to Trash.')
      return
    }
    showToast(`Moved ${image.name} to Trash`)
    if (nextPath) {
      if (side === 'left') setCompareLeftPath(nextPath)
      else setCompareRightPath(nextPath)
    }
    if (loadedDirectoryPath) {
      void loadDirectory(loadedDirectoryPath, nextPath)
    }
  }, [api, loadedDirectoryPath, loadDirectory, setError, showToast])

  const handleRenameSubmit = useCallback(async (nextName: string): Promise<string | null> => {
    if (!renameTarget) return null
    const result = await api?.renameFile?.(renameTarget.path, nextName)
    if (!result) return 'Desktop bridge is unavailable.'
    if (!result.ok) return result.message
    showToast(`Renamed to ${result.newName}`)
    // In Compare, keep the renamed photo in its pane: repoint the pane path
    // before the reload so the same-folder rescan finds it under the new name.
    if (viewModeRef.current === 'compare') {
      if (compareLeftPathRef.current === renameTarget.path) {
        setCompareLeftPath(result.newPath)
      } else if (compareRightPathRef.current === renameTarget.path) {
        setCompareRightPath(result.newPath)
      }
    }
    if (loadedDirectoryPath) {
      void loadDirectory(loadedDirectoryPath, result.newPath)
    }
    return null
  }, [api, loadedDirectoryPath, loadDirectory, renameTarget, showToast])

  const handleTrashImage = useCallback(async (image: ImageItem) => {
    const idx = filteredImages.findIndex((item) => item.path === image.path)
    const nextPreferredPath = idx >= 0
      ? (filteredImages[idx + 1]?.path ?? filteredImages[idx - 1]?.path)
      : undefined
    const result = await api?.trashFile?.(image.path)
    if (!result?.ok) {
      setError(result?.message ?? 'Could not move file to Trash.')
      return
    }
    showToast(`Moved ${image.name} to Trash`)
    if (loadedDirectoryPath) {
      void loadDirectory(loadedDirectoryPath, nextPreferredPath)
    }
  }, [api, filteredImages, loadedDirectoryPath, loadDirectory, setError, showToast])

  // Multi-select: Ctrl/Cmd-click toggles, Shift-click ranges from the anchor,
  // plain click collapses to a single selection. Navigation anywhere else
  // collapses the set back to the viewed image (effect below).
  // Latest-value refs keep the callback referentially stable across metadata
  // streaming batches, preserving the memoized filmstrip items.
  const filteredImagesRef = useRef(filteredImages)
  const imagesListRef = useRef(images)
  const anchorPathRef = useRef(anchorPath)
  const selectedPathsRef = useRef(selectedPaths)
  const selectedIndexRef = useRef(selectedIndex)
  const selectionIntentRef = useRef(false)
  const selectedImagesRef = useRef<ImageItem[]>([])
  const compareActiveSideRef = useRef(compareActiveSide)
  const compareLeftPathRef = useRef(compareLeftPath)
  const compareRightPathRef = useRef(compareRightPath)
  const imagesIndexByPathRef = useRef(imagesIndexByPath)
  const filteredIndexByPathRef = useRef(filteredIndexByPath)
  const tagIndexRef = useRef(tagIndex)
  const isFullscreenRef = useRef(isFullscreen)
  const isPictureModeRef = useRef(isPictureMode)
  useEffect(() => {
    filteredImagesRef.current = filteredImages
    imagesListRef.current = images
    anchorPathRef.current = anchorPath
    selectedPathsRef.current = selectedPaths
    selectedIndexRef.current = selectedIndex
    viewModeRef.current = viewMode
    selectedImagesRef.current = selectedImages
    compareActiveSideRef.current = compareActiveSide
    compareLeftPathRef.current = compareLeftPath
    compareRightPathRef.current = compareRightPath
    imagesIndexByPathRef.current = imagesIndexByPath
    filteredIndexByPathRef.current = filteredIndexByPath
    tagIndexRef.current = tagIndex
    isFullscreenRef.current = isFullscreen
    isPictureModeRef.current = isPictureMode
  })
  const handleSelectImage = useCallback(
    // Accepts either a DOM mouse event (Sidebar) or the plain modifier object
    // GridView passes, so one handler drives both selection surfaces.
    (index: number, event?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
      const list = filteredImagesRef.current
      const image = list[index]
      if (!image) return
      const absoluteIndex = imagesIndexByPathRef.current.get(image.path) ?? -1
      if (event?.ctrlKey || event?.metaKey) {
        selectionIntentRef.current = true
        const next = new Set(selectedPathsRef.current)
        let nextActive = absoluteIndex
        if (next.has(image.path)) {
          next.delete(image.path)
          // Deselecting keeps the viewer where it is; deselecting the active
          // image hands the active slot to a remaining member instead of
          // stranding the viewer on a deselected photo.
          nextActive = selectedIndexRef.current
          if (selectedIndexRef.current === absoluteIndex) {
            const remaining = list.find((candidate) => next.has(candidate.path))
            nextActive = remaining
              ? (imagesIndexByPathRef.current.get(remaining.path) ?? -1)
              : absoluteIndex
          }
        } else {
          next.add(image.path)
          nextActive = absoluteIndex
        }
        setSelectedPaths(next)
        setAnchorPath(image.path)
        if (nextActive >= 0) setSelectedIndex(nextActive)
        return
      }
      if (event?.shiftKey) {
        const anchor = anchorPathRef.current
        const anchorIndex = anchor ? list.findIndex((img) => img.path === anchor) : -1
        if (anchorIndex >= 0) {
          selectionIntentRef.current = true
          const [from, to] = anchorIndex <= index ? [anchorIndex, index] : [index, anchorIndex]
          setSelectedPaths(new Set(list.slice(from, to + 1).map((img) => img.path)))
          if (absoluteIndex >= 0) setSelectedIndex(absoluteIndex)
          return
        }
      }
      setSelectedPaths(new Set([image.path]))
      setAnchorPath(image.path)
      if (absoluteIndex >= 0) setSelectedIndex(absoluteIndex)
    },
    [setSelectedIndex],
  )

  // Keyboard/mouse navigation outside the filmstrip collapses the selection
  // to whatever image is now on screen.
  useEffect(() => {
    if (!selectedImage) return
    // A Ctrl/Shift toggle is intentional even when it leaves the active
    // image deselected — only navigation collapses the set.
    if (selectionIntentRef.current) {
      selectionIntentRef.current = false
      return
    }
    if (selectedPaths.size === 0 || !selectedPaths.has(selectedImage.path)) {
      setSelectedPaths(new Set([selectedImage.path]))
      setAnchorPath(selectedImage.path)
    }
  }, [selectedImage, selectedPaths])

  const selectedImages = useMemo(
    () => filteredImages.filter((img) => selectedPaths.has(img.path)),
    [filteredImages, selectedPaths],
  )

  // Batch Bar label rule (design doc §3): 'Unfavorite' only when every selected
  // image is already favorited.
  const allSelectedFavorited =
    selectedImages.length > 0 && selectedImages.every((image) => favoriteNames.has(image.name))

  const handleBatchCopy = useCallback(async () => {
    const anchor = selectedImages.find((img) => img.path === anchorPath) ?? selectedImages[0]
    if (!anchor) return
    const ok = await api?.copyImageToClipboard?.(anchor.path)
    showToast(ok ? `Copied ${anchor.name}` : 'Could not copy image')
  }, [api, anchorPath, selectedImages, showToast])

  const handleBatchRename = useCallback(async () => {
    if (selectedImages.length === 0) return
    const label = renameSequenceLabel.trim()
    const sorted = [...selectedImages].sort((a, b) => a.name.localeCompare(b.name))
    let renamed = 0
    let firstNewPath: string | null = null
    for (const [i, image] of sorted.entries()) {
      const dot = image.name.lastIndexOf('.')
      const base = dot > 0 ? image.name.slice(0, dot) : image.name
      const ext = dot > 0 ? image.name.slice(dot) : ''
      const nextName = label ? `${base} ${label} (${i + 1})${ext}` : `${base} (${i + 1})${ext}`
      const result = await api?.renameFile?.(image.path, nextName)
      if (result?.ok) {
        renamed++
        if (firstNewPath === null) firstNewPath = result.newPath
      }
    }
    setIsBatchRenameOpen(false)
    showToast(renamed > 0 ? `Renamed ${renamed} image${renamed === 1 ? '' : 's'}` : 'Rename failed')
    if (loadedDirectoryPath) {
      void loadDirectory(loadedDirectoryPath, firstNewPath ?? undefined)
    }
  }, [api, loadedDirectoryPath, loadDirectory, renameSequenceLabel, selectedImages, showToast])

  const batchRenamePreview = useMemo(() => {
    const sorted = [...selectedImages].sort((a, b) => a.name.localeCompare(b.name))
    const label = renameSequenceLabel.trim()
    return sorted.slice(0, 5).map((image, i) => {
      const dot = image.name.lastIndexOf('.')
      const base = dot > 0 ? image.name.slice(0, dot) : image.name
      const ext = dot > 0 ? image.name.slice(dot) : ''
      return label ? `${base} ${label} (${i + 1})${ext}` : `${base} (${i + 1})${ext}`
    })
  }, [renameSequenceLabel, selectedImages])

  const handleBatchTrash = useCallback(async () => {
    if (selectedImages.length === 0) return
    let trashed = 0
    for (const image of selectedImages) {
      const result = await api?.trashFile?.(image.path)
      if (result?.ok) trashed++
    }
    setIsBatchTrashOpen(false)
    setSelectedPaths(new Set())
    showToast(trashed > 0 ? `Moved ${trashed} image${trashed === 1 ? '' : 's'} to Trash` : 'Could not move files to Trash')
    if (loadedDirectoryPath) {
      void loadDirectory(loadedDirectoryPath)
    }
  }, [api, loadedDirectoryPath, loadDirectory, selectedImages, showToast])

  // Unified quick-tag editor openers. handleOpenTagEditor is referentially
  // stable (no deps) so the memoized Viewer keeps hitting on unrelated root
  // re-renders; every entry point funnels through it.
  const handleOpenTagEditor = useCallback((names: string[], title: string) => {
    setTagEditorTargets({ names, title })
    setIsTagEditorOpen(true)
  }, [])

  const handleCloseTagEditor = useCallback(() => {
    setIsTagEditorOpen(false)
    setTagEditorTargets(null)
  }, [])

  // Instant-save: apply the returned index straight into state — no
  // loadDirectory() rescan, so preview/thumbnail caches, scroll position, and
  // selection are completely untouched. Resolves true when the write landed so
  // callers (the favorites toggles) can narrate success.
  const handleUpdateTags = useCallback(
    async (payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean }): Promise<boolean> => {
      if (!loadedDirectoryPath) {
        return false
      }
      const updateTags = api?.updateTags
      if (!updateTags) {
        showToast('Could not update tags')
        return false
      }
      const result = await updateTags(loadedDirectoryPath, payload)
      if (result.ok) {
        setTagIndex(result.index)
        return true
      } else {
        showToast(result.message || 'Could not update tags')
        return false
      }
    },
    [api, loadedDirectoryPath, setTagIndex, showToast],
  )

  // Favorites toggle (design doc §3/§6): the multi-select rule — when EVERY
  // target is already favorited, clear all; otherwise star all. Routed through
  // the existing tags:update path with the result applied straight into
  // tagIndex: zero folder rescan, zero cache churn. Immersive modes hide the
  // chrome, so confirm the toggle with a toast.
  const handleToggleFavorite = useCallback(
    async (targets: ImageItem[]) => {
      if (targets.length === 0) {
        return
      }
      // Ref-backed reads keep this handler referentially stable: toggling
      // fullscreen or editing a tag must not recreate it (and with it
      // handleViewerToggleFavorite / handleComparePaneFavorite), preserving
      // memo(Viewer) and memo(CompareView).
      const allFavorited = targets.every((image) => isImageFavorite(tagIndexRef.current?.images, image.name))
      const favorite = !allFavorited
      const ok = await handleUpdateTags({
        names: targets.map((image) => image.name),
        favorite,
      })
      if (!ok || !(isFullscreenRef.current || isPictureModeRef.current)) {
        return
      }
      if (targets.length === 1) {
        showToast(favorite ? 'Added to favorites' : 'Removed from favorites')
      } else {
        showToast(favorite ? `Favorited ${targets.length} images` : `Unfavorited ${targets.length} images`)
      }
    },
    [handleUpdateTags, showToast],
  )

  // Compare pane star (design doc §3/§5): toggles the ACTIVE pane's image.
  // Declared after handleToggleFavorite so its dep array does not read the
  // binding before initialization; ref-backed body keeps it stable for
  // memo(CompareView).
  const handleComparePaneFavorite = useCallback((side: 'left' | 'right') => {
    const path = side === 'left' ? compareLeftPathRef.current : compareRightPathRef.current
    const image = path ? filteredImagesRef.current.find((img) => img.path === path) : undefined
    if (image) {
      void handleToggleFavorite([image])
    }
  }, [handleToggleFavorite])

  const handleToggleFavoritesOnly = useCallback(() => {
    setFavoritesOnly((prev) => !prev)
  }, [])

  // Viewer info-bar star: toggles the selected image (single target; the
  // multi-select rule lives on Shift+F and the Batch Bar). Ref-backed so
  // memo(Viewer) keeps hitting.
  const handleViewerToggleFavorite = useCallback(() => {
    const image = imagesListRef.current[selectedIndexRef.current]
    if (image) {
      void handleToggleFavorite([image])
    }
  }, [handleToggleFavorite])

  // Viewer info-bar Download original: ref-backed like the star above so the
  // inline arrow at the call site can't break memo(Viewer).
  const handleViewerDownloadOriginal = useCallback(() => {
    const image = imagesListRef.current[selectedIndexRef.current]
    if (image) {
      handleDownloadOriginal(image)
    }
  }, [handleDownloadOriginal])

  // MobileActionBar Rotate: 90° CW on the selected image (§5.2). Wrapped so
  // the bar's memo never sees a fresh arrow per render.
  const handleMobileRotate = useCallback(() => {
    handleRotate('cw')
  }, [handleRotate])

  // Viewer info-bar entry point: open the editor for the active selection —
  // the whole multi-selection when 2+ images are selected, else the viewed
  // image. Ref-backed so the callback stays stable for memo(Viewer).
  const handleViewerEditTags = useCallback(() => {
    const paths = selectedPathsRef.current
    if (paths.size > 1) {
      const selected = filteredImagesRef.current.filter((img) => paths.has(img.path))
      if (selected.length > 0) {
        handleOpenTagEditor(selected.map((img) => img.name), `Tags · ${selected.length} selected`)
        return
      }
    }
    const image = imagesListRef.current[selectedIndexRef.current]
    if (image) {
      handleOpenTagEditor([image.name], `Tag · ${image.name}`)
    }
  }, [handleOpenTagEditor])

  // Batch bar "Add tags…": the same unified editor over the selection.
  const handleBatchBarAddTags = useCallback(() => {
    if (selectedImages.length === 0) {
      return
    }
    handleOpenTagEditor(
      selectedImages.map((img) => img.name),
      `Tags · ${selectedImages.length} selected`,
    )
  }, [handleOpenTagEditor, selectedImages])

  const handleStageContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!selectedImage) return
    event.preventDefault()
    setContextMenu({ x: event.clientX, y: event.clientY, image: selectedImage })
  }, [selectedImage])

  const handleSidebarItemContextMenu = useCallback((image: ImageItem, event: ReactMouseEvent<Element>) => {
    event.preventDefault()
    setContextMenu({ x: event.clientX, y: event.clientY, image })
  }, [])

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return []
    const img = contextMenu.image
    const items: ContextMenuItem[] = []
    // Curate-only web mode (§4.4/§6): every desktop-only item is gated on the
    // bridge method that implements it, so Electron renders the identical menu.
    if (api?.copyImageToClipboard) {
      items.push({
        id: 'copy-image',
        label: 'Copy Image',
        shortcut: 'Ctrl+C',
        icon: <Copy size={14} />,
        onSelect: () => { void handleCopyImage(img) },
      })
    }
    if (api?.copyFilePath) {
      items.push({
        id: 'copy-path',
        label: 'Copy File Path',
        icon: <Link2 size={14} />,
        onSelect: () => { void handleCopyPath(img) },
      })
    }
    if (api?.revealInExplorer) {
      items.push({
        id: 'reveal-in-explorer',
        label: 'Reveal in Explorer',
        icon: <FolderOpen size={14} />,
        onSelect: () => handleRevealInExplorer(img),
      })
    }
    // Download original: web mode only.
    if (isWebMode) {
      items.push({
        id: 'download-original',
        label: 'Download original',
        icon: <Download size={14} />,
        onSelect: () => handleDownloadOriginal(img),
      })
    }
    if (viewMode === 'loupe') {
      items.push(
        {
          id: 'rotate-cw',
          label: 'Rotate 90° CW',
          shortcut: 'R',
          icon: <RotateCw size={14} />,
          onSelect: () => handleRotate('cw', img.path),
        },
        {
          id: 'rotate-ccw',
          label: 'Rotate 90° CCW',
          shortcut: 'Shift+R',
          icon: <RotateCcw size={14} />,
          onSelect: () => handleRotate('ccw', img.path),
        },
      )
    }
    items.push({ type: 'separator' })
    items.push({
      id: 'photo-info',
      label: 'Photo Info',
      shortcut: 'I',
      icon: <Info size={14} />,
      onSelect: () => setIsExifOpen((current) => !current),
    })
    // Edit tags… / Favorite: hidden under readOnly (§6).
    if (!readOnly) {
      items.push({
        id: 'edit-tags',
        label: 'Edit tags…',
        shortcut: 'T',
        icon: <Tag size={14} />,
        onSelect: () => {
          // Target the clicked image, or the whole multi-selection when the
          // clicked image is part of it.
          if (selectedPaths.size > 1 && selectedPaths.has(img.path)) {
            handleOpenTagEditor(
              selectedImages.map((item) => item.name),
              `Tags · ${selectedImages.length} selected`,
            )
          } else {
            handleOpenTagEditor([img.name], `Tag · ${img.name}`)
          }
        },
      })
      items.push({
        id: 'toggle-favorite',
        // The label must describe what onSelect will actually do: the whole
        // multi-selection when the clicked image is part of it, otherwise the
        // clicked image alone.
        label:
          (selectedPaths.size > 1 && selectedPaths.has(img.path)
            ? allSelectedFavorited
            : isImageFavorite(tagIndex?.images, img.name))
            ? 'Remove Favorite'
            : 'Favorite',
        shortcut: 'Shift+F',
        icon: <Star size={14} />,
        onSelect: () => {
          // Same targeting rule as Edit tags…: the clicked image, or the whole
          // multi-selection when the clicked image is part of it.
          if (selectedPaths.size > 1 && selectedPaths.has(img.path)) {
            void handleToggleFavorite(selectedImages)
          } else {
            void handleToggleFavorite([img])
          }
        },
      })
    }
    // Rename / Trash: gated on the bridge methods (absent in web mode).
    const canRename = Boolean(api?.renameFile)
    const canTrash = Boolean(api?.trashFile)
    if (canRename || canTrash) {
      items.push({ type: 'separator' })
    }
    if (canRename) {
      items.push({
        id: 'rename',
        label: 'Rename…',
        shortcut: 'F2',
        icon: <Pencil size={14} />,
        onSelect: () => setRenameTarget(img),
      })
    }
    if (canTrash) {
      items.push({
        id: 'trash',
        label: 'Move to Trash',
        shortcut: 'Del',
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => {
          void (viewMode === 'compare' ? handleTrashCompareImage(img) : handleTrashImage(img))
        },
      })
    }
    return items
  }, [contextMenu, api, isWebMode, readOnly, handleCopyImage, handleCopyPath, handleRevealInExplorer, handleDownloadOriginal, handleRotate, handleTrashImage, handleTrashCompareImage, viewMode, setIsExifOpen, handleOpenTagEditor, selectedPaths, selectedImages, tagIndex, handleToggleFavorite, allSelectedFavorited])

  const handleShowHelp = useCallback(() => setIsHelpOpen(true), [])
  const handleShowSlideshowConfig = useCallback(() => setIsSlideshowConfigOpen(true), [])
  const handleShowTagFilter = useCallback(() => setIsTagFilterOpen(true), [])
  // In Grid View the sidebar is hidden automatically, so the toggle button
  // doubles as "back to Loupe": it switches mode AND expands the sidebar.
  const handleToggleSidebar = useCallback(() => {
    // The sidebar is hidden in both Grid and Compare — the toggle must return
    // to Loupe from either, not just silently flip the collapsed flag.
    if (viewMode !== 'loupe') {
      setViewMode('loupe')
      setIsSidebarCollapsed(false)
      return
    }
    setIsSidebarCollapsed((prev) => !prev)
  }, [viewMode, setIsSidebarCollapsed])
  const handleToggleExif = useCallback(() => setIsExifOpen((current) => !current), [setIsExifOpen])

  // --- Mobile chrome & posture effects (docs/MOBILE-SAFARI-DESIGN.md §3.2/§5.1) ---
  // Any modal open over the Loupe restores the chrome: a hidden Toolbar under
  // a dialog is chrome the user can never reach again.
  const anyModalOpen =
    isHelpOpen ||
    isSlideshowConfigOpen ||
    isTagFilterOpen ||
    renameTarget !== null ||
    isTagEditorOpen ||
    isBatchTrashOpen ||
    isBatchRenameOpen ||
    isFolderBrowserOpen
  useEffect(() => {
    if (anyModalOpen) {
      setIsMobileChromeHidden(false)
    }
  }, [anyModalOpen])

  // Leaving Loupe, losing touch, or losing web mode all restore the chrome.
  useEffect(() => {
    if (!isMobileTouchLoupe) {
      setIsMobileChromeHidden(false)
    }
  }, [isMobileTouchLoupe])

  // Fold ↔ unfold (§3.2): never touch viewMode, the selection, the Compare
  // pair, or the filters — only collapse the sidebar when the device folds
  // down into a mobile Loupe, where 280px would swallow the cover screen.
  const prevIsMobileRef = useRef(isMobile)
  useEffect(() => {
    const wasMobile = prevIsMobileRef.current
    prevIsMobileRef.current = isMobile
    if (wasMobile === isMobile) return
    if (isMobile && viewMode === 'loupe') {
      setIsSidebarCollapsed(true)
    }
  }, [isMobile, viewMode, setIsSidebarCollapsed])

  // Touch Select mode (§5.6): leaving Grid or tapping Done exits the mode and
  // collapses the multi-selection back to the viewed image. wasTouchSelectRef
  // gates the collapse so a plain Grid <-> Loupe switch on desktop (where the
  // mode was never active) never wipes a desktop multi-selection.
  const wasTouchSelectRef = useRef(false)
  useEffect(() => {
    const wasSelecting = wasTouchSelectRef.current
    wasTouchSelectRef.current = isTouchSelectMode
    if (isTouchSelectMode && viewMode === 'grid') return
    setIsTouchSelectMode(false)
    if (!wasSelecting) return
    const activePath = selectedImagePathRef.current
    setSelectedPaths((prev) => {
      if (prev.size <= 1) return prev
      return activePath ? new Set([activePath]) : new Set()
    })
  }, [isTouchSelectMode, viewMode])

  // Entering Select mode starts from an empty set: the first tap should pick
  // the first photo, not un-pick the one the Loupe was already sitting on. The
  // navigation-collapse effect would immediately re-fill an empty set with the
  // viewed image, so the intent flag consumes that one pass.
  useEffect(() => {
    if (!isTouchSelectMode) return
    selectionIntentRef.current = true
    setSelectedPaths(new Set())
    setAnchorPath(null)
  }, [isTouchSelectMode])

  // Grid header "Select" / "Done" toggle (§5.6). The cleanup effect above owns
  // what leaving the mode does, so this only flips the flag.
  const handleToggleTouchSelectMode = useCallback(() => {
    setIsTouchSelectMode((prev) => !prev)
  }, [])

  const handleSetSharpened = useCallback((enabled: boolean) => {
    setIsSharpened(enabled)
  }, [setIsSharpened])

  const handleCommitSharpenStrength = useCallback((strength: number) => {
    // Enforce the persisted [1,200] domain at the App boundary too (Toolbar
    // already guards draft > 0); a sub-1 value falls back to the default.
    setSharpenStrength(normalizePersistedSharpenStrength(strength))
  }, [setSharpenStrength])

  // At most one pending rAF per drag: every tick only refreshes the pending
  // value; the scheduled frame writes the latest one straight to the DOM
  // node, so a fast drag costs one kernelMatrix write per frame, not per tick.
  const handlePreviewSharpenStrength = useCallback((strength: number) => {
    pendingSharpenStrengthRef.current = strength
    if (sharpenPreviewRafRef.current !== null) {
      return
    }
    sharpenPreviewRafRef.current = window.requestAnimationFrame(() => {
      sharpenPreviewRafRef.current = null
      const pending = pendingSharpenStrengthRef.current
      if (pending !== null) {
        sharpenMatrixRef.current?.setAttribute('kernelMatrix', buildSharpenKernelMatrix(pending))
      }
    })
  }, [])

  // Committed updates flow through the JSX prop below; this mirror keeps the
  // direct rAF writes and React's renders from drifting apart (resets,
  // remounts, and strict-mode double renders all land here).
  useEffect(() => {
    sharpenMatrixRef.current?.setAttribute('kernelMatrix', buildSharpenKernelMatrix(sharpenStrength))
  }, [sharpenStrength])

  useEffect(() => {
    return () => {
      if (sharpenPreviewRafRef.current !== null) {
        window.cancelAnimationFrame(sharpenPreviewRafRef.current)
        sharpenPreviewRafRef.current = null
      }
    }
  }, [])
  const handleClearFilters = useCallback(() => {
    setSelectedTags(new Set())
    setFilenameQuery('')
    setTagFilterMode('and')
    setFavoritesOnly(false)
    // The selection-restore effect above recovers any stranded selection once
    // the filtered list is back — no manual fallback needed here.
  }, [])
  const handleTagToggle = useCallback((tag: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) {
        next.delete(tag)
      } else {
        next.add(tag)
      }
      return next
    })
  }, [])
  const handleFitScreen = useCallback(() => changeFitMode('fit-screen'), [changeFitMode])
  const handleActualSize = useCallback(() => changeFitMode('actual'), [changeFitMode])

  const handleToggleFullscreen = useCallback(async () => {
    if (!api) {
      setError('Desktop bridge is unavailable.')
      return
    }

    const nextValue = await api.toggleFullscreen()
    setIsFullscreen(nextValue)
  }, [api, setError])

  const handleTogglePictureMode = useCallback(async () => {
    if (!api) {
      setError('Desktop bridge is unavailable.')
      return
    }

    const nextPictureMode = !isPictureMode

    if (nextPictureMode && !isFullscreen) {
      const nextValue = await api.toggleFullscreen()
      setIsFullscreen(nextValue)
    }

    setIsPictureMode(nextPictureMode)
  }, [api, isPictureMode, isFullscreen, setError])

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent) => {
      // Modals own the keyboard while open — the focus trap handles their
      // Escape — so nothing here may fire behind a dialog. (Previously Space
      // toggled the slideshow and arrows flipped images invisibly behind
      // open modals, and Escape both closed the dialog AND exited picture
      // mode in one press.)
      // Ctrl+O / Cmd+O: the Server Folder Browser in web mode (§4.3).
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'o'
      ) {
        if (isWebMode && api?.listSubdirectories && !anyModalOpen) {
          event.preventDefault()
          setIsFolderBrowserOpen(true)
        }
        return
      }

      // Handle Ctrl+C / Cmd+C before shouldIgnoreKeyEvent (which filters out
      // ctrlKey/metaKey). Yield to text inputs and active text selections.
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'c'
      ) {
        if (!anyModalOpen && selectedImage) {
          const target = event.target as HTMLElement | null
          const tagName = target?.tagName ?? ''
          const isEditable =
            tagName === 'INPUT' ||
            tagName === 'TEXTAREA' ||
            tagName === 'SELECT' ||
            target?.isContentEditable === true
          if (!isEditable && !window.getSelection()?.toString()) {
            event.preventDefault()
            void handleCopyImage(selectedImage)
            return
          }
        }
      }

      // Ctrl+A / Cmd+A: select every filtered image in the filmstrip. Handled
      // alongside the Ctrl+C block, before shouldIgnoreKeyEvent; yields whenever
      // a modal is open or focus sits in a text control, so the browser's own
      // select-all keeps working there.
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'a'
      ) {
        const target = event.target as HTMLElement | null
        const tagName = target?.tagName ?? ''
        const isEditable =
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT' ||
          target?.isContentEditable === true
        if (!anyModalOpen && !isEditable && filteredImages.length > 0) {
          event.preventDefault()
          setSelectedPaths(new Set(filteredImages.map((img) => img.path)))
          setAnchorPath((prev) => prev ?? filteredImages[0].path)
        }
        return
      }

      // Text controls, selects, and modified combos own their keys —
      // bare-key bindings only.
      if (shouldIgnoreKeyEvent(event)) {
        return
      }

      if (anyModalOpen) {
        return
      }

      // Compare mode owns the keyboard (design doc §6): pane focus, stepping,
      // swap, sync, zoom, shared sharpen, and tag/EXIF/rename/trash/copy on the
      // ACTIVE pane. Modals already returned above, so this is the no-modal
      // compare branch.
      if (viewMode === 'compare') {
        const activeElement = document.activeElement
        const focusIsControl =
          activeElement instanceof HTMLElement &&
          (activeElement.tagName === 'BUTTON' || activeElement.tagName === 'SELECT')
        if (event.key === 'Escape') {
          event.preventDefault()
          handleExitCompare()
          return
        }
        if ((event.key === 'c' || event.key === 'C') && !event.shiftKey) {
          event.preventDefault()
          handleExitCompare()
          return
        }
        if (event.key === 'Enter') {
          // Buttons and selects own Enter (mirroring the Grid View guard).
          if (focusIsControl) return
          event.preventDefault()
          setViewMode('loupe')
          return
        }
        if ((event.key === 'g' || event.key === 'G') && !event.shiftKey) {
          event.preventDefault()
          setViewMode('grid')
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          setCompareActiveSide((current) => (current === 'left' ? 'right' : 'left'))
          return
        }
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault()
          stepComparePane(-1)
          return
        }
        if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault()
          stepComparePane(1)
          return
        }
        if (event.key === 'F2') {
          // No-op without the rename bridge method (web mode, §4.4).
          if (selectedImage && api?.renameFile) {
            event.preventDefault()
            setRenameTarget(selectedImage)
          }
          return
        }
        if (event.key === 'Delete') {
          // No-op without the trash bridge method (web mode, §4.4).
          if (!api?.trashFile) {
            return
          }
          const activeImage = compareActiveSide === 'left' ? compareLeftImage : compareRightImage
          if (activeImage) {
            event.preventDefault()
            void handleTrashCompareImage(activeImage)
          }
          return
        }
        if (event.key === 'F1' || event.key === '?') {
          event.preventDefault()
          setIsHelpOpen(true)
          return
        }
        if (event.key === ' ') {
          if (focusIsControl) return
          event.preventDefault()
          setViewMode('loupe')
          setIsSlideshowPlaying(true)
          return
        }
        const key = event.key.toLowerCase()
        if (key === 'x') {
          event.preventDefault()
          compareViewRef.current?.swap()
          return
        }
        if (key === 'l') {
          event.preventDefault()
          compareViewRef.current?.toggleSync()
          return
        }
        if (event.key === '1') {
          event.preventDefault()
          compareViewRef.current?.applyZoom('actual')
          return
        }
        if (event.key === '4') {
          event.preventDefault()
          compareViewRef.current?.applyZoom('fit')
          return
        }
        if (key === 's') {
          // WebKit (§2.2): sharpen is hidden there, so S is a no-op.
          if (!supportsSharpen) return
          event.preventDefault()
          const next = !isSharpened
          setIsSharpened(next)
          if (isFullscreen || isPictureMode) {
            showToast(next ? `Sharpen on (${sharpenStrength}%)` : 'Sharpen off')
          }
          return
        }
        if (key === 't') {
          event.preventDefault()
          if (event.shiftKey) {
            // Shift+T (tag filter) keeps working under readOnly (§6).
            if (!hasAnyTags) {
              showToast('No tags in this folder yet — press T to add tags')
            } else {
              setIsTagFilterOpen(true)
            }
            return
          }
          if (readOnly) {
            showToast('Server is in read-only mode')
            return
          }
          const activeImage = compareActiveSide === 'left' ? compareLeftImage : compareRightImage
          if (activeImage) {
            handleOpenTagEditor([activeImage.name], `Tag · ${activeImage.name}`)
          }
          return
        }
        if (key === 'i') {
          event.preventDefault()
          setIsExifOpen((current) => !current)
          return
        }
        if (key === 'f') {
          event.preventDefault()
          if (event.shiftKey) {
            // Shift+F favorites the ACTIVE pane's image (design doc §3);
            // unshifted F stays Toggle Fullscreen. Under readOnly it toasts.
            if (readOnly) {
              showToast('Server is in read-only mode')
              return
            }
            const activeImage = compareActiveSide === 'left' ? compareLeftImage : compareRightImage
            if (activeImage) {
              void handleToggleFavorite([activeImage])
            }
          } else {
            void handleToggleFullscreen()
          }
          return
        }
        if (key === 'p') {
          event.preventDefault()
          setViewMode('loupe')
          void handleTogglePictureMode()
          return
        }
        // Everything else is swallowed: Compare has no typeahead, and Home/End
        // must not fight the pane sync.
        return
      }

      // G toggles Loupe <-> Grid in both modes, keeping the selection intact.
      if ((event.key === 'g' || event.key === 'G') && !event.shiftKey) {
        event.preventDefault()
        setViewMode((current) => (current === 'grid' ? 'loupe' : 'grid'))
        return
      }

      // Grid View owns the 2D keyboard: arrows move by cell, Shift extends the
      // selection from the anchor, Page/Home/End jump rows, Enter drills into
      // the Loupe, and printable characters typeahead-jump. Shared keys
      // (Delete, Escape, F2, /, T, P, Space, F1, ?) fall through to the
      // handlers below, which branch on viewMode themselves.
      if (viewMode === 'grid') {
        const list = filteredImages
        const count = list.length
        const columns = Math.max(1, gridLayoutRef.current.columns)
        const current = displaySelectedIndex
        const shift = event.shiftKey

        // Direction math lives in the already-tested moveGridIndex helper; this
        // closure only owns the selection/anchor side effects.
        const moveGridTo = (direction: GridMoveDirection, extend: boolean, pageRows?: number) => {
          if (count === 0) return
          const clamped = moveGridIndex(current, count, columns, direction, pageRows)
          const image = list[clamped]
          if (!image) return
          if (extend) {
            // Extend the multi-selection range from the anchor to the new index
            // and move active focus there — Explorer/Lightroom 2D selection.
            const anchor = anchorPath ?? list[current]?.path ?? image.path
            const anchorIndex = list.findIndex((img) => img.path === anchor)
            const base = anchorIndex >= 0 ? anchorIndex : current
            const from = Math.min(base, clamped)
            const to = Math.max(base, clamped)
            setSelectedPaths(new Set(list.slice(from, to + 1).map((img) => img.path)))
            if (anchorPath === null) setAnchorPath(anchor)
          } else {
            // A bare arrow collapses the multi-selection to the new active
            // tile — tiles already in selectedPaths must not stay selected.
            setSelectedPaths(new Set([image.path]))
            setAnchorPath(image.path)
          }
          const absoluteIndex = imagesIndexByPathRef.current.get(image.path) ?? -1
          if (absoluteIndex >= 0) setSelectedIndex(absoluteIndex)
        }

        switch (event.key) {
          case 'ArrowLeft':
            event.preventDefault()
            moveGridTo('left', shift)
            return
          case 'ArrowRight':
            event.preventDefault()
            moveGridTo('right', shift)
            return
          case 'ArrowUp':
            event.preventDefault()
            moveGridTo('up', shift)
            return
          case 'ArrowDown':
            event.preventDefault()
            moveGridTo('down', shift)
            return
          case 'PageUp': {
            event.preventDefault()
            const { viewportHeight, rowStep } = gridLayoutRef.current
            const pageRows = rowStep > 0 ? Math.max(1, Math.floor(viewportHeight / rowStep)) : 1
            moveGridTo('page-up', shift, pageRows)
            return
          }
          case 'PageDown': {
            event.preventDefault()
            const { viewportHeight, rowStep } = gridLayoutRef.current
            const pageRows = rowStep > 0 ? Math.max(1, Math.floor(viewportHeight / rowStep)) : 1
            moveGridTo('page-down', shift, pageRows)
            return
          }
          case 'Home':
            event.preventDefault()
            moveGridTo('home', shift)
            return
          case 'End':
            event.preventDefault()
            moveGridTo('end', shift)
            return
          case 'Enter': {
            // Buttons and selects own Enter (mirroring the Space guard below);
            // an empty grid has nothing to open.
            const active = document.activeElement
            if (active instanceof HTMLElement && (active.tagName === 'BUTTON' || active.tagName === 'SELECT')) {
              return
            }
            if (count === 0) return
            event.preventDefault()
            setViewMode('loupe')
            return
          }
          default:
            break
        }

        // Typeahead: printable single characters jump to the matching filename
        // with the same auto-clearing prefix badge as the Sidebar. Keys that own
        // a binding (g/t/p/s/i/f//) are not swallowed.
        if (
          event.key.length === 1 &&
          event.key !== ' ' &&
          !shift &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          !TYPEAHEAD_BINDING_KEYS.has(event.key.toLowerCase())
        ) {
          const nextQuery = `${gridTypeaheadRef.current}${event.key}`
          gridTypeaheadRef.current = nextQuery
          setGridTypeaheadText(nextQuery)
          if (gridTypeaheadTimerRef.current !== null) {
            window.clearTimeout(gridTypeaheadTimerRef.current)
          }
          gridTypeaheadTimerRef.current = window.setTimeout(() => {
            gridTypeaheadRef.current = ''
            setGridTypeaheadText('')
            gridTypeaheadTimerRef.current = null
          }, 800)
          const normalized = nextQuery.toLowerCase()
          let matchIndex = list.findIndex((image) => image.name.toLowerCase().startsWith(normalized))
          if (matchIndex === -1) {
            matchIndex = list.findIndex((image) => image.name.toLowerCase().includes(normalized))
          }
          if (matchIndex !== -1) {
            const matched = list[matchIndex]
            const absoluteIndex = images.findIndex((img) => img.path === matched.path)
            if (absoluteIndex >= 0) setSelectedIndex(absoluteIndex)
          }
          return
        }
      }

      switch (event.key) {
        case 'F2':
          // No-op without the rename bridge method (web mode, §4.4).
          if (selectedImage && api?.renameFile) {
            event.preventDefault()
            setRenameTarget(selectedImage)
          }
          return
        case 'Delete':
          // No-op without the trash bridge method (web mode, §4.4).
          if (!api?.trashFile) {
            return
          }
          // A multi-selection asks for confirmation in BOTH Loupe and Grid;
          // a single image moves straight to Trash as before.
          if (selectedPaths.size > 1) {
            event.preventDefault()
            setIsBatchTrashOpen(true)
          } else if (selectedImage) {
            event.preventDefault()
            void handleTrashImage(selectedImage)
          }
          return
        case 'ArrowLeft':
        case 'PageUp':
          event.preventDefault()
          goToPreviousImage()
          return
        case 'ArrowRight':
        case 'PageDown':
          event.preventDefault()
          goToNextImage()
          return
        case 'Home':
          event.preventDefault()
          selectFilteredIndex(0)
          return
        case 'End':
          event.preventDefault()
          selectFilteredIndex(filteredImages.length - 1)
          return
        case 'F1':
          event.preventDefault()
          setIsHelpOpen(true)
          return
        case '?':
          event.preventDefault()
          setIsHelpOpen(true)
          return
        case 'Escape': {
          // Layered Escape stack: collapse a multi-selection first, then exit
          // Grid View back to Loupe, then peel slideshow / fullscreen / picture.
          if (selectedPaths.size > 1 && selectedImage) {
            event.preventDefault()
            setSelectedPaths(new Set([selectedImage.path]))
            setAnchorPath(selectedImage.path)
            return
          }
          if (viewMode === 'grid') {
            event.preventDefault()
            setViewMode('loupe')
            return
          }
          event.preventDefault()
          const action = getEscapeAction({ isSlideshowPlaying, isFullscreen, isPictureMode })
          if (action === 'stop-slideshow') {
            setIsSlideshowPlaying(false)
          } else if (action === 'exit-fullscreen') {
            void handleToggleFullscreen()
          } else if (action === 'exit-picture-mode') {
            setIsPictureMode(false)
          }
          return
        }
        case ' ': {
          const active = document.activeElement
          if (
            active !== document.body &&
            active instanceof HTMLElement &&
            (active.tagName === 'BUTTON' || active.tagName === 'SELECT')
          ) {
            return
          }
          event.preventDefault()
          if (viewMode === 'grid') {
            // Space in Grid View switches to Loupe AND starts the slideshow.
            setViewMode('loupe')
            setIsSlideshowPlaying(true)
          } else {
            setIsSlideshowPlaying((current) => !current)
          }
          return
        }
        case '1':
          changeFitMode('actual')
          return
        case '2':
          changeFitMode('fit-width')
          return
        case '3':
          changeFitMode('fit-height')
          return
        case '4':
          changeFitMode('fit-screen')
          return
        default:
          break
      }

      const key = event.key.toLowerCase()
      if (key === 't') {
        // shouldIgnoreKeyEvent deliberately allows Shift, so T and Shift+T
        // must be branched explicitly here.
        if (event.shiftKey) {
          // Shift+T (tag filter) keeps working under readOnly (§6).
          event.preventDefault()
          if (!hasAnyTags) {
            // Nothing to filter yet. Opening the empty modal would leave its
            // focused search box swallowing the very T the toast tells the
            // user to press, so toast only.
            showToast('No tags in this folder yet — press T to add tags')
            return
          }
          setIsTagFilterOpen(true)
        } else if (readOnly) {
          // T (edit tags) is a write: toast under readOnly (§6).
          event.preventDefault()
          showToast('Server is in read-only mode')
        } else if (selectedPaths.size > 1 && selectedImages.length > 0) {
          event.preventDefault()
          handleOpenTagEditor(
            selectedImages.map((img) => img.name),
            `Tags · ${selectedImages.length} selected`,
          )
        } else if (selectedImage) {
          event.preventDefault()
          handleOpenTagEditor([selectedImage.name], `Tag · ${selectedImage.name}`)
        }
        return
      }
      if (key === 'f') {
        event.preventDefault()
        if (event.shiftKey) {
          // Shift+F: favorite the multi-selection when it holds 2+ images,
          // else the active image. Grid View lands in this same branch — its
          // typeahead ignores Shift (and 'f' owns a binding key), so nothing
          // swallows the combo before here. Unshifted F stays fullscreen.
          if (readOnly) {
            showToast('Server is in read-only mode')
            return
          }
          const paths = selectedPathsRef.current
          const targets =
            paths.size > 1
              ? filteredImagesRef.current.filter((img) => paths.has(img.path))
              : selectedImage
                ? [selectedImage]
                : []
          if (targets.length > 0) {
            void handleToggleFavorite(targets)
          }
        } else {
          void handleToggleFullscreen()
        }
      } else if (key === 'c') {
        // C enters Compare from Loupe or Grid (Compare itself owns C as exit).
        event.preventDefault()
        handleEnterCompare()
      } else if (key === 'p') {
        event.preventDefault()
        // P in Grid View switches to Loupe AND activates Picture Mode.
        if (viewMode === 'grid') {
          setViewMode('loupe')
        }
        void handleTogglePictureMode()
      } else if (key === 'i') {
        event.preventDefault()
        setIsExifOpen((current) => !current)
      } else if (key === 's') {
        // WebKit (§2.2): sharpen is hidden there, so S is a no-op.
        if (!supportsSharpen) return
        event.preventDefault()
        const next = !isSharpened
        setIsSharpened(next)
        // Immersive modes hide the toolbar: confirm the toggle with a toast
        // naming the strength that came back.
        if (isFullscreen || isPictureMode) {
          showToast(next ? `Sharpen on (${sharpenStrength}%)` : 'Sharpen off')
        }
      } else if (key === 'r') {
        // R / Shift+R: quick 90° view rotation in Loupe View (design doc
        // 2.2). Grid View never reaches this branch — its typeahead
        // consumes printable keys first.
        if (viewMode === 'loupe') {
          event.preventDefault()
          handleRotate(event.shiftKey ? 'ccw' : 'cw')
        }
      } else if (event.key === '/') {
        event.preventDefault()
        if (viewMode === 'grid') {
          // In Grid View "/" focuses the grid's own filename search input.
          gridSearchRef.current?.focus()
          gridSearchRef.current?.select()
        } else {
          setIsSidebarCollapsed(false)
          requestAnimationFrame(() => {
            sidebarSearchRef.current?.focus()
            sidebarSearchRef.current?.select()
          })
        }
      }
    }
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  // Cursor auto-hide: in immersive modes (fullscreen, picture mode,
  // slideshow) the pointer is chrome. Hide after 2.5s of stillness,
  // restore on any movement.
  //
  // The cursor flag and the picture-mode exit pill are written straight to
  // the DOM: they flipped every 250 ms of pointer movement, and two root
  // states re-rendered the whole tree for a class toggle and a pill
  // visibility change.
  const modeExitTimerRef = useRef(0)
  const isImmersive = isFullscreen || isPictureMode || isSlideshowPlaying
  useEffect(() => {
    const shell = appShellRef.current
    const pill = modeExitPillRef.current
    if (!isImmersive) {
      shell?.classList.remove('app-shell-cursor-hidden')
      if (pill) {
        pill.style.display = 'none'
      }
      return
    }
    let timer = 0
    let lastArmedAt = 0
    const hideCursor = () => {
      shell?.classList.add('app-shell-cursor-hidden')
      // The pill hides with the cursor, as before.
      if (modeExitPillRef.current) {
        modeExitPillRef.current.style.display = 'none'
      }
    }
    const scheduleHide = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(hideCursor, 2500)
    }
    const onMouseMove = () => {
      shell?.classList.remove('app-shell-cursor-hidden')
      const now = Date.now()
      if (now - lastArmedAt >= 250) {
        lastArmedAt = now
        scheduleHide()
        // The picture-mode exit pill rides the same throttled movement
        // listener instead of arming its own unthrottled one.
        if (isPictureMode && modeExitPillRef.current) {
          modeExitPillRef.current.style.display = ''
          window.clearTimeout(modeExitTimerRef.current)
          modeExitTimerRef.current = window.setTimeout(() => {
            if (modeExitPillRef.current) {
              modeExitPillRef.current.style.display = 'none'
            }
          }, 1800)
        }
      }
    }
    lastArmedAt = Date.now()
    scheduleHide()
    window.addEventListener('mousemove', onMouseMove)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.clearTimeout(timer)
      window.clearTimeout(modeExitTimerRef.current)
    }
  }, [isImmersive, isPictureMode])

  // Slideshow state feedback: a persistent quiet pill while playing, and a
  // brief "paused" flash when stopped — otherwise in fullscreen there is no
  // way to tell whether the show is running.
  const [showPausedFlash, setShowPausedFlash] = useState(false)
  const wasPlayingRef = useRef(isSlideshowPlaying)
  useEffect(() => {
    if (wasPlayingRef.current && !isSlideshowPlaying) {
      setShowPausedFlash(true)
      const timer = window.setTimeout(() => setShowPausedFlash(false), 1600)
      wasPlayingRef.current = isSlideshowPlaying
      return () => window.clearTimeout(timer)
    }
    wasPlayingRef.current = isSlideshowPlaying
  }, [isSlideshowPlaying])

  // Native menu actions mirror the in-app controls. Kept behind a ref for
  // the same reason as the key handler: the subscription binds once while
  // the dispatch must always see current state.
  const menuActionRef = useRef<(action: string) => void>(() => {})
  useEffect(() => {
    menuActionRef.current = (action: string) => {
      switch (action) {
        case 'open-folder':
          void browseDirectory()
          return
        case 'open-file':
          void openImageFile()
          return
        case 'refresh-folder':
          if (directoryPath) {
            void loadDirectory(directoryPath, selectedImage?.path)
          }
          return
        case 'toggle-fullscreen':
          void handleToggleFullscreen()
          return
        case 'toggle-picture-mode':
          void handleTogglePictureMode()
          return
        case 'toggle-slideshow':
          setIsSlideshowPlaying((current) => !current)
          return
        case 'show-help':
          setIsHelpOpen(true)
          return
        default:
          break
      }
    }
  })

  useEffect(() => {
    return api?.onMenuAction((action) => menuActionRef.current(action))
  }, [api])

  // The persisted auto-check preference travels to the main process on mount
  // and on every change; the menu checkbox and the updater's startup gate
  // both read it from there (design doc 3.4).
  useEffect(() => {
    void api?.setAutoCheckUpdates?.(autoCheckUpdates)
  }, [api, autoCheckUpdates])

  // Update state machine mirror: the main process pushes every status; the
  // renderer only renders pills and toasts from them.
  useEffect(() => {
    if (!api?.onUpdateStatus) {
      return
    }
    return api.onUpdateStatus((status) =>
      setUpdateStatus((prev) =>
        // App never renders `percent`: a download-progress tick carries no
        // new information for the pill or the toast, so returning the previous
        // object skips the render storm. Any state/version change still lands.
        prev.state === 'downloading' && status.state === 'downloading' && prev.version === status.version
          ? prev
          : status,
      ),
    )
  }, [api])

  // The Help menu's auto-check checkbox is the source of truth in main; the
  // renderer mirrors it into the persisted preference so a restart keeps it.
  useEffect(() => {
    if (!api?.onAutoCheckChanged) {
      return
    }
    return api.onAutoCheckChanged((enabled) => setAutoCheckUpdates(enabled))
  }, [api, setAutoCheckUpdates])

  // Manual update checks narrate themselves through toasts (design doc 3.4);
  // background checks stay silent. The downloading toast fires once per
  // download, not per percent tick, and re-arms when the next check starts.
  useEffect(() => {
    const status = updateStatus
    if (status.state === 'checking') {
      downloadToastVersionRef.current = null
      manualCheckActiveRef.current = status.manual
      if (status.manual) {
        showToast('Checking for updates…')
      }
      return
    }
    if (status.state === 'up-to-date') {
      manualCheckActiveRef.current = false
      if (status.manual) {
        showToast('Darkframe is up to date')
      }
      return
    }
    if (status.state === 'downloading') {
      if (manualCheckActiveRef.current && downloadToastVersionRef.current !== status.version) {
        downloadToastVersionRef.current = status.version
        showToast(`Downloading Darkframe v${status.version}…`)
      }
      return
    }
    if (status.state === 'downloaded' || status.state === 'idle') {
      manualCheckActiveRef.current = false
    }
    if (status.state === 'error' && status.manual) {
      manualCheckActiveRef.current = false
      showToast(
        status.message === UNSUPPORTED_UPDATE_MESSAGE
          ? UNSUPPORTED_UPDATE_MESSAGE
          : `Update check failed: ${status.message}`,
      )
    }
  }, [updateStatus, showToast])

  // The title bar should answer "what am I looking at": current file when
  // one is open, otherwise the folder, otherwise just the app name.
  const windowTitle = useMemo(() => {
    if (viewMode === 'compare' && compareLeftImage && compareRightImage) {
      return `Compare: ${compareLeftImage.name} vs ${compareRightImage.name}`
    }
    if (selectedImage) {
      return selectedImage.name
    }
    if (directoryPath) {
      return directoryPath.split(/[\\/]/).filter(Boolean).pop() ?? directoryPath
    }
    return 'Darkframe'
  }, [viewMode, compareLeftImage, compareRightImage, selectedImage, directoryPath])

  useEffect(() => {
    const base = 'Darkframe'
    document.title = windowTitle === base ? base : `${windowTitle} — ${base}`
  }, [windowTitle])

  const curatedTags = useMemo(() => {
    if (!tagIndex) {
      return EMPTY_TAGS
    }
    return (
      tagIndex.curatedTags ??
      [...new Set(Object.values(tagIndex.images).flatMap((entry) => entry.tags))]
    )
  }, [tagIndex])

  // The quiet update pill (design doc 3.4): shown only for a staged download
  // (auto mode) or a notify-only release, and only until the user dismisses
  // that version — dismissal is in-memory and per-version, so a newer
  // release still gets its pill.
  const updatePill = useMemo(() => {
    if (updateStatus.state === 'downloaded') {
      if (dismissedUpdateVersion === updateStatus.version) {
        return null
      }
      return { kind: 'downloaded' as const, version: updateStatus.version, releaseUrl: undefined }
    }
    if (updateStatus.state === 'available' && updateStatus.mode === 'notify-only') {
      if (dismissedUpdateVersion === updateStatus.version) {
        return null
      }
      return { kind: 'available' as const, version: updateStatus.version, releaseUrl: updateStatus.releaseUrl }
    }
    return null
  }, [updateStatus, dismissedUpdateVersion])

  // Auth gate (§4.3): in web mode, while the server requires a passphrase and
  // none has been answered, render ONLY the unlock card — zero app chrome or
  // folder data leaks, and the directory hook stays inert (api gated above).
  if (isWebMode && authState === 'locked') {
    return <WebAuthGate onUnlocked={() => setAuthState('ready')} />
  }
  // While the auth status is in flight, hold a blank backdrop instead of
  // flashing a frame of full app chrome before the gate mounts.
  if (isWebMode && authState === 'checking') {
    return <div className="web-auth-gate" aria-hidden="true" />
  }

  return (
    <div
      ref={appShellRef}
      className={`app-shell${isPictureMode ? ' app-shell-picture-mode' : ''}${isMobileChromeHidden && isMobileTouchLoupe ? ' app-shell-mobile-chrome-hidden' : ''}`}
      onDragEnter={(event) => {
        event.preventDefault()
        if (!isFileDragEvent(event)) {
          return
        }
        dragEnterCountRef.current += 1
        setDropOverlayVisible(true)
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        event.preventDefault()
        if (!isFileDragEvent(event)) {
          return
        }
        dragEnterCountRef.current = Math.max(0, dragEnterCountRef.current - 1)
        if (dragEnterCountRef.current === 0) {
          setDropOverlayVisible(false)
        }
      }}
      onDrop={(event) => {
        event.preventDefault()
        dragEnterCountRef.current = 0
        setDropOverlayVisible(false)
        const file = event.dataTransfer.files[0]
        if (!file || !api) {
          return
        }
        const droppedPath = api.getPathForFile(file)
        if (!droppedPath) {
          return
        }
        const target = classifyDroppedPath(droppedPath)
        void loadDirectory(target.directory, target.preferredFile, Boolean(target.preferredFile))
      }}
    >
      {/* Web mode has no native chrome (§4.4): the TitleBar is never rendered. */}
      {!isWebMode ? (
        <TitleBar title={windowTitle} isHidden={isFullscreen || isPictureMode} />
      ) : null}
      <Toolbar
        directoryPath={directoryPath}
        onDirectoryPathChange={setDirectoryPath}
        loadedDirectoryPath={loadedDirectoryPath}
        onNavigateToFolder={handleOpenRecentFolder}
        onOpen={handleOpen}
        onBrowse={handleBrowse}
        onOpenPicture={api?.pickImageFile ? handleOpenPicture : undefined}
        rootLabel={rootLabel}
        onRefresh={handleRefresh}
        sortField={sortField}
        onSortFieldChange={setSortField}
        sortDirection={sortDirection}
        onSortDirectionChange={setSortDirection}
        fitMode={fitMode}
        onFitModeChange={changeFitMode}
        thumbnailSize={thumbnailSize}
        onThumbnailSizeChange={setThumbnailSize}
        customZoomPercent={customZoomPercent}
        onCustomZoomPercentChange={setCustomZoomPercent}
        isFullscreen={isFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        isPictureMode={isPictureMode}
        onTogglePictureMode={handleTogglePictureMode}
        onShowHelp={handleShowHelp}
        onShowSlideshowConfig={handleShowSlideshowConfig}
        hasTagIndex={hasAnyTags}
        favoriteCount={favoriteCount}
        favoritesOnly={favoritesOnly}
        onToggleFavoritesOnly={handleToggleFavoritesOnly}
        activeTagCount={selectedTags.size}
        isUntaggedFilter={tagFilterMode === 'untagged'}
        onShowTagFilter={handleShowTagFilter}
        isLoading={isLoading}
        hasSelectedImage={!!selectedImage}
        isHidden={isPictureMode}
        theme={theme}
        onThemeChange={setTheme}
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleSidebar={handleToggleSidebar}
        viewMode={viewMode}
        onToggleViewMode={handleToggleViewMode}
        canCompare={filteredImages.length >= 2}
        onToggleCompare={handleToggleCompare}
        isExifOpen={isExifOpen}
        onToggleExif={handleToggleExif}
        isSharpened={effectiveSharpened}
        sharpenStrength={sharpenStrength}
        onSetSharpened={handleSetSharpened}
        onCommitSharpenStrength={handleCommitSharpenStrength}
        onPreviewSharpenStrength={handlePreviewSharpenStrength}
        recentFolders={recentFolders}
        onOpenRecentFolder={handleOpenRecentFolder}
        supportsFullscreen={isWebMode ? supportsWebFullscreen : true}
        supportsSharpen={supportsSharpen}
      />

      <main className={`content-grid${isPictureMode ? ' content-grid-picture-mode' : ''}${(isSidebarCollapsed || viewMode !== 'loupe') && !isPictureMode ? ' content-grid-sidebar-collapsed' : ''}`}>
        <Sidebar
          images={filteredImages}
          selectedIndex={displaySelectedIndex}
          onImageSelect={handleSelectImage}
          thumbnailSize={thumbnailSize}
          statusText={statusText}
          isLoading={isLoading}
          contentStale={contentStale}
          onCancelLoad={cancelLoad}
          isHidden={isPictureMode || isSidebarCollapsed || viewMode !== 'loupe'}
          tagIndex={tagIndex}
          favoriteNames={favoriteNames}
          searchQuery={filenameQuery}
          onSearchQueryChange={setFilenameQuery}
          searchInputRef={sidebarSearchRef}
          width={sidebarWidth}
          onResizeWidth={setSidebarWidth}
          selectedPaths={selectedPaths}
          onItemContextMenu={handleSidebarItemContextMenu}
          onItemDragStart={handleSidebarItemDragStart}
        />
        <section className="viewer-panel">
          {viewMode === 'compare' ? (
            <CompareView
              ref={compareViewRef}
              leftImage={compareLeftImage}
              rightImage={compareRightImage}
              leftPosition={compareLeftIndex >= 0 ? `${compareLeftIndex + 1} / ${filteredImages.length}` : ''}
              rightPosition={compareRightIndex >= 0 ? `${compareRightIndex + 1} / ${filteredImages.length}` : ''}
              activeSide={compareActiveSide}
              isSynced={compareSynced}
              isSharpened={effectiveSharpened}
              tagIndex={tagIndex}
              selectedTags={selectedTags}
              leftIsFavorite={compareLeftImage ? favoriteNames.has(compareLeftImage.name) : false}
              rightIsFavorite={compareRightImage ? favoriteNames.has(compareRightImage.name) : false}
              onToggleSync={handleToggleCompareSync}
              onSwap={handleCompareSwap}
              onFocusSide={handleFocusCompareSide}
              onExit={handleExitCompare}
              onPaneContextMenu={handleComparePaneContextMenu}
              onTagClick={handleTagToggle}
              onToggleFavorite={readOnly ? undefined : handleComparePaneFavorite}
              onStepActivePane={stepComparePane}
              readOnly={readOnly}
            />
          ) : viewMode === 'grid' ? (
            <GridView
              images={filteredImages}
              selectedIndex={displaySelectedIndex}
              selectedPaths={selectedPaths}
              tagIndex={tagIndex}
              favoriteNames={favoriteNames}
              density={gridDensity}
              searchQuery={filenameQuery}
              onSearchQueryChange={setFilenameQuery}
              gridSearchRef={gridSearchRef}
              isLoading={isLoading}
              contentStale={contentStale}
              onSelectImage={handleSelectImage}
              onOpenImage={handleOpenImageFromGrid}
              onItemContextMenu={handleSidebarItemContextMenu}
              onItemDragStart={handleSidebarItemDragStart}
              onDensityChange={handleGridDensityChange}
              onClearFilters={handleClearFilters}
              onLayoutChange={handleLayoutChange}
              onCancelLoad={cancelLoad}
              totalImageCount={images.length}
              hasActiveFilters={Boolean(filenameQuery.trim() || selectedTags.size > 0 || tagFilterMode === 'untagged' || favoritesOnly)}
              isTouch={isTouch}
              isMobile={isMobile}
              readOnly={readOnly}
              isTouchSelectMode={isTouchSelectMode}
              onToggleTouchSelectMode={handleToggleTouchSelectMode}
              subfolders={subfolders}
              parentFolder={parentFolder}
              onNavigateToFolder={handleNavigateToSubfolder}
            />
          ) : (
          <Viewer
            selectedImage={selectedImage}
            fitMode={fitMode}
            customZoomPercent={customZoomPercent}
            isPictureMode={isPictureMode}
            rotation={rotation}
            onRotate={handleRotate}
            picturePan={picturePan}
            naturalImageSize={naturalImageSize}
            isImageLoading={isImageLoading}
            imageLoadError={imageLoadError}
            isSlideshowPlaying={isSlideshowPlaying}
            slideshowTransition={slideshowConfig.transition}
            slideshowTransitionMs={slideshowConfig.transitionMs}
            navigationDirection={navigationDirectionRef.current}
            onDoubleClick={onDoubleClick}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onImageLoad={onImageLoad}
            onImageError={onImageError}
            viewerStageRef={viewerStageRef}
            viewerImageRef={viewerImageRef}
            tagIndex={tagIndex}
            isFavorite={selectedImage ? favoriteNames.has(selectedImage.name) : false}
            onToggleFavorite={readOnly ? undefined : handleViewerToggleFavorite}
            emptyState={emptyStateReason}
            onClearFilters={handleClearFilters}
            onBrowseFolder={handleBrowse}
            onOpenPicture={api?.pickImageFile ? handleOpenPicture : undefined}
            onNavigatePrev={goToPreviousImage}
            onNavigateNext={goToNextImage}
            canNavigatePrev={displaySelectedIndex > 0}
            canNavigateNext={displaySelectedIndex >= 0 && displaySelectedIndex < filteredImages.length - 1}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onFitScreen={handleFitScreen}
            onActualSize={handleActualSize}
            onTagClick={handleTagToggle}
            onEditTags={readOnly ? undefined : handleViewerEditTags}
            selectedTags={selectedTags}
            positionText={positionText}
            selectionCount={selectedPaths.size}
            isExifOpen={isExifOpen}
            onToggleExif={handleToggleExif}
            isSharpened={effectiveSharpened}
            exifData={exifData}
            isExifLoading={isExifLoading}
            recentFolders={recentFolders}
            onOpenRecentFolder={handleOpenRecentFolder}
            onStageContextMenu={handleStageContextMenu}
            onStartFileDrag={handleStartFileDrag}
            onDownloadOriginal={isWebMode && selectedImage ? handleViewerDownloadOriginal : undefined}
            onStageTap={isMobileTouchLoupe ? handleStageTap : undefined}
            compactInfoBar={isWebMode && isTouch}
          />
          )}
          {isMobileTouchLoupe && selectedImage && !isMobileChromeHidden ? (
            <MobileActionBar
              imageName={selectedImage.name}
              isFavorite={favoriteNames.has(selectedImage.name)}
              tagCount={getTagEntry(tagIndex?.images, selectedImage.name)?.tags.length ?? 0}
              canCompare={filteredImages.length >= 2}
              isExifOpen={isExifOpen}
              readOnly={readOnly}
              onToggleFavorite={handleViewerToggleFavorite}
              onEditTags={handleViewerEditTags}
              onCompare={handleToggleCompare}
              onToggleInfo={handleToggleExif}
              onRotate={handleMobileRotate}
              onDownload={handleViewerDownloadOriginal}
            />
          ) : null}
          {viewMode === 'compare' && isExifOpen && selectedImage ? (
            <ExifPanel
              image={selectedImage}
              exif={exifData}
              isLoading={isExifLoading}
              isOpen
              onClose={handleCloseExif}
            />
          ) : null}
          {viewMode === 'grid' && gridTypeaheadText ? (
            <div
              className="grid-typeahead-pill"
              role="status"
              aria-live="polite"
              style={{ position: 'absolute', top: 10, right: 14, zIndex: 4 }}
            >
              {gridTypeaheadText}
            </div>
          ) : null}
        </section>
      </main>
      {/* Mobile slide-over sidebar backdrop (§5.7): tap outside to close the
          drawer instead of crushing the Loupe stage to 30% width. */}
      {isMobile && !isSidebarCollapsed && viewMode === 'loupe' && !isPictureMode ? (
        <div className="sidebar-backdrop" onClick={handleToggleSidebar} aria-hidden="true" />
      ) : null}
      {isTagEditorOpen && tagEditorTargets ? (
        <TagEditor
          targetNames={tagEditorTargets.names}
          title={tagEditorTargets.title}
          tagIndex={tagIndex}
          isPictureMode={isPictureMode}
          onUpdateTags={handleUpdateTags}
          onClose={handleCloseTagEditor}
        />
      ) : null}
      {/* WebKit (§2.2): the filter defs are never mounted where the kernel
          would render solid black. */}
      {supportsSharpen ? (
        <svg aria-hidden="true" focusable="false" className="svg-filter-defs">
          <filter id="pb-sharpen" colorInterpolationFilters="sRGB">
            <feConvolveMatrix
              ref={sharpenMatrixRef}
              order="3"
              kernelMatrix={buildSharpenKernelMatrix(sharpenStrength)}
              edgeMode="duplicate"
              preserveAlpha="true"
            />
          </filter>
        </svg>
      ) : null}
      <div ref={dropOverlayRef} className="drop-overlay" style={{ display: 'none' }} aria-hidden="true">
        <div className="drop-overlay-card">
          <FolderOpen size={36} strokeWidth={1.6} />
          <span>Drop folder or image to open</span>
        </div>
      </div>
      {selectedPaths.size > 1 ? (
        <div className="batch-bar" role="toolbar" aria-label="Batch actions">
          <span className="batch-bar-count">{selectedPaths.size} selected</span>
          {selectedImages.length >= 2 ? (
            <button type="button" className="batch-bar-btn" onClick={handleBatchCompare}>
              Compare
            </button>
          ) : null}
          {api?.copyImageToClipboard ? (
            <button type="button" className="batch-bar-btn" onClick={handleBatchCopy}>
              Copy
            </button>
          ) : null}
          {!readOnly ? (
            <button
              type="button"
              className="batch-bar-btn"
              onClick={() => {
                void handleToggleFavorite(selectedImages)
              }}
            >
              {allSelectedFavorited ? 'Unfavorite' : 'Favorite'}
            </button>
          ) : null}
          {!readOnly ? (
            <button type="button" className="batch-bar-btn" onClick={handleBatchBarAddTags}>
              Add tags…
            </button>
          ) : null}
          {api?.renameFile ? (
            <button type="button" className="batch-bar-btn" onClick={() => setIsBatchRenameOpen(true)}>
              Rename sequence…
            </button>
          ) : null}
          {api?.trashFile ? (
            <button type="button" className="batch-bar-btn batch-bar-btn-danger" onClick={() => setIsBatchTrashOpen(true)}>
              Trash
            </button>
          ) : null}
          <button
            type="button"
            className="batch-bar-btn"
            onClick={() => {
              if (selectedImage) {
                setSelectedPaths(new Set([selectedImage.path]))
                setAnchorPath(selectedImage.path)
              }
            }}
          >
            Clear
          </button>
        </div>
      ) : null}
      {isPictureMode ? (
        <button
          ref={modeExitPillRef}
          type="button"
          className="mode-exit-pill"
          style={{ display: 'none' }}
          onClick={handleTogglePictureMode}
        >
          Exit picture mode <kbd className="kbd">Esc</kbd>
        </button>
      ) : null}
      <div className="notification-stack">
        {toastMessage ? (
          <div className="toast-banner" role="status">
            {toastMessage}
          </div>
        ) : null}
        {error ? (
          <div className="error-banner" role="alert">
            <span className="error-banner-text">{error}</span>
            <button
              className="error-banner-dismiss"
              onClick={() => setError('')}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        ) : null}
        {isSlideshowPlaying && (
          <div className="slideshow-indicator" role="status">
            <Play size={13} strokeWidth={1.75} aria-hidden="true" />
            Slideshow playing
          </div>
        )}
        {showPausedFlash && (
          <div className="slideshow-indicator slideshow-indicator-flash" role="status">
            <Pause size={13} strokeWidth={1.75} aria-hidden="true" />
            Slideshow paused
          </div>
        )}
        {updatePill && api?.checkForUpdates ? (
          <div className="update-pill" role="status">
            <span className="update-pill-text">
              {updatePill.kind === 'downloaded'
                ? `Darkframe v${updatePill.version} ready`
                : `Darkframe v${updatePill.version} available`}
            </span>
            {updatePill.kind === 'downloaded' ? (
              <button
                type="button"
                className="update-pill-action"
                onClick={() => {
                  void api?.installUpdateNow?.()
                }}
              >
                Restart
              </button>
            ) : (
              <button
                type="button"
                className="update-pill-action"
                onClick={() => {
                  if (updatePill.releaseUrl) {
                    void api?.openExternalUrl?.(updatePill.releaseUrl)
                  }
                }}
              >
                Download
              </button>
            )}
            <button
              type="button"
              className="update-pill-dismiss"
              aria-label="Dismiss update notification"
              onClick={() => setDismissedUpdateVersion(updatePill.version)}
            >
              ×
            </button>
          </div>
        ) : null}
      </div>

      {/* Closed dialogs mount nothing: each renders null while closed anyway,
          so gating on the open state keeps their hooks and layout effects out
          of every unrelated App render. */}
      {contextMenu ? (
        <ContextMenu
          isOpen
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
      {renameTarget ? (
        <RenameDialog
          isOpen
          currentName={renameTarget.name}
          onSubmit={handleRenameSubmit}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}
      {isFolderBrowserOpen && api?.listSubdirectories ? (
        <FolderBrowserModal
          isOpen
          rootLabel={rootLabel}
          initialPath={loadedDirectoryPath || directoryPath || '/'}
          onClose={() => setIsFolderBrowserOpen(false)}
          onOpen={handleFolderBrowserOpen}
          listSubdirectories={api.listSubdirectories}
          isTouch={isTouch}
        />
      ) : null}
      {isHelpOpen ? (
        <HelpDialog
          isOpen
          onClose={() => setIsHelpOpen(false)}
          isWebMode={isWebMode}
          readOnly={readOnly}
          supportsSharpen={supportsSharpen}
        />
      ) : null}
      {isTagFilterOpen && (
        <Modal title="Tag Filter" onClose={() => setIsTagFilterOpen(false)}>
          <TagFilter
            curatedTags={curatedTags}
            selectedTags={selectedTags}
            mode={tagFilterMode}
            tagCounts={tagCounts}
            onTagToggle={handleTagToggle}
            onModeChange={setTagFilterMode}
            onClear={() => {
              setSelectedTags(new Set())
              setTagFilterMode('and')
            }}
          />
        </Modal>
      )}
      {isSlideshowConfigOpen ? (
        <SlideshowConfigDialog
          config={slideshowConfig}
          onConfigChange={setSlideshowConfig}
          isOpen
          onClose={() => setIsSlideshowConfigOpen(false)}
        />
      ) : null}
      {isBatchRenameOpen ? (
        <Modal title="Rename sequence" onClose={() => setIsBatchRenameOpen(false)}>
          <form
            className="batch-tags-form"
            onSubmit={(event) => {
              event.preventDefault()
              void handleBatchRename()
            }}
          >
            <label className="batch-rename-label">
              Sequence label (optional)
              <input
                className="rename-input"
                value={renameSequenceLabel}
                onChange={(event) => setRenameSequenceLabel(event.target.value)}
                placeholder="none"
                autoFocus
              />
            </label>
            <ul className="batch-rename-preview">
              {batchRenamePreview.map((name) => (
                <li key={name}>{name}</li>
              ))}
              {selectedImages.length > batchRenamePreview.length ? (
                <li>… and {selectedImages.length - batchRenamePreview.length} more</li>
              ) : null}
            </ul>
            <div className="rename-actions">
              <button
                type="button"
                className="empty-state-action empty-state-action-secondary"
                onClick={() => setIsBatchRenameOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="empty-state-action">
                Rename {selectedImages.length}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
      {isBatchTrashOpen ? (
        <Modal title="Move to Trash" onClose={() => setIsBatchTrashOpen(false)}>
          <p className="batch-trash-text">
            Move {selectedImages.length} images to the Trash? They stay recoverable from the Trash.
          </p>
          <div className="rename-actions">
            <button
              type="button"
              className="empty-state-action empty-state-action-secondary"
              onClick={() => setIsBatchTrashOpen(false)}
            >
              Cancel
            </button>
            <button type="button" className="empty-state-action" onClick={handleBatchTrash}>
              Move to Trash
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
