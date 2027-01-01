import { memo } from 'react'

interface TitleBarProps {
  title: string
  isHidden?: boolean
}

// Concept C brand mark at 14px: the rounded darkroom slide-frame outer border
// in currentColor, plus the recessed dark aperture with its warm accent
// highlight stroke. Inline SVG (not lucide) so the mark stays pixel-crisp at
// title-bar size and echoes build/icon.png exactly.
function BrandMark() {
  return (
    <svg
      className="titlebar-mark"
      width={14}
      height={14}
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <rect x="1" y="1" width="12" height="12" rx="3" stroke="currentColor" strokeWidth="1.5" />
      <rect
        x="3.5"
        y="4.5"
        width="7"
        height="5"
        rx="1.5"
        fill="rgba(0, 0, 0, 0.55)"
        stroke="var(--color-accent)"
        strokeWidth="1"
      />
    </svg>
  )
}

function TitleBar({ title, isHidden = false }: TitleBarProps) {
  if (isHidden) {
    return null
  }

  const trimmedTitle = title.trim()
  const showDetail = trimmedTitle.length > 0 && trimmedTitle !== 'Darkframe'

  return (
    <div className="titlebar">
      <div className="titlebar-brand">
        <BrandMark />
        <span className="titlebar-app-name">Darkframe</span>
      </div>
      {showDetail && (
        <>
          <span className="titlebar-separator" aria-hidden="true">—</span>
          <span className="titlebar-title" title={trimmedTitle}>
            {trimmedTitle}
          </span>
        </>
      )}
    </div>
  )
}

export default memo(TitleBar)
