import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ChevronRight, CornerUpLeft, Folder, FolderOpen } from 'lucide-react'
import { useFocusTrap } from '../hooks/useFocusTrap'
import type { DirectoryListing, SubdirectoryEntry } from '../api/web-bridge'

// Server Folder Browser modal (design doc §4.3): the web-mode replacement for
// the native Open Folder dialog. Triggered by the Toolbar Browse button
// (Ctrl+O) and the empty-state Open Folder action. Breadcrumbs start at
// rootLabel, the Up button is disabled at '/', and the list is fully keyboard
// driven (↑/↓/Enter/Backspace/Escape) with an "Open this folder" primary.

interface FolderBrowserModalProps {
  isOpen: boolean
  rootLabel?: string
  initialPath?: string
  onClose: () => void
  onOpen: (path: string) => void
  listSubdirectories: (path: string) => Promise<DirectoryListing>
  /** Coarse primary pointer (docs/IPHONE-DUO-POLISH-AND-SUBFOLDERS-DESIGN.md
   *  §4.3): a single tap on a folder item drills straight in instead of
   *  requiring the desktop double-click. Desktop keeps single-click highlight
   *  + double-click / Enter drill-in. */
  isTouch?: boolean
}

// Clickable breadcrumb segments for a virtual POSIX path, rooted at rootLabel.
function browserSegments(path: string, rootLabel?: string): Array<{ path: string; label: string }> {
  const normalized = path.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean)
  const segments: Array<{ path: string; label: string }> = []
  segments.push({ path: '/', label: rootLabel && rootLabel.length > 0 ? rootLabel : 'Root' })
  let current = ''
  for (const part of parts) {
    current = `${current}/${part}`
    segments.push({ path: current, label: part })
  }
  return segments
}

function parentOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  if (lastSlash <= 0) {
    return '/'
  }
  return normalized.slice(0, lastSlash)
}

export default function FolderBrowserModal({
  isOpen,
  rootLabel,
  initialPath,
  onClose,
  onOpen,
  listSubdirectories,
  isTouch = false,
}: FolderBrowserModalProps) {
  const dialogRef = useFocusTrap(isOpen, onClose)
  const [currentPath, setCurrentPath] = useState('/')
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  // Reset to the entry path every time the modal opens.
  useEffect(() => {
    if (isOpen) {
      setCurrentPath(initialPath && initialPath.startsWith('/') ? initialPath : '/')
    }
  }, [isOpen, initialPath])

  // Load the child folders of the current path.
  useEffect(() => {
    if (!isOpen) {
      return
    }
    let cancelled = false
    setIsLoading(true)
    setError('')
    setHighlightedIndex(-1)
    void listSubdirectories(currentPath)
      .then((result) => {
        if (cancelled) return
        setListing(result)
        setCurrentPath(result.path)
      })
      .catch((loadError) => {
        if (cancelled) return
        setListing(null)
        setError(loadError instanceof Error ? loadError.message : 'Could not list this folder.')
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, currentPath, listSubdirectories])

  const dirs = useMemo<SubdirectoryEntry[]>(() => listing?.dirs ?? [], [listing])
  const segments = useMemo(() => browserSegments(currentPath, rootLabel), [currentPath, rootLabel])
  const isAtRoot = currentPath === '/'

  const navigateTo = useCallback((path: string) => {
    setCurrentPath(path)
  }, [])

  const goUp = useCallback(() => {
    if (!isAtRoot) {
      setCurrentPath(parentOf(currentPath))
    }
  }, [currentPath, isAtRoot])

  const drillIn = useCallback((entry: SubdirectoryEntry) => {
    setCurrentPath(entry.path)
  }, [])

  const openCurrent = useCallback(() => {
    onOpen(currentPath)
  }, [currentPath, onOpen])

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightedIndex((index) => (dirs.length === 0 ? -1 : index < 0 ? 0 : (index + 1) % dirs.length))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightedIndex((index) => (dirs.length === 0 ? -1 : index <= 0 ? dirs.length - 1 : index - 1))
        return
      }
      if (event.key === 'Enter') {
        // Tabbing to Cancel / the × / a breadcrumb and pressing Enter must
        // activate that button, not open the folder.
        if (event.target instanceof HTMLElement && event.target.closest('button:not(.folder-browser-item)')) {
          return
        }
        event.preventDefault()
        const highlighted = highlightedIndex >= 0 ? dirs[highlightedIndex] : undefined
        if (highlighted) {
          drillIn(highlighted)
        } else {
          openCurrent()
        }
        return
      }
      if (event.key === 'Backspace') {
        event.preventDefault()
        goUp()
        return
      }
      // Escape is owned by the focus trap; everything else is ignored.
    },
    [dirs, highlightedIndex, drillIn, openCurrent, goUp],
  )

  if (!isOpen) {
    return null
  }

  return (
    <div className="help-overlay folder-browser-overlay" onClick={onClose}>
      <div
        className="help-dialog folder-browser-dialog"
        ref={dialogRef}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Open folder"
        onKeyDown={handleKeyDown}
      >
        <div className="help-dialog-header">
          <h2>Open Folder</h2>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close"
            title="Close (Esc)"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <div className="folder-browser-toolbar">
          <button
            type="button"
            className="folder-browser-up"
            onClick={goUp}
            disabled={isAtRoot}
            aria-label="Up one level"
            title="Up one level"
          >
            <CornerUpLeft size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <nav className="folder-browser-breadcrumb" aria-label="Folder path">
            {segments.map((segment, index) => (
              <span key={segment.path} className="folder-browser-crumb-wrap">
                {index > 0 ? (
                  <ChevronRight size={12} strokeWidth={1.75} className="folder-browser-crumb-sep" aria-hidden="true" />
                ) : null}
                <button
                  type="button"
                  className={`folder-browser-crumb${segment.path === currentPath ? ' folder-browser-crumb-active' : ''}`}
                  title={segment.path}
                  onClick={() => navigateTo(segment.path)}
                >
                  {segment.label}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div
          className="folder-browser-list"
          ref={listRef}
          role="listbox"
          aria-label="Subfolders"
          tabIndex={0}
        >
          {isLoading ? (
            <div className="folder-browser-status">Loading…</div>
          ) : error ? (
            <div className="folder-browser-status folder-browser-error" role="alert">
              {error}
            </div>
          ) : dirs.length === 0 ? (
            <div className="folder-browser-status">This folder has no subfolders.</div>
          ) : (
            dirs.map((entry, index) => (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={index === highlightedIndex}
                className={`folder-browser-item${index === highlightedIndex ? ' folder-browser-item-active' : ''}`}
                onMouseEnter={() => setHighlightedIndex(index)}
                onDoubleClick={() => drillIn(entry)}
                onClick={() => {
                  // Touch (§4.3): one tap drills in — double-tapping a folder
                  // on a phone is awkward. Desktop keeps highlight-only.
                  if (isTouch) {
                    drillIn(entry)
                    return
                  }
                  setHighlightedIndex(index)
                }}
              >
                <Folder size={15} strokeWidth={1.75} aria-hidden="true" />
                <span className="folder-browser-item-name">{entry.name}</span>
              </button>
            ))
          )}
        </div>

        <div className="folder-browser-actions">
          <button
            type="button"
            className="empty-state-action empty-state-action-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="empty-state-action folder-browser-open"
            onClick={openCurrent}
          >
            <FolderOpen size={15} strokeWidth={1.75} aria-hidden="true" />
            Open this folder
          </button>
        </div>
      </div>
    </div>
  )
}
