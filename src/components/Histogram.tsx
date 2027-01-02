import { memo, useMemo, useState } from 'react'
import { buildHistogramPath, type HistogramData } from '../utils/histogram'

type HistogramMode = 'rgb' | 'luma'

const VIEW_WIDTH = 256
const VIEW_HEIGHT = 80

interface HistogramProps {
  data: HistogramData
}

// Minimal darkroom chart: translucent RGB area fills under a light luminance
// hairline (screen-blended), or a neutral luma fill with a bright top stroke.
// Clicking anywhere on the chart toggles the mode; the corner label and the
// clipping dots report state without stealing layout space.
function Histogram({ data }: HistogramProps) {
  const [mode, setMode] = useState<HistogramMode>('rgb')
  const toggleMode = () => setMode((prev) => (prev === 'rgb' ? 'luma' : 'rgb'))

  // Paths memoized per (data, mode) and built ONLY for the active mode: the
  // old code rebuilt all six paths on every render, including a duplicate
  // identical buildHistogramPath(data.luma, ...) for fill and stroke.
  const paths = useMemo(() => {
    if (mode === 'rgb') {
      return {
        kind: 'rgb' as const,
        rgbRed: buildHistogramPath(data.r, data.maxChannel, VIEW_WIDTH, VIEW_HEIGHT),
        rgbGreen: buildHistogramPath(data.g, data.maxChannel, VIEW_WIDTH, VIEW_HEIGHT),
        rgbBlue: buildHistogramPath(data.b, data.maxChannel, VIEW_WIDTH, VIEW_HEIGHT),
        lumaHairline: buildHistogramPath(data.luma, data.maxLuma, VIEW_WIDTH, VIEW_HEIGHT, false),
      }
    }
    return {
      kind: 'luma' as const,
      lumaFill: buildHistogramPath(data.luma, data.maxLuma, VIEW_WIDTH, VIEW_HEIGHT),
      lumaStroke: buildHistogramPath(data.luma, data.maxLuma, VIEW_WIDTH, VIEW_HEIGHT, false),
    }
  }, [data, mode])

  return (
    <div className="histogram-card">
      <button
        type="button"
        className="histogram-toggle"
        aria-label="Toggle histogram mode"
        title={
          mode === 'rgb'
            ? 'Histogram: RGB channels — click for luminance'
            : 'Histogram: luminance — click for RGB channels'
        }
        onClick={toggleMode}
      >
        <svg
          className="histogram-svg"
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <line className="histogram-guide" x1={64} y1={0} x2={64} y2={VIEW_HEIGHT} />
          <line className="histogram-guide" x1={128} y1={0} x2={128} y2={VIEW_HEIGHT} />
          <line className="histogram-guide" x1={192} y1={0} x2={192} y2={VIEW_HEIGHT} />
          {paths.kind === 'rgb' ? (
            <>
              <path className="histogram-fill histogram-fill-r" d={paths.rgbRed} />
              <path className="histogram-fill histogram-fill-g" d={paths.rgbGreen} />
              <path className="histogram-fill histogram-fill-b" d={paths.rgbBlue} />
              <path className="histogram-hairline" d={paths.lumaHairline} />
            </>
          ) : (
            <>
              <path className="histogram-fill-luma" d={paths.lumaFill} />
              <path className="histogram-stroke-luma" d={paths.lumaStroke} />
            </>
          )}
        </svg>
        <span className="histogram-mode-label">{mode === 'rgb' ? 'RGB' : 'Luma'}</span>
      </button>
      {data.shadowsClipped ? (
        <span className="histogram-clip histogram-clip-shadows" title="Shadow clipping (>1% pure black)" />
      ) : null}
      {data.highlightsClipped ? (
        <span className="histogram-clip histogram-clip-highlights" title="Highlight clipping (>1% pure white)" />
      ) : null}
    </div>
  )
}

export default memo(Histogram)
