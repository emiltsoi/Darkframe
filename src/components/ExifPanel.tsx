import { memo } from 'react'
import { Info, X } from 'lucide-react'
import Histogram from './Histogram'
import { useHistogram } from '../hooks/useHistogram'
import type { ExifMetadata, ImageItem } from '../types'
import type { HistogramData } from '../utils/histogram'
import {
  formatAperture,
  formatCameraName,
  formatColorProfile,
  formatExposureBias,
  formatFocalLength,
  formatShutterSpeed,
} from '../utils/exif'
import { formatDate, formatFileSize, formatResolution } from '../utils/format'

export type ExifData = ExifMetadata

interface ExifPanelProps {
  image: ImageItem | null
  exif: ExifData | null
  isLoading?: boolean
  isOpen: boolean
  onClose: () => void
  // Optional override: when provided the panel renders this histogram instead
  // of the live one from useHistogram (unit tests supply data directly, since
  // happy-dom has no createImageBitmap to decode thumbnails with).
  histogram?: HistogramData | null
}

function formatDateTaken(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return value
  }
  return parsed.toLocaleString()
}

function ExifPanel({
  image,
  exif,
  isLoading = false,
  isOpen,
  onClose,
  histogram: histogramOverride,
}: ExifPanelProps) {
  const liveHistogram = useHistogram(isOpen, image)
  const histogram = histogramOverride !== undefined ? histogramOverride : liveHistogram

  if (!isOpen || !image) {
    return null
  }

  const focalPill = exif?.focalLength != null ? formatFocalLength(exif.focalLength) : ''
  const focalFull = exif?.focalLength != null ? formatFocalLength(exif.focalLength, exif.focalLength35mm) : ''
  const aperturePill = exif?.aperture != null ? formatAperture(exif.aperture) : ''
  const shutterPill = exif?.shutterSpeed != null ? formatShutterSpeed(exif.shutterSpeed) : ''
  const isoPill = exif?.iso != null && Number.isFinite(exif.iso) && exif.iso > 0 ? `ISO ${exif.iso}` : ''
  const exposurePills = [
    focalPill ? { key: 'focal', label: focalPill, title: focalFull } : null,
    aperturePill ? { key: 'aperture', label: aperturePill, title: aperturePill } : null,
    shutterPill ? { key: 'shutter', label: shutterPill, title: shutterPill } : null,
    isoPill ? { key: 'iso', label: isoPill, title: isoPill } : null,
  ].filter((item): item is { key: string; label: string; title: string } => item !== null)

  const cameraName = exif ? formatCameraName(exif.make, exif.model) : ''
  const showFocalDetailRow = Boolean(
    exif &&
      exif.focalLength != null &&
      exif.focalLength35mm != null &&
      Math.round(exif.focalLength35mm) !== Math.round(exif.focalLength),
  )
  const exposureBiasText = exif?.exposureBias != null ? formatExposureBias(exif.exposureBias) : ''
  const colorProfile = exif?.colorSpace ? formatColorProfile(exif.colorSpace) : ''
  const cameraRows = exif
    ? [
        cameraName ? { label: 'Camera', value: cameraName } : null,
        exif.lens?.trim() ? { label: 'Lens', value: exif.lens.trim() } : null,
        showFocalDetailRow ? { label: 'Focal Length', value: focalFull } : null,
        exposureBiasText ? { label: 'Exposure Bias', value: exposureBiasText } : null,
        exif.dateTaken?.trim() ? { label: 'Date Taken', value: formatDateTaken(exif.dateTaken.trim()) } : null,
        colorProfile ? { label: 'Color Profile', value: colorProfile } : null,
      ].filter((row): row is { label: string; value: string } => row !== null)
    : []

  const hasExifContent = exposurePills.length > 0 || cameraRows.length > 0

  return (
    <>
      {/* Bottom-sheet scrim (docs/MOBILE-SAFARI-DESIGN.md §5.5): the
          translucent click-outside backdrop under the <= 768px sheet. Hidden
          above that breakpoint, where the panel stays a side drawer. It stops
          pointer propagation so scrolling the sheet never pans the photo
          behind it (§6). */}
      <div
        className="exif-scrim"
        aria-hidden="true"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={onClose}
      />
      <aside
        className="exif-panel"
        role="complementary"
        aria-label="Photo information"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <span className="exif-grabber" aria-hidden="true" />
        <div className="exif-panel-header">
          <div className="exif-panel-title">
            <Info size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Photo Info</span>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            aria-label="Close photo info"
            title="Close photo info"
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="exif-panel-body">
          {histogram ? <Histogram data={histogram} /> : null}
          {isLoading ? (
            <div className="exif-loading" role="status">Reading EXIF…</div>
          ) : !hasExifContent ? (
            <div className="exif-empty">No EXIF camera metadata</div>
          ) : (
            <>
              {exposurePills.length > 0 ? (
                <div className="exif-exposure-grid" aria-label="Exposure settings">
                  {exposurePills.map((pill) => (
                    <span key={pill.key} className="exif-exposure-pill" title={pill.title}>
                      {pill.label}
                    </span>
                  ))}
                </div>
              ) : null}

              {cameraRows.length > 0 ? (
                <section className="exif-section" aria-label="Camera details">
                  <h3 className="exif-section-title">Camera</h3>
                  <dl className="exif-rows">
                    {cameraRows.map((row) => (
                      <div key={row.label} className="exif-row">
                        <dt className="exif-label">{row.label}</dt>
                        <dd className="exif-value" title={row.value}>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null}
            </>
          )}

          <section className="exif-section" aria-label="File details">
            <h3 className="exif-section-title">File</h3>
            <dl className="exif-rows">
              <div className="exif-row">
                <dt className="exif-label">Filename</dt>
                <dd className="exif-value" title={image.name}>{image.name}</dd>
              </div>
              <div className="exif-row">
                <dt className="exif-label">Dimensions</dt>
                <dd className="exif-value exif-value-mono">{formatResolution(image)}</dd>
              </div>
              <div className="exif-row">
                <dt className="exif-label">File Size</dt>
                <dd className="exif-value exif-value-mono">{formatFileSize(image.size)}</dd>
              </div>
              <div className="exif-row">
                <dt className="exif-label">Modified</dt>
                <dd className="exif-value">{formatDate(image.modifiedTime)}</dd>
              </div>
              <div className="exif-row">
                <dt className="exif-label">Type</dt>
                <dd className="exif-value exif-value-mono">{image.mimeType}</dd>
              </div>
            </dl>
          </section>
        </div>
      </aside>
    </>
  )
}

// Memoized: the Viewer re-renders for its own state (stage size, checkerboard)
// far more often than the EXIF inputs change, and its props are stable across
// those renders.
export default memo(ExifPanel)
