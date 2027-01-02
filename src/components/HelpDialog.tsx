import { useEffect, useState, type ReactNode } from 'react'
import Modal from './Modal'

interface HelpDialogProps {
  isOpen: boolean
  onClose: () => void
  // Web mode (design doc §4.4): hide the desktop-only Rename (F2) and Trash
  // (Del) rows. readOnly additionally hides the tag/favorite write rows.
  isWebMode?: boolean
  readOnly?: boolean
  /** WebKit sharpen gating (docs/IPHONE-DUO-POLISH-AND-SUBFOLDERS-DESIGN.md
   *  §2.2): App passes false when supportsSvgSharpen() is false, hiding the
   *  'Toggle sharpen' row. Defaults true so existing compositions stay
   *  unchanged. */
  supportsSharpen?: boolean
}

interface ShortcutRow {
  label: string
  keys: ReactNode
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>
}

const keyboardShortcuts: ShortcutRow[] = [
  {
    label: 'Previous / Next picture',
    keys: (
      <>
        <Kbd>←</Kbd> <Kbd>→</Kbd> / <Kbd>PgUp</Kbd> <Kbd>PgDn</Kbd>
      </>
    ),
  },
  {
    label: 'First / Last picture',
    keys: (
      <>
        <Kbd>Home</Kbd> / <Kbd>End</Kbd>
      </>
    ),
  },
  {
    label: 'Toggle grid view',
    keys: <Kbd>G</Kbd>,
  },
  {
    label: 'Compare side by side',
    keys: <Kbd>C</Kbd>,
  },
  {
    label: 'Switch active pane (in compare)',
    keys: <Kbd>Tab</Kbd>,
  },
  {
    label: 'Swap left & right (in compare)',
    keys: <Kbd>X</Kbd>,
  },
  {
    label: 'Toggle sync zoom & pan (in compare)',
    keys: <Kbd>L</Kbd>,
  },
  {
    label: 'Open image in viewer (in grid)',
    keys: <Kbd>Enter</Kbd>,
  },
  {
    label: 'Grid: move up / down a row',
    keys: (
      <>
        <Kbd>↑</Kbd> <Kbd>↓</Kbd>
      </>
    ),
  },
  {
    label: 'Toggle fullscreen',
    keys: <Kbd>F</Kbd>,
  },
  {
    label: 'Toggle picture mode',
    keys: <Kbd>P</Kbd>,
  },
  {
    label: 'Rotate 90° clockwise',
    keys: <Kbd>R</Kbd>,
  },
  {
    label: 'Rotate 90° counter-clockwise',
    keys: (
      <>
        <Kbd>Shift</Kbd> + <Kbd>R</Kbd>
      </>
    ),
  },
  {
    label: 'Toggle photo info',
    keys: <Kbd>I</Kbd>,
  },
  {
    label: 'Toggle sharpen',
    keys: <Kbd>S</Kbd>,
  },
  {
    label: 'Edit tags',
    keys: <Kbd>T</Kbd>,
  },
  {
    label: 'Filter by tags',
    keys: (
      <>
        <Kbd>Shift</Kbd> + <Kbd>T</Kbd>
      </>
    ),
  },
  {
    label: 'Toggle favorite',
    keys: (
      <>
        <Kbd>Shift</Kbd> + <Kbd>F</Kbd>
      </>
    ),
  },
  {
    label: 'Filter by filename',
    keys: <Kbd>/</Kbd>,
  },
  {
    label: 'Select all images',
    keys: (
      <>
        <Kbd>Ctrl</Kbd> + <Kbd>A</Kbd>
      </>
    ),
  },
  {
    label: 'Copy image',
    keys: (
      <>
        <Kbd>Ctrl</Kbd> + <Kbd>C</Kbd>
      </>
    ),
  },
  {
    label: 'Rename image',
    keys: <Kbd>F2</Kbd>,
  },
  {
    label: 'Move to Trash',
    keys: <Kbd>Del</Kbd>,
  },
  {
    label: 'Start / Pause slideshow',
    keys: <Kbd>Space</Kbd>,
  },
  {
    label: 'Stop slideshow / exit fullscreen / exit picture mode',
    keys: <Kbd>Esc</Kbd>,
  },
  {
    label: 'Actual / Fit Width / Fit Height / Fit Screen',
    keys: (
      <>
        <Kbd>1</Kbd> <Kbd>2</Kbd> <Kbd>3</Kbd> <Kbd>4</Kbd>
      </>
    ),
  },
  {
    label: 'Show this help',
    keys: (
      <>
        <Kbd>F1</Kbd> or <Kbd>?</Kbd>
      </>
    ),
  },
]

const pointerShortcuts: ShortcutRow[] = [
  {
    label: 'Previous / Next picture',
    keys: <Kbd>Wheel</Kbd>,
  },
  {
    label: 'Zoom in / out',
    keys: (
      <>
        <Kbd>Ctrl</Kbd> + <Kbd>Scroll</Kbd>
      </>
    ),
  },
  {
    label: 'Toggle zoom at cursor',
    keys: <Kbd>Double-click</Kbd>,
  },
  {
    label: 'Pan while zoomed',
    keys: <Kbd>Wheel</Kbd>,
  },
  {
    label: 'Pan horizontally while zoomed',
    keys: (
      <>
        <Kbd>Shift</Kbd> + <Kbd>Wheel</Kbd>
      </>
    ),
  },
  {
    label: 'Pan oversized image',
    keys: <Kbd>Drag / 1-finger drag</Kbd>,
  },
  {
    label: 'Zoom',
    keys: <Kbd>Pinch</Kbd>,
  },
  {
    label: 'Select picture',
    keys: <Kbd>Click thumbnail</Kbd>,
  },
  {
    label: 'Image actions menu',
    keys: <Kbd>Right-click</Kbd>,
  },
]

const fileShortcuts: ShortcutRow[] = [
  {
    label: 'Drag & drop a folder or image anywhere to open it',
    keys: <Kbd>Drop</Kbd>,
  },
  {
    label: 'Type a path and press Enter, or use File → Open',
    keys: <Kbd>Enter</Kbd>,
  },
  {
    label: 'Show the menu bar',
    keys: <Kbd>Alt</Kbd>,
  },
]

function ShortcutSection({ title, rows }: { title: string; rows: ShortcutRow[] }) {
  return (
    <section className="help-section">
      <h3>{title}</h3>
      {rows.map((row) => (
        <div key={row.label} className="help-shortcut-row">
          <span className="help-shortcut-label">{row.label}</span>
          <span className="help-shortcut-keys">{row.keys}</span>
        </div>
      ))}
    </section>
  )
}

// Module-level cache: the dialog unmounts when closed, so without this every
// reopen would re-run the getVersion() IPC and flicker the version line.
let cachedAppVersion: string | null = null

export default function HelpDialog({ isOpen, onClose, isWebMode = false, readOnly = false, supportsSharpen = true }: HelpDialogProps) {
  const [version, setVersion] = useState(cachedAppVersion ?? '')

  useEffect(() => {
    if (!isOpen) {
      return
    }
    if (cachedAppVersion) {
      setVersion(cachedAppVersion)
      return
    }
    let cancelled = false
    void window.pictureBrowserAPI
      ?.getVersion()
      .then((fetched) => {
        // Don't sticky-cache empty or fallback 'unknown' (e.g. transient
        // web-mode config failure) so reopening the dialog can retry.
        if (fetched && fetched !== 'unknown') {
          cachedAppVersion = fetched
        }
        if (!cancelled) {
          setVersion(fetched)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isOpen])

  if (!isOpen) {
    return null
  }

  // Web-mode filtering (§4.4): drop the desktop-only file-management rows and,
  // under readOnly, the tag/favorite write rows.
  const hiddenLabels = new Set<string>()
  if (isWebMode) {
    hiddenLabels.add('Rename image')
    hiddenLabels.add('Move to Trash')
  }
  if (readOnly) {
    hiddenLabels.add('Edit tags')
    hiddenLabels.add('Toggle favorite')
  }
  if (!supportsSharpen) {
    hiddenLabels.add('Toggle sharpen')
  }
  const keyboardRows = keyboardShortcuts.filter((row) => !hiddenLabels.has(row.label))

  return (
    <Modal title="Controls" onClose={onClose}>
      <div className="help-grid">
        <ShortcutSection title="Keyboard" rows={keyboardRows} />
        <ShortcutSection title="Mouse & Touch" rows={pointerShortcuts} />
        <ShortcutSection title="Opening files" rows={fileShortcuts} />
      </div>
      {version && <p className="help-version">Darkframe v{version}</p>}
    </Modal>
  )
}
