import { memo } from 'react'
import { Columns2, Download, Info, RotateCw, Star, Tag } from 'lucide-react'

/**
 * Mobile Loupe bottom culling bar (docs/MOBILE-SAFARI-DESIGN.md §5.2).
 *
 * Six 44×44 thumb targets docked at the bottom of the viewer: Favorite, Tag,
 * Compare, Info, Rotate, Download. App renders it only in web + touch + Loupe
 * with a selected image and the immersive chrome visible, so this component
 * never has to re-derive that gate — it only decides which buttons a
 * read-only server may see (§6): Favorite and Tag are writes, Compare / Info /
 * Rotate / Download stay.
 */
interface MobileActionBarProps {
  /** Selected image name, used in the button titles so the bar reads as
   *  "what this acts on" on a phone where tooltips are otherwise absent. */
  imageName: string
  isFavorite: boolean
  /** Tag count on the selected image: drives the small count dot. */
  tagCount: number
  /** Compare needs at least two filtered images (§5.2). */
  canCompare: boolean
  isExifOpen: boolean
  /** Read-only server: hides the two write actions. */
  readOnly: boolean
  onToggleFavorite: () => void
  onEditTags: () => void
  onCompare: () => void
  onToggleInfo: () => void
  onRotate: () => void
  onDownload: () => void
}

function MobileActionBar({
  imageName,
  isFavorite,
  tagCount,
  canCompare,
  isExifOpen,
  readOnly,
  onToggleFavorite,
  onEditTags,
  onCompare,
  onToggleInfo,
  onRotate,
  onDownload,
}: MobileActionBarProps) {
  return (
    <div className="mobile-action-bar" role="toolbar" aria-label="Photo actions">
      {!readOnly ? (
        <button
          type="button"
          className={`mobile-action-btn${isFavorite ? ' mobile-action-btn-active mobile-action-btn-favorite' : ''}`}
          aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          aria-pressed={isFavorite}
          title={`Favorite — ${imageName}`}
          onClick={onToggleFavorite}
        >
          <Star
            size={20}
            strokeWidth={1.75}
            fill={isFavorite ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
        </button>
      ) : null}
      {!readOnly ? (
        <button
          type="button"
          className="mobile-action-btn"
          aria-label="Edit tags"
          title={`Tags — ${imageName}`}
          onClick={onEditTags}
        >
          <Tag size={20} strokeWidth={1.75} aria-hidden="true" />
          {tagCount > 0 ? <span className="mobile-action-dot" aria-hidden="true" /> : null}
        </button>
      ) : null}
      <button
        type="button"
        className="mobile-action-btn"
        aria-label="Compare"
        title="Compare side by side"
        disabled={!canCompare}
        onClick={onCompare}
      >
        <Columns2 size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`mobile-action-btn${isExifOpen ? ' mobile-action-btn-active' : ''}`}
        aria-label="Toggle photo info"
        aria-pressed={isExifOpen}
        title="Photo info"
        onClick={onToggleInfo}
      >
        <Info size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="mobile-action-btn"
        aria-label="Rotate 90 degrees clockwise"
        title="Rotate 90° clockwise"
        onClick={onRotate}
      >
        <RotateCw size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="mobile-action-btn"
        aria-label="Download original"
        title="Download original"
        onClick={onDownload}
      >
        <Download size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  )
}

// Memoized: App re-renders for unrelated root state (toasts, dialogs, drag
// flags); the bar's inputs change only with the selection or the EXIF panel.
export default memo(MobileActionBar)