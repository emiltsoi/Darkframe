import type { ExifMetadata } from './types.js'

// Lazy exifr loader — same contract as getSharp() in thumbnail-cache.ts:
// exifr (1.17 MB) loads on the first EXIF request rather than at startup,
// the resolved instance is cached, and a failed load is not memoised so the
// next request retries. `loader` is a test seam for the rejection path.
type ExifrModule = typeof import('exifr')
type ExifrInstance = ExifrModule['default']
type ExifrLoader = () => Promise<ExifrInstance>

let cachedExifr: ExifrInstance | null = null
let pendingExifr: Promise<ExifrInstance> | null = null

export function getExifr(
  loader: ExifrLoader = async () =>
    // exifr ships CJS with a hand-rolled d.ts; under NodeNext interop the
    // namespace's .default is typed as the whole namespace, so narrow it to
    // the declared default-export shape. At runtime .default is the exifr
    // object (parse, gps, ...).
    ((await import('exifr')).default as unknown as ExifrInstance),
): Promise<ExifrInstance> {
  if (cachedExifr) {
    return Promise.resolve(cachedExifr)
  }
  if (!pendingExifr) {
    pendingExifr = loader().then(
      (exifr) => {
        cachedExifr = exifr
        pendingExifr = null
        return exifr
      },
      (error: unknown) => {
        pendingExifr = null
        throw error
      },
    )
  }
  return pendingExifr
}

const EXIF_PARSE_OPTIONS = {
  tiff: true,
  exif: true,
  icc: true,
  xmp: false,
  iptc: false,
  jfif: false,
  ihdr: false,
  translateValues: false,
} as const

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return value
}

function resolveColorSpace(profileDescription: unknown, colorSpace: unknown): string | null {
  const iccName = toTrimmedString(profileDescription)
  if (iccName) {
    return iccName
  }
  if (colorSpace === 1) {
    return 'sRGB'
  }
  if (colorSpace === 65535) {
    return 'Uncalibrated'
  }
  return toTrimmedString(colorSpace)
}

function resolveDateTaken(dateTimeOriginal: unknown, createDate: unknown): string | null {
  const candidate = dateTimeOriginal ?? createDate
  if (candidate instanceof Date && !Number.isNaN(candidate.getTime())) {
    return candidate.toISOString()
  }
  return null
}

function resolveIso(value: unknown): number | null {
  if (Array.isArray(value)) {
    return toFiniteNumber(value[0])
  }
  return toFiniteNumber(value)
}

export async function readExifMetadata(filePath: string): Promise<ExifMetadata | null> {
  try {
    const exifr = await getExifr()
    const raw = (await exifr.parse(filePath, EXIF_PARSE_OPTIONS)) as Record<string, unknown> | undefined | null
    if (!raw || typeof raw !== 'object') {
      return null
    }

    const make = toTrimmedString(raw.Make)
    let model = toTrimmedString(raw.Model)
    if (make && model && model.toLowerCase().startsWith(make.toLowerCase())) {
      const stripped = model.slice(make.length).trim()
      if (stripped.length > 0) {
        model = stripped
      }
    }
    const lens = toTrimmedString(raw.LensModel)
    const focalLength = toFiniteNumber(raw.FocalLength)
    const focalLength35mm = toFiniteNumber(raw.FocalLengthIn35mmFormat)
    const aperture = toFiniteNumber(raw.FNumber)
    const shutterSpeed = toFiniteNumber(raw.ExposureTime)
    const iso = resolveIso(raw.ISO)
    const exposureBias = toFiniteNumber(raw.ExposureCompensation)
    const dateTaken = resolveDateTaken(raw.DateTimeOriginal, raw.CreateDate)
    const colorSpace = resolveColorSpace(raw.ProfileDescription, raw.ColorSpace)
    const orientation = toFiniteNumber(raw.Orientation)

    const hasMeaningfulField =
      make !== null ||
      model !== null ||
      lens !== null ||
      focalLength !== null ||
      aperture !== null ||
      shutterSpeed !== null ||
      iso !== null ||
      dateTaken !== null ||
      colorSpace !== null

    if (!hasMeaningfulField) {
      return null
    }

    return {
      make,
      model,
      lens,
      focalLength,
      focalLength35mm,
      aperture,
      shutterSpeed,
      iso,
      exposureBias,
      dateTaken,
      colorSpace,
      orientation,
    }
  } catch {
    return null
  }
}
