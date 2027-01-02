import { useEffect, useRef } from 'react'
import type { ImageItem } from '../types'
import { previewWarmOrder } from '../utils/warm-order'

/**
 * Asks the main process to generate screen-size previews in the background,
 * so a cold album becomes a warm album while the user browses. Candidates are
 * ordered by distance from the current position; the heavy lifting (existence
 * checks, generation, prioritization) all lives in the main process — see
 * electron/warming.ts for why. Each position change sends a fresh list, which
 * atomically supersedes the previous walk there, so warming always follows
 * the user and no cancellation bookkeeping is needed here.
 *
 * The effect keys on a cheap content signature — position, list length, the
 * pending-metadata count, and the size/modifiedTime sums — instead of the
 * `images` array identity: a metadata batch replaces every item object, and
 * re-running the full candidate walk plus signature join per batch was the
 * churn. While the metadata stream is in flight the warmer skips entirely;
 * the settled state re-triggers it.
 *
 * `enabled` gates the whole walk: App passes `viewMode !== 'grid'` so browsing a
 * 1,000-photo contact sheet never warms 2560px full-screen previews while the
 * user is only looking at 320×240 thumbnails.
 */
export function usePreviewWarmer(
  images: ImageItem[],
  selectedIndex: number | null,
  metadataStreaming: boolean,
  enabled = true,
): void {
  const lastSignatureRef = useRef('')
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const api = window.pictureBrowserAPI
    if (!api || selectedIndex === null || images.length < 2 || !enabled) {
      lastSignatureRef.current = ''
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }

    // The metadata stream is in flight: warming now would ship placeholder
    // URLs and re-walk on every batch. Skip; the settled state re-triggers.
    // Checked BEFORE the O(N) signature walk, and it disarms any pending
    // timer and resets the signature so a stale 300ms timer can never fire
    // mid-stream and warming always re-arms once the stream settles.
    if (metadataStreaming) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      lastSignatureRef.current = ''
      return
    }

    // Cheap signature: O(N) simple arithmetic, no sorting and no per-item
    // string join. Rebuilt per effect run, but the gate below makes the heavy
    // candidate work run only when the signature actually changed.
    let sizeSum = 0
    let modifiedSum = 0
    for (const image of images) {
      sizeSum += image.size
      modifiedSum += image.modifiedTime
    }
    // The signature includes the immediate neighbours by path, not just their
    // sums: sizeSum/modifiedSum are commutative, so an order-only re-sort that
    // leaves the selected index (and the sums) unchanged would otherwise look
    // identical and skip warming the new neighbours.
    const neighbourPath = (index: number) => images[index]?.path ?? ''
    const signature = `${selectedIndex}|${images.length}|${neighbourPath(selectedIndex - 1)}|${neighbourPath(selectedIndex)}|${neighbourPath(selectedIndex + 1)}|${sizeSum}|${modifiedSum}`

    if (signature === lastSignatureRef.current) {
      return
    }
    lastSignatureRef.current = signature

    const candidates = previewWarmOrder(images, selectedIndex).filter(
      (image) => !(image.modifiedTime === 0 && image.size === 0),
    )
    if (candidates.length === 0) {
      lastSignatureRef.current = ''
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }

    // Debounced: rapid navigation must not restart the walk (nor ship a
    // large list over IPC) on every keystroke — warming follows the
    // position the user settles on, which is also the ordering that matters.
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      const items = candidates.map((image) => ({
        path: image.path,
        mtime: image.modifiedTime,
        size: image.size,
      }))
      // Never leave a rejection unhandled: warming is fire-and-forget.
      void api.warmPreviews(items).catch(() => {})
    }, 300)
  }, [images, selectedIndex, metadataStreaming, enabled])
}
