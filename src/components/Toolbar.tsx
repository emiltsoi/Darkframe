import { memo, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowRight,
  ArrowUpNarrowWide,
  Columns2,
  Contrast,
  CornerUpLeft,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  HelpCircle,
  History,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Monitor,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  SlidersHorizontal,
  Star,
  Tags,
} from 'lucide-react'
import type { SortField, SortDirection, FitMode } from '../types'
import { getParentDirectory } from '../utils/path'
import { THEMES, type ThemeId } from '../utils/theme'
import {
  MIN_CUSTOM_ZOOM,
  MAX_CUSTOM_ZOOM,
  ZOOM_STEP,
  clampZoomPercent,
} from '../utils/zoom'
import {
  MIN_SHARPEN_STRENGTH,
  MAX_SHARPEN_STRENGTH,
  DEFAULT_SHARPEN_STRENGTH,
  clampSharpenStrength,
} from '../utils/sharpen'

export type ThemeName = ThemeId

interface ToolbarProps {
  directoryPath: string
  onDirectoryPathChange: (path: string) => void
  loadedDirectoryPath?: string
  onNavigateToFolder?: (path: string) => void
  onOpen: () => void
  onBrowse: () => void
  onOpenPicture?: () => void
  onRefresh: () => void
  sortField: SortField
  onSortFieldChange: (field: SortField) => void
  sortDirection: SortDirection
  onSortDirectionChange: (direction: SortDirection) => void
  fitMode: FitMode
  onFitModeChange: (mode: FitMode) => void
  thumbnailSize: { width: number; height: number }
  onThumbnailSizeChange: (size: { width: number; height: number }) => void
  customZoomPercent: number
  onCustomZoomPercentChange: (percent: number) => void
  isFullscreen: boolean
  onToggleFullscreen: () => void
  isPictureMode: boolean
  onTogglePictureMode: () => void
  onShowHelp: () => void
  onShowSlideshowConfig: () => void
  hasTagIndex: boolean
  activeTagCount: number
  isUntaggedFilter?: boolean
  onShowTagFilter: () => void
  isLoading: boolean
  hasSelectedImage: boolean
  isHidden: boolean
  theme?: ThemeName
  onThemeChange?: (theme: ThemeName) => void
  isSidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  isExifOpen?: boolean
  onToggleExif?: () => void
  isSharpened?: boolean
  sharpenStrength?: number
  onSetSharpened?: (enabled: boolean) => void
  onCommitSharpenStrength?: (strength: number) => void
  onPreviewSharpenStrength?: (strength: number) => void
  recentFolders?: string[]
  onOpenRecentFolder?: (dir: string) => void
  /** Web-mode root label (design doc §4.4): the clickable '/' breadcrumb chip
   *  so the root is never blank and one click always returns there. */
  rootLabel?: string
  /** Contact-sheet mode. Optional so existing compositions keep typechecking;
   *  App passes it once Grid View lands. */
  viewMode?: 'loupe' | 'grid' | 'compare'
  onToggleViewMode?: () => void
  /** Whether Compare is available (at least two filtered images). The Compare
   *  button is disabled without it. */
  canCompare?: boolean
  onToggleCompare?: () => void
  /** Favorites filter (docs/FAVORITES-DESIGN.md §4.1). The quiet Star button
   *  renders only while the folder has favorites or the filter is active. */
  favoriteCount?: number
  favoritesOnly?: boolean
  onToggleFavoritesOnly?: () => void
  /**
   * Whether the Fullscreen button may render (docs/MOBILE-SAFARI-DESIGN.md
   * §6): iPhone Safari has no Element.requestFullscreen() on a <div>, so App
   * passes false there and the dead button never renders. Defaults true —
   * Electron and desktop browsers keep it.
   */
  supportsFullscreen?: boolean
  /**
   * Whether SVG feConvolveMatrix sharpening composites reliably on this
   * platform (docs/IPHONE-DUO-POLISH-AND-SUBFOLDERS-DESIGN.md §2.1). App
   * computes it from supportsSvgSharpen() and passes false on WebKit, hiding
   * both the desktop Sharpen trigger and the compact More menu's Sharpen
   * section. Defaults true so existing desktop & test compositions stay
   * unchanged.
   */
  supportsSharpen?: boolean
}

function getFolderName(dirPath: string): string {
  const trimmed = dirPath.replace(/[\\/]+$/, '')
  if (!trimmed) return dirPath
  const normalized = trimmed.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
}

function isRootDirectory(dirPath: string): boolean {
  const normalized = dirPath.replace(/[\\/]+$/, '').replace(/\\/g, '/')
  if (normalized.startsWith('//')) {
    // A UNC share root (\\server\share) has no parent worth navigating to.
    return normalized.split('/').filter(Boolean).length <= 2
  }
  return normalized === '' || normalized === '/' || normalized === '\\' || /^[A-Za-z]:$/.test(normalized)
}

// Clickable prefix segments of the loaded folder, drive-root included on
// Windows so "C:" and "C:/work" are distinct targets. In web mode the virtual
// root '/' is labelled with rootLabel and always rendered, so the breadcrumb is
// never blank at the server root and one click returns there (§4.4).
function breadcrumbSegments(dirPath: string, rootLabel?: string): Array<{ path: string; label: string }> {
  if (dirPath.startsWith('\\\\') || dirPath.startsWith('//')) {
    // UNC paths keep the // prefix on every segment so clicking one resolves.
    // The first segment is the share root (\\server\share): a bare hostname
    // (//server) is not a readable directory on Windows, so it is never
    // offered as its own click target.
    const parts = dirPath.replace(/\\/g, '/').split('/').filter(Boolean)
    const segments: Array<{ path: string; label: string }> = []
    if (parts.length < 2) {
      segments.push({ path: `//${parts[0]}`, label: parts[0] })
      return segments
    }
    let acc = `//${parts[0]}/${parts[1]}`
    segments.push({ path: acc, label: `${parts[0]}/${parts[1]}` })
    for (let i = 2; i < parts.length; i++) {
      acc = `${acc}/${parts[i]}`
      segments.push({ path: acc, label: parts[i] })
    }
    return segments
  }
  const normalized = dirPath.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean)
  const segments: Array<{ path: string; label: string }> = []
  const isWindows = /^[A-Za-z]:/.test(normalized)
  // Web virtual root: prepend the rootLabel chip so '/' is never blank.
  if (!isWindows && rootLabel) {
    segments.push({ path: '/', label: rootLabel })
  }
  let current = isWindows ? `${parts[0]}/` : '/'
  if (isWindows) {
    segments.push({ path: current, label: parts[0] })
  }
  for (let i = isWindows ? 1 : 0; i < parts.length; i++) {
    current = `${current}${parts[i]}/`
    segments.push({ path: current.replace(/\/$/, ''), label: parts[i] })
  }
  return segments
}

const sortOptions: Array<{ value: SortField; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'size', label: 'File Size' },
  { value: 'resolution', label: 'Resolution' },
  { value: 'modified', label: 'Modified Date' },
]

const fitOptions: Array<{ value: FitMode; label: string }> = [
  { value: 'actual', label: 'Actual Size' },
  { value: 'fit-width', label: 'Fit Width' },
  { value: 'fit-height', label: 'Fit Height' },
  { value: 'fit-screen', label: 'Fit Screen' },
  { value: 'custom', label: 'Custom Size' },
]

function Toolbar({
  directoryPath,
  onDirectoryPathChange,
  loadedDirectoryPath,
  onNavigateToFolder,
  onOpen,
  onBrowse,
  onOpenPicture,
  onRefresh,
  sortField,
  onSortFieldChange,
  sortDirection,
  onSortDirectionChange,
  fitMode,
  onFitModeChange,
  thumbnailSize,
  onThumbnailSizeChange,
  customZoomPercent,
  onCustomZoomPercentChange,
  isFullscreen,
  onToggleFullscreen,
  isPictureMode,
  onTogglePictureMode,
  onShowHelp,
  onShowSlideshowConfig,
  hasTagIndex,
  activeTagCount,
  isUntaggedFilter = false,
  onShowTagFilter,
  isLoading,
  hasSelectedImage,
  isHidden,
  theme = 'obsidian',
  onThemeChange,
  isSidebarCollapsed = false,
  onToggleSidebar,
  isExifOpen = false,
  onToggleExif,
  isSharpened = false,
  sharpenStrength = DEFAULT_SHARPEN_STRENGTH,
  onSetSharpened = () => {},
  onCommitSharpenStrength = () => {},
  onPreviewSharpenStrength = () => {},
  recentFolders,
  onOpenRecentFolder,
  rootLabel,
  viewMode = 'loupe',
  onToggleViewMode = () => {},
  canCompare = false,
  onToggleCompare = () => {},
  favoriteCount = 0,
  favoritesOnly = false,
  onToggleFavoritesOnly = () => {},
  supportsFullscreen = true,
  supportsSharpen = true,
}: ToolbarProps) {
  const [isRecentOpen, setIsRecentOpen] = useState(false)
  const pathBarRef = useRef<HTMLDivElement>(null)
  const hasRecentFolders = Boolean(recentFolders && recentFolders.length > 0 && onOpenRecentFolder)
  const [isThemeOpen, setIsThemeOpen] = useState(false)
  const themeWrapRef = useRef<HTMLDivElement>(null)
  const currentTheme = THEMES.find((entry) => entry.id === theme) ?? THEMES[0]

  // Sharpen popover: mirrors the theme picker pattern (wrap ref + local open
  // state + document-level outside/Escape handling). draftStrength is the live
  // drag value — non-null only while the slider is being adjusted, so the
  // committed strength is never touched until release.
  const [isSharpenOpen, setIsSharpenOpen] = useState(false)
  const sharpenWrapRef = useRef<HTMLDivElement>(null)
  const [draftStrength, setDraftStrength] = useState<number | null>(null)
  // Mirror of draftStrength for the document-level close handlers, which are
  // re-created only when the popover opens and would otherwise read a stale
  // draft. Lets a close revert the imperative kernel preview to the committed
  // strength instead of leaving the DOM attribute at the draft value.
  const draftStrengthRef = useRef<number | null>(null)
  useEffect(() => {
    draftStrengthRef.current = draftStrength
  }, [draftStrength])
  const displayStrength = draftStrength ?? (isSharpened ? sharpenStrength : 0)

  useEffect(() => {
    if (!isSharpenOpen) return

    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (sharpenWrapRef.current && !sharpenWrapRef.current.contains(event.target as Node)) {
        setIsSharpenOpen(false)
        if (draftStrengthRef.current !== null) onPreviewSharpenStrength(sharpenStrength)
        setDraftStrength(null)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setIsSharpenOpen(false)
        if (draftStrengthRef.current !== null) onPreviewSharpenStrength(sharpenStrength)
        setDraftStrength(null)
      }
    }

    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isSharpenOpen, sharpenStrength, onPreviewSharpenStrength])

  // The trigger is disabled without a selection, so an open popover must not
  // survive the selection going away.
  useEffect(() => {
    if (!hasSelectedImage) {
      setIsSharpenOpen(false)
      if (draftStrengthRef.current !== null) onPreviewSharpenStrength(sharpenStrength)
      setDraftStrength(null)
    }
  }, [hasSelectedImage, sharpenStrength, onPreviewSharpenStrength])

  // Deduplicated commit: only fires when a real draft exists that differs from
  // the committed strength, so pointerup/keyup/blur can all call it safely.
  const commitSharpenDraft = () => {
    if (draftStrength !== null && draftStrength > 0 && draftStrength !== sharpenStrength) {
      onCommitSharpenStrength(draftStrength)
    }
    setDraftStrength(null)
  }

  const handleSharpenSliderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = clampSharpenStrength(Number(event.target.value))
    setDraftStrength(next)
    if (next === 0) {
      // Dragging to zero disables sharpening without overwriting the
      // remembered strength, so pressing S later restores it.
      if (isSharpened) onSetSharpened(false)
    } else {
      if (!isSharpened) onSetSharpened(true)
      // Imperative rAF preview write — no App/Viewer/Sidebar re-render.
      onPreviewSharpenStrength(next)
    }
  }

  const resetSharpenStrength = () => {
    setDraftStrength(null)
    onSetSharpened(true)
    onCommitSharpenStrength(DEFAULT_SHARPEN_STRENGTH)
    onPreviewSharpenStrength(DEFAULT_SHARPEN_STRENGTH)
  }

  const toggleSharpenFromSwitch = () => {
    setDraftStrength(null)
    onSetSharpened(!isSharpened)
  }

  useEffect(() => {
    if (!isThemeOpen) return

    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (themeWrapRef.current && !themeWrapRef.current.contains(event.target as Node)) {
        setIsThemeOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setIsThemeOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isThemeOpen])

  useEffect(() => {
    if (!isRecentOpen) return

    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (pathBarRef.current && !pathBarRef.current.contains(event.target as Node)) {
        setIsRecentOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setIsRecentOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isRecentOpen])

  useEffect(() => {
    if (!hasRecentFolders && isRecentOpen) {
      setIsRecentOpen(false)
    }
  }, [hasRecentFolders, isRecentOpen])

  // Compact mode collapses the action group into a More menu below the
  // toolbar wrap threshold; matchMedia is the source of truth so the menu
  // and the CSS wrap agree.
  const [isCompact, setIsCompact] = useState(false)
  // Slim mobile tier (docs/MOBILE-SAFARI-DESIGN.md §5.3): <= 768px drops the
  // Zoom % input, the Fit dropdown, and the Thumbnail-size dropdown from the
  // bar and moves Fit & Sort into the More popover. matchMedia again, so the
  // JS branch and the .toolbar-slim CSS can never disagree.
  const [isSlim, setIsSlim] = useState(false)
  const [isMoreOpen, setIsMoreOpen] = useState(false)
  const moreWrapRef = useRef<HTMLDivElement>(null)
  const [pathSuggestionsOpen, setPathSuggestionsOpen] = useState(false)
  // -1 means "nothing highlighted": plain Enter must open the typed path,
  // never whatever suggestion happens to match first.
  const [pathSuggestionIndex, setPathSuggestionIndex] = useState(-1)
  const [pathEditing, setPathEditing] = useState(false)
  const showBreadcrumb = !pathEditing && Boolean(onNavigateToFolder && loadedDirectoryPath)

  const pathSuggestions = useMemo(() => {
    const query = directoryPath.trim().toLowerCase()
    if (!query || !recentFolders || recentFolders.length === 0) return []
    return recentFolders.filter((dir) => dir.toLowerCase().includes(query)).slice(0, 6)
  }, [directoryPath, recentFolders])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(max-width: 1100px)')
    const update = () => setIsCompact(mql.matches)
    update()
    mql.addEventListener('change', update)
    return () => mql.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(max-width: 768px)')
    const update = () => setIsSlim(mql.matches)
    update()
    mql.addEventListener('change', update)
    return () => mql.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (!isMoreOpen) return
    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(event.target as Node)) {
        setIsMoreOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setIsMoreOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isMoreOpen])

  useEffect(() => {
    if (!pathSuggestionsOpen) return
    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (pathBarRef.current && !pathBarRef.current.contains(event.target as Node)) {
        setPathSuggestionsOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
    }
  }, [pathSuggestionsOpen])

  useEffect(() => {
    if (showBreadcrumb) {
      setPathSuggestionsOpen(false)
    }
  }, [showBreadcrumb])

  // Edit mode is a transient affordance: an outside click, opening the typed
  // path, or loading a different folder all return to the breadcrumb view.
  useEffect(() => {
    if (!pathEditing) return
    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (pathBarRef.current && !pathBarRef.current.contains(event.target as Node)) {
        setPathEditing(false)
      }
    }
    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
    }
  }, [pathEditing])

  useEffect(() => {
    setPathEditing(false)
  }, [loadedDirectoryPath])

  if (isHidden) {
    return null
  }

  const sortDirectionLabel = `Sorted ${sortDirection === 'asc' ? 'ascending' : 'descending'} — click to reverse`

  // The Star filter stays mounted while favoritesOnly is active even at zero
  // favorites, so the user can always click it off again.
  const showFavoritesFilter = favoriteCount > 0 || favoritesOnly
  const favoritesTooltip = favoritesOnly
    ? `Showing favorites (${favoriteCount})`
    : `Filter favorites (${favoriteCount})`

  return (
    <header className={`toolbar${isSlim ? ' toolbar-slim' : ''}`}>
      {onToggleSidebar ? (
        <button
          type="button"
          className="toolbar-button toolbar-button-secondary toolbar-icon-button toolbar-sidebar-toggle"
          onClick={onToggleSidebar}
          aria-label="Toggle sidebar"
          title="Toggle sidebar"
          aria-pressed={!isSidebarCollapsed}
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      ) : null}

      <div ref={pathBarRef} className="toolbar-path-bar">
        {showBreadcrumb && loadedDirectoryPath ? (
          <div className="toolbar-breadcrumb">
            <button
              type="button"
              className="toolbar-breadcrumb-up"
              onClick={() => onNavigateToFolder?.(getParentDirectory(loadedDirectoryPath))}
              disabled={isRootDirectory(loadedDirectoryPath)}
              aria-label="Up one level"
              title="Up one level"
            >
              <CornerUpLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {breadcrumbSegments(loadedDirectoryPath, rootLabel).map((segment) => (
              <button
                key={segment.path}
                type="button"
                className="toolbar-breadcrumb-segment"
                title={segment.path}
                onClick={() => onNavigateToFolder?.(segment.path)}
              >
                {segment.label}
              </button>
            ))}
            <button
              type="button"
              className="toolbar-breadcrumb-edit"
              onClick={() => setPathEditing(true)}
              aria-label="Edit folder path"
              title="Edit folder path"
            >
              <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {!showBreadcrumb ? (
          <input
            className="path-input"
            value={directoryPath}
            autoFocus={pathEditing}
            onChange={(event) => {
              onDirectoryPathChange(event.target.value)
              setPathSuggestionsOpen(true)
              setPathSuggestionIndex(-1)
            }}
            onFocus={() => setPathSuggestionsOpen(true)}
            onKeyDown={(event) => {
              if (pathSuggestionsOpen && pathSuggestions.length > 0) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setPathSuggestionIndex((index) => (index < 0 ? 0 : (index + 1) % pathSuggestions.length))
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setPathSuggestionIndex((index) =>
                    index < 0 ? pathSuggestions.length - 1 : (index - 1 + pathSuggestions.length) % pathSuggestions.length,
                  )
                  return
                }
                if (event.key === 'Escape') {
                  setPathSuggestionsOpen(false)
                  return
                }
                if (event.key === 'Enter' && pathSuggestionIndex >= 0) {
                  const highlighted = pathSuggestions[pathSuggestionIndex]
                  if (highlighted) {
                    event.preventDefault()
                    setPathSuggestionsOpen(false)
                    setPathEditing(false)
                    onOpenRecentFolder?.(highlighted)
                    return
                  }
                }
              }
              if (event.key === 'Enter') {
                onOpen()
                setPathEditing(false)
              }
              if (event.key === 'Escape') {
                setPathEditing(false)
              }
            }}
            placeholder="Enter folder path or drop a folder here…"
            aria-label="Folder path"
            aria-autocomplete="list"
            aria-expanded={pathSuggestionsOpen && pathSuggestions.length > 0}
          />
        ) : null}
        <div className="toolbar-path-actions">
          {hasRecentFolders ? (
            <button
              type="button"
              className={`toolbar-path-btn${isRecentOpen ? ' toolbar-path-btn-active' : ''}`}
              onClick={() => setIsRecentOpen((prev) => !prev)}
              disabled={isLoading}
              aria-label="Recent folders"
              title="Recent folders"
              aria-expanded={isRecentOpen}
            >
              <History size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="toolbar-path-btn"
            onClick={() => {
              onOpen()
              setPathEditing(false)
            }}
            aria-label="Open folder"
            title="Open typed path (Enter)"
          >
            <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="toolbar-path-btn toolbar-path-btn-browse"
            onClick={onBrowse}
            aria-label="Browse folder"
            title="Browse folder…"
          >
            <FolderOpen size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {onOpenPicture ? (
            <button
              type="button"
              className="toolbar-path-btn"
              onClick={onOpenPicture}
              aria-label="Open picture"
              title="Open image file…"
            >
              <ImageIcon size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="toolbar-path-btn"
            onClick={onRefresh}
            disabled={isLoading || !directoryPath.trim()}
            aria-label="Refresh folder"
            title="Rescan current folder"
          >
            <RefreshCw size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {hasRecentFolders && isRecentOpen ? (
          <div className="recent-folders-popover" role="menu" aria-label="Recent folders">
            <div className="recent-folders-header">Recent Folders</div>
            {recentFolders!.map((dir) => (
              <button
                key={dir}
                type="button"
                className="recent-folder-item"
                role="menuitem"
                title={dir}
                onClick={() => {
                  setIsRecentOpen(false)
                  onOpenRecentFolder!(dir)
                }}
              >
                <span className="recent-folder-name">{getFolderName(dir)}</span>
                <span className="recent-folder-path">{dir}</span>
              </button>
            ))}
          </div>
        ) : null}
        {pathSuggestionsOpen && pathSuggestions.length > 0 ? (
          <div className="path-suggestions" role="listbox" aria-label="Folder suggestions">
            {pathSuggestions.map((dir, index) => (
              <button
                key={dir}
                type="button"
                role="option"
                aria-selected={index === pathSuggestionIndex}
                className={`path-suggestion${index === pathSuggestionIndex ? ' path-suggestion-active' : ''}`}
                onMouseEnter={() => setPathSuggestionIndex(index)}
                onClick={() => {
                  setPathSuggestionsOpen(false)
                  onOpenRecentFolder?.(dir)
                }}
              >
                <span className="recent-folder-name">{getFolderName(dir)}</span>
                <span className="recent-folder-path">{dir}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="toolbar-separator" aria-hidden="true" />

      <div className="toolbar-controls">
        <div className="toolbar-group">
          <select
            className="toolbar-select"
            value={sortField}
            onChange={(event) => onSortFieldChange(event.target.value as SortField)}
            aria-label="Sort by"
            title="Sort by"
          >
            {sortOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="toolbar-button toolbar-button-secondary toolbar-icon-button"
            onClick={() => onSortDirectionChange(sortDirection === 'asc' ? 'desc' : 'asc')}
            aria-label={sortDirectionLabel}
            title={sortDirectionLabel}
          >
            {sortDirection === 'asc' ? (
              <ArrowUpNarrowWide size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ArrowDownWideNarrow size={16} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="toolbar-group">
          <select
            className="toolbar-select"
            value={fitMode}
            onChange={(event) => onFitModeChange(event.target.value as FitMode)}
            aria-label="Fit mode"
            title="Fit mode"
          >
            {fitOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            className="toolbar-select"
            value={`${thumbnailSize.width}x${thumbnailSize.height}`}
            onChange={(event) => {
              const [w, h] = event.target.value.split('x').map(Number)
              onThumbnailSizeChange({ width: w, height: h })
            }}
            aria-label="Thumbnail size"
            title="Thumbnail size"
          >
            <option value="64x48">Small</option>
            <option value="96x72">Medium</option>
            <option value="128x96">Large</option>
            <option value="192x144">Extra Large</option>
          </select>
          {fitMode === 'custom' ? (
            <label className="control-group control-group-zoom">
              <input
                className="zoom-input"
                type="number"
                min={MIN_CUSTOM_ZOOM}
                max={MAX_CUSTOM_ZOOM}
                step={ZOOM_STEP}
                value={customZoomPercent}
                onChange={(event) => onCustomZoomPercentChange(clampZoomPercent(Number(event.target.value) || 100))}
                aria-label="Custom zoom percent"
                title="Custom zoom percent"
              />
              <span>%</span>
            </label>
          ) : null}
        </div>
      </div>

      <div className="toolbar-separator" aria-hidden="true" />

      <div className="toolbar-group toolbar-actions">
        <button
          type="button"
          className={`toolbar-button toolbar-button-secondary toolbar-icon-button${viewMode === 'grid' ? ' toolbar-button-active' : ''}`}
          onClick={onToggleViewMode}
          aria-label="Grid view"
          title="Grid view (G)"
          aria-pressed={viewMode === 'grid'}
          disabled={!loadedDirectoryPath}
        >
          <LayoutGrid size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`toolbar-button toolbar-button-secondary toolbar-icon-button${viewMode === 'compare' ? ' toolbar-button-active' : ''}`}
          onClick={onToggleCompare}
          aria-label="Compare"
          title="Compare side by side (C)"
          aria-pressed={viewMode === 'compare'}
          disabled={!canCompare}
        >
          <Columns2 size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {supportsFullscreen ? (
          <button
            type="button"
            className={`toolbar-button toolbar-button-secondary toolbar-icon-button${isFullscreen ? ' toolbar-button-active' : ''}`}
            onClick={onToggleFullscreen}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            title="Fullscreen (F)"
            aria-pressed={isFullscreen}
          >
            {isFullscreen ? (
              <Minimize2 size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        ) : null}
        {!isCompact ? (
          <>
        <button
          type="button"
          className={`toolbar-button toolbar-button-secondary toolbar-icon-button${isPictureMode ? ' toolbar-button-active' : ''}`}
          onClick={onTogglePictureMode}
          disabled={!hasSelectedImage}
          aria-label={isPictureMode ? 'Exit Picture Mode' : 'Picture Mode'}
          title="Picture Mode (P)"
          aria-pressed={isPictureMode}
        >
          <Monitor size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {onToggleExif ? (
          <button
            type="button"
            className={`toolbar-button toolbar-button-secondary toolbar-icon-button${isExifOpen ? ' toolbar-button-active' : ''}`}
            onClick={onToggleExif}
            aria-label="Photo info"
            aria-pressed={!!isExifOpen}
            title="Photo info (I)"
          >
            <Info size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
        {supportsSharpen ? (
          <div className="toolbar-sharpen-wrap" ref={sharpenWrapRef}>
          <button
            type="button"
            className={`toolbar-button toolbar-button-secondary toolbar-icon-button${isSharpened || isSharpenOpen ? ' toolbar-button-active' : ''}`}
            onClick={() => setIsSharpenOpen((prev) => !prev)}
            disabled={!hasSelectedImage}
            aria-label="Sharpen"
            aria-haspopup="dialog"
            aria-expanded={isSharpenOpen}
            title={isSharpened ? `Sharpen: ${displayStrength}% (S)` : 'Sharpen: Off (S)'}
          >
            <Contrast size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {isSharpenOpen ? (
            <div className="sharpen-popover" role="dialog" aria-label="Sharpen settings">
              <div className="sharpen-popover-header">
                <span className="sharpen-popover-title">Sharpen</span>
                <span className="sharpen-popover-readout">
                  {isSharpened ? `${displayStrength}%` : 'Off'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isSharpened}
                  aria-label="Toggle sharpen"
                  className="sharpen-toggle"
                  onClick={toggleSharpenFromSwitch}
                />
              </div>
              <div className="sharpen-slider-row">
                <input
                  type="range"
                  className="sharpen-slider"
                  min={MIN_SHARPEN_STRENGTH}
                  max={MAX_SHARPEN_STRENGTH}
                  step={1}
                  value={displayStrength}
                  aria-label="Sharpen strength"
                  onChange={handleSharpenSliderChange}
                  onPointerUp={commitSharpenDraft}
                  onKeyUp={commitSharpenDraft}
                  onBlur={commitSharpenDraft}
                  onDoubleClick={resetSharpenStrength}
                />
              </div>
              {isSharpened && displayStrength !== DEFAULT_SHARPEN_STRENGTH ? (
                <div className="sharpen-popover-footer">
                  <button type="button" className="sharpen-reset" onClick={resetSharpenStrength}>
                    Reset to default ({DEFAULT_SHARPEN_STRENGTH}%)
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          </div>
        ) : null}
        <button
          type="button"
          className="toolbar-button toolbar-button-secondary toolbar-icon-button"
          onClick={onShowSlideshowConfig}
          aria-label="Slideshow settings"
          title="Slideshow settings (Space to play/pause)"
        >
          <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
          </>
        ) : null}
        {/* Tag + Favorites filters live OUTSIDE the !isCompact wrapper so the
            slim mobile tier (<= 768px) still shows them: isCompact is always
            true whenever isSlim is, so an inner (!isCompact || isSlim) branch
            would be dead code. */}
        {hasTagIndex ? (
          <button
            type="button"
            className={`toolbar-button toolbar-button-secondary toolbar-icon-button toolbar-tags-button${activeTagCount > 0 || isUntaggedFilter ? ' toolbar-button-active' : ''}`}
            onClick={onShowTagFilter}
            aria-label={
              activeTagCount > 0
                ? `Filter by tags (${activeTagCount} active)`
                : isUntaggedFilter
                  ? 'Filter by tags (untagged active)'
                  : 'Filter by tags'
            }
            title={
              activeTagCount > 0
                ? `Filtering by ${activeTagCount} tag${activeTagCount === 1 ? '' : 's'}`
                : isUntaggedFilter
                  ? 'Filtering: Untagged images'
                  : 'Filter by tags'
            }
          >
            <Tags size={16} strokeWidth={1.75} aria-hidden="true" />
            {activeTagCount > 0 ? <span className="toolbar-badge">{activeTagCount}</span> : null}
          </button>
        ) : null}
        {showFavoritesFilter ? (
          <button
            type="button"
            className={`toolbar-button toolbar-button-secondary toolbar-icon-button toolbar-favorites-button${favoritesOnly ? ' toolbar-button-active' : ''}`}
            onClick={onToggleFavoritesOnly}
            aria-label={favoritesTooltip}
            aria-pressed={favoritesOnly}
            title={favoritesTooltip}
          >
            <Star
              size={16}
              strokeWidth={1.75}
              fill={favoritesOnly ? 'currentColor' : 'none'}
              aria-hidden="true"
            />
            {favoriteCount > 0 ? <span className="toolbar-badge">{favoriteCount}</span> : null}
          </button>
        ) : null}
        {isCompact ? (
          <div className="toolbar-more-wrap" ref={moreWrapRef}>
            <button
              type="button"
              className={`toolbar-button toolbar-button-secondary toolbar-icon-button${isMoreOpen ? ' toolbar-button-active' : ''}`}
              onClick={() => setIsMoreOpen((prev) => !prev)}
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={isMoreOpen}
              title="More actions"
            >
              <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {isMoreOpen ? (
              <div className="theme-popover toolbar-more-popover" role="menu" aria-label="More actions">
                {/* Slim-tier dedup (§1.4): Grid view, Compare, Filter by tags and
                    the favorites filter are already visible right in the slim
                    top bar, so the More menu hides its duplicates there and
                    stays crisp and short. */}
                {!isSlim ? (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!loadedDirectoryPath}
                    onClick={() => {
                      setIsMoreOpen(false)
                      onToggleViewMode()
                    }}
                  >
                    Grid view
                  </button>
                ) : null}
                {!isSlim ? (
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Compare"
                    aria-pressed={viewMode === 'compare'}
                    title="Compare side by side (C)"
                    disabled={!canCompare}
                    className={viewMode === 'compare' ? 'toolbar-button-active' : undefined}
                    onClick={() => {
                      setIsMoreOpen(false)
                      onToggleCompare()
                    }}
                  >
                    Compare
                  </button>
                ) : null}
                {isSlim ? (
                  <>
                    <div className="toolbar-more-section" role="group" aria-label="Sort by">
                      <span className="toolbar-more-label">Sort by</span>
                      {sortOptions.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={sortField === option.value}
                          className={sortField === option.value ? 'toolbar-button-active' : undefined}
                          onClick={() => {
                            setIsMoreOpen(false)
                            onSortFieldChange(option.value)
                          }}
                        >
                          {option.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setIsMoreOpen(false)
                          onSortDirectionChange(sortDirection === 'asc' ? 'desc' : 'asc')
                        }}
                      >
                        {sortDirection === 'asc' ? 'Ascending — tap to reverse' : 'Descending — tap to reverse'}
                      </button>
                    </div>
                    <div className="toolbar-more-section" role="group" aria-label="Fit mode">
                      <span className="toolbar-more-label">Fit</span>
                      {fitOptions.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={fitMode === option.value}
                          className={fitMode === option.value ? 'toolbar-button-active' : undefined}
                          onClick={() => {
                            setIsMoreOpen(false)
                            onFitModeChange(option.value)
                          }}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasSelectedImage}
                  onClick={() => {
                    setIsMoreOpen(false)
                    onTogglePictureMode()
                  }}
                >
                  Picture mode
                </button>
                {hasTagIndex && !isSlim ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsMoreOpen(false)
                      onShowTagFilter()
                    }}
                  >
                    Filter by tags
                  </button>
                ) : null}
                {showFavoritesFilter && !isSlim ? (
                  <button
                    type="button"
                    role="menuitem"
                    aria-pressed={favoritesOnly}
                    title={favoritesTooltip}
                    className={favoritesOnly ? 'toolbar-button-active' : undefined}
                    onClick={() => {
                      setIsMoreOpen(false)
                      onToggleFavoritesOnly()
                    }}
                  >
                    {favoritesTooltip}
                  </button>
                ) : null}
                {onToggleExif ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsMoreOpen(false)
                      onToggleExif()
                    }}
                  >
                    Photo info
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsMoreOpen(false)
                    onShowSlideshowConfig()
                  }}
                >
                  Slideshow settings
                </button>
                {hasSelectedImage && supportsSharpen ? (
                  <div
                    className="toolbar-more-sharpen"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isSharpened}
                      className="toolbar-more-sharpen-toggle"
                      onClick={toggleSharpenFromSwitch}
                    >
                      <span>Sharpen</span>
                      <span className="toolbar-more-sharpen-readout">
                        {isSharpened ? `${displayStrength}%` : 'Off'}
                      </span>
                    </button>
                    <div className="toolbar-more-sharpen-slider">
                      <input
                        type="range"
                        className="sharpen-slider"
                        min={MIN_SHARPEN_STRENGTH}
                        max={MAX_SHARPEN_STRENGTH}
                        step={1}
                        value={displayStrength}
                        aria-label="Sharpen strength"
                        onChange={handleSharpenSliderChange}
                        onPointerUp={commitSharpenDraft}
                        onKeyUp={commitSharpenDraft}
                        onBlur={commitSharpenDraft}
                        onDoubleClick={resetSharpenStrength}
                      />
                    </div>
                  </div>
                ) : null}
                {isSlim && onThemeChange ? (
                  <div className="toolbar-more-section" role="group" aria-label="Theme">
                    <span className="toolbar-more-label">Theme</span>
                    {THEMES.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={entry.id === theme}
                        className={entry.id === theme ? 'toolbar-button-active' : undefined}
                        onClick={() => {
                          setIsMoreOpen(false)
                          onThemeChange(entry.id)
                        }}
                      >
                        <span
                          className="toolbar-more-swatch"
                          style={{ background: entry.swatch }}
                          aria-hidden="true"
                        />
                        {entry.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                {isSlim ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsMoreOpen(false)
                      onShowHelp()
                    }}
                  >
                    Help &amp; shortcuts
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {!isSlim && onThemeChange ? (
          <div className="toolbar-theme-wrap" ref={themeWrapRef}>
            <button
              type="button"
              className={`toolbar-button toolbar-button-secondary toolbar-icon-button toolbar-theme-button${isThemeOpen ? ' toolbar-button-active' : ''}`}
              onClick={() => setIsThemeOpen((prev) => !prev)}
              aria-label="Switch theme"
              aria-haspopup="menu"
              aria-expanded={isThemeOpen}
              title={`Theme: ${currentTheme.label} — ${currentTheme.description}`}
            >
              <Palette size={16} strokeWidth={1.75} aria-hidden="true" />
              <span
                className="toolbar-theme-dot"
                style={{ background: currentTheme.swatch }}
                aria-hidden="true"
              />
            </button>
            {isThemeOpen ? (
              <div className="theme-popover" role="menu" aria-label="Themes">
                {THEMES.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={entry.id === theme}
                    className={`theme-popover-item${entry.id === theme ? ' theme-popover-item-active' : ''}`}
                    onClick={() => {
                      setIsThemeOpen(false)
                      onThemeChange(entry.id)
                    }}
                  >
                    <span
                      className="theme-popover-swatch"
                      style={{ background: entry.swatch }}
                      aria-hidden="true"
                    />
                    <span className="theme-popover-text">
                      <span className="theme-popover-label">{entry.label}</span>
                      <span className="theme-popover-desc">{entry.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {!isSlim ? (
          <button
            type="button"
            className="toolbar-button toolbar-button-secondary toolbar-icon-button toolbar-help-button"
            onClick={onShowHelp}
            aria-label="Show help"
            title="Keyboard & mouse controls (F1 or ?)"
          >
            <HelpCircle size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </header>
  )
}

export default memo(Toolbar)
