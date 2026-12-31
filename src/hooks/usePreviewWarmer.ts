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
 */
export function usePreviewWarmer(images: ImageItem[], selectedIndex: number | null): void {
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
    if (!api || selectedIndex === null || images.length < 2) {
      lastSignatureRef.current = ''
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }

    // Cheap signature: O(N) simple arithmetic, no sorting and no per-item
    // string join. Rebuilt per effect run, but the gate below makes the heavy
    // candidate work run only when the signature actually changed.
    let pending = 0
    let sizeSum = 0
    let modifiedSum = 0
    for (const image of images) {
      if (image.metadataPending === true) {
        pending += 1
      }
      sizeSum += image.size
      modifiedSum += image.modifiedTime
    }
    const signature = `${selectedIndex}|${images.length}|${pending}|${sizeSum}|${modifiedSum}`

    // The metadata stream is in flight: warming now would ship placeholder
    // URLs and re-walk on every batch. Skip; the settled state re-triggers.
    if (pending > 0) {
      return
    }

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
      void api.warmPreviews(items)
    }, 300)
  }, [images, selectedIndex])
}
