import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { ImageItem } from '../types'

// Translates between `images` (master list, what `selectedIndex` indexes into)
// and `filteredImages` (sorted/filtered view list) via path lookups. Path maps
// make each translation O(1) instead of O(n) findIndex scans, and both maps
// are exported so App can answer path lookups without re-scanning either list.
//
// Also tracks the visual direction of travel: slideshow slide transitions
// need to know which way images are moving through the list. Next/prev are
// intrinsic; jumps derive the sign from the actual index movement, which is
// correct even for shuffle and reverse-order playback.
export function useImageNavigation(
  images: ImageItem[],
  filteredImages: ImageItem[],
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>,
  // The caller's live selection, mirrored into a ref below so a jump can
  // derive its direction BEFORE the state write instead of mutating the ref
  // inside the updater. Optional: 3-argument callers keep working and track
  // their selection through the committed writes below.
  selectedIndex?: number,
) {
  const directionRef = useRef<1 | -1>(1)
  const imagesIndexByPath = useMemo(
    () => new Map(images.map((img, i) => [img.path, i])),
    [images],
  )
  const filteredIndexByPath = useMemo(
    () => new Map(filteredImages.map((img, i) => [img.path, i])),
    [filteredImages],
  )

  // Keep latest lists and lookup maps in a ref so the returned callbacks stay
  // referentially stable across metadata batches and don't invalidate memoized
  // thumbnail items in Sidebar.
  const navRef = useRef({
    images,
    filteredImages,
    imagesIndexByPath,
    filteredIndexByPath,
  })
  useEffect(() => {
    navRef.current = {
      images,
      filteredImages,
      imagesIndexByPath,
      filteredIndexByPath,
    }
  }, [images, filteredImages, imagesIndexByPath, filteredIndexByPath])

  // Mirror of the live selection: fed by the optional prop (covering the
  // caller's direct setSelectedIndex writes) and by every commit below, so a
  // jump can compute its direction from the current index synchronously.
  const selectedRef = useRef(selectedIndex ?? 0)
  useEffect(() => {
    if (selectedIndex !== undefined) {
      selectedRef.current = selectedIndex
    }
  }, [selectedIndex])

  // Every commit funnels through here: the mirror updates at call time, so a
  // second navigation in the same tick already sees the first move.
  const commitSelectedIndex = useCallback(
    (next: number) => {
      selectedRef.current = next
      setSelectedIndex(next)
    },
    [setSelectedIndex],
  )

  const selectFilteredIndex = useCallback((filteredIndex: number) => {
    const {
      images: currentImages,
      filteredImages: currentFilteredImages,
      imagesIndexByPath: currentImagesIndexByPath,
      filteredIndexByPath: currentFilteredIndexByPath,
    } = navRef.current
    const item = currentFilteredImages[filteredIndex]
    if (!item) {
      return
    }
    const index = currentImagesIndexByPath.get(item.path)
    if (index === undefined) {
      return
    }
    // Direction is the sign of the actual visual movement — honest even for
    // shuffle jumps and reverse-order playback. Derived from the live
    // selection ref BEFORE the state write, never inside the updater.
    const currentFiltered =
      currentFilteredIndexByPath.get(currentImages[selectedRef.current]?.path ?? '') ?? 0
    if (filteredIndex !== currentFiltered) {
      directionRef.current = filteredIndex < currentFiltered ? -1 : 1
    }
    commitSelectedIndex(index)
  }, [commitSelectedIndex])

  const goToPreviousImage = useCallback(() => {
    directionRef.current = -1
    // Functional updater: rapid pre-effect calls (and 3-argument callers that
    // never feed the selectedRef mirror) read the latest QUEUED index instead
    // of a stale mirror, so two same-tick steps never collapse into one.
    setSelectedIndex((current) => {
      const {
        images: currentImages,
        filteredImages: currentFilteredImages,
        imagesIndexByPath: currentImagesIndexByPath,
        filteredIndexByPath: currentFilteredIndexByPath,
      } = navRef.current
      const filteredIdx = currentFilteredIndexByPath.get(currentImages[current]?.path ?? '') ?? 0
      const prevIdx = Math.max(filteredIdx - 1, 0)
      const target = currentImagesIndexByPath.get(currentFilteredImages[prevIdx]?.path ?? '')
      return target !== undefined ? target : current
    })
  }, [setSelectedIndex])

  const goToNextImage = useCallback(() => {
    directionRef.current = 1
    // Functional updater: see goToPreviousImage — the direction stays outside
    // the updater, the index move reads the latest queued value.
    setSelectedIndex((current) => {
      const {
        images: currentImages,
        filteredImages: currentFilteredImages,
        imagesIndexByPath: currentImagesIndexByPath,
        filteredIndexByPath: currentFilteredIndexByPath,
      } = navRef.current
      const filteredIdx = currentFilteredIndexByPath.get(currentImages[current]?.path ?? '') ?? 0
      const nextIdx = Math.min(filteredIdx + 1, currentFilteredImages.length - 1)
      const target = currentImagesIndexByPath.get(currentFilteredImages[nextIdx]?.path ?? '')
      return target !== undefined ? target : current
    })
  }, [setSelectedIndex])

  return {
    selectFilteredIndex,
    goToPreviousImage,
    goToNextImage,
    imagesIndexByPath,
    filteredIndexByPath,
    directionRef,
  }
}
