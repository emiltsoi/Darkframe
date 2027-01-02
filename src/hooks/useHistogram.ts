import { useEffect, useRef, useState } from 'react'
import type { ImageItem } from '../types'
import { computeHistogramFromRgba, type HistogramData } from '../utils/histogram'
import { getThumbnailUrl } from '../utils/urls'

// Live histogram for the Darkroom Inspector. Zero work while the Photo Info
// panel is closed; while open it samples the already-cached 320x240 thumbnail
// over pbthumb:// (CORS-enabled, CSP-allowed) and bins it client-side, so the
// whole feature costs no extra IPC channel.
const LRU_LIMIT = 64
const MAX_SAMPLE = 256

// Module-level LRU so navigating back to a photo shows its histogram instantly.
// Keyed on the full content identity (path + mtime + size): an overwritten
// file simply misses and recomputes.
const cache = new Map<string, HistogramData | null>()

function cacheGet(key: string): HistogramData | null | undefined {
  if (!cache.has(key)) return undefined
  const value = cache.get(key) as HistogramData | null
  // Refresh recency: delete + set moves the entry to the back of the Map.
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheSet(key: string, value: HistogramData | null): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > LRU_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

// Fetches the thumbnail, decodes it and bins it onto a reusable offscreen
// canvas capped at 256x256. Returns null when the environment cannot decode
// (no createImageBitmap / no 2D context, e.g. happy-dom unit tests).
async function loadHistogram(
  image: ImageItem,
  canvasRef: { current: HTMLCanvasElement | null },
  signal: AbortSignal,
): Promise<HistogramData | null> {
  if (typeof createImageBitmap !== 'function') return null
  const response = await fetch(getThumbnailUrl(image), { signal })
  // A navigation that landed mid-fetch must not touch the shared canvas or
  // the cache: the user has already moved on.
  if (signal.aborted) return null
  if (!response.ok) return null
  const blob = await response.blob()
  if (signal.aborted) return null
  const bitmap = await createImageBitmap(blob)
  if (signal.aborted) {
    bitmap.close?.()
    return null
  }
  try {
    if (typeof document === 'undefined') return null
    const width = Math.min(bitmap.width, MAX_SAMPLE)
    const height = Math.min(bitmap.height, MAX_SAMPLE)
    if (!canvasRef.current) canvasRef.current = document.createElement('canvas')
    const canvas = canvasRef.current
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, width, height)
    const { data } = ctx.getImageData(0, 0, width, height)
    return computeHistogramFromRgba(data)
  } finally {
    bitmap.close?.()
  }
}

export function useHistogram(isOpen: boolean, image: ImageItem | null): HistogramData | null {
  const [histogram, setHistogram] = useState<HistogramData | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (!isOpen || !image) {
      setHistogram(null)
      return
    }
    // Phase A placeholder (metadata not streamed yet): the path|0|0 key
    // would fetch and cache a duplicate histogram before Phase B hydrates
    // the real one — wait for the metadata.
    if (image.metadataPending === true) {
      setHistogram(null)
      return
    }
    const key = `${image.path}|${image.modifiedTime}|${image.size}`
    const cached = cacheGet(key)
    if (cached !== undefined) {
      setHistogram(cached)
      return
    }
    setHistogram(null)
    // Rapid arrow navigation aborts the in-flight fetch instead of letting a
    // stale thumbnail land after the user has already moved on.
    const controller = new AbortController()
    let active = true
    loadHistogram(image, canvasRef, controller.signal)
      .then((data) => {
        if (!active) return
        cacheSet(key, data)
        setHistogram(data)
      })
      .catch(() => {
        if (!active) return
        setHistogram(null)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [isOpen, image])

  return histogram
}
