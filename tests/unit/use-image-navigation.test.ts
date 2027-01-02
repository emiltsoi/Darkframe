import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import { useImageNavigation } from '../../src/hooks/useImageNavigation'
import type { ImageItem } from '../../src/types'

function makeImage(path: string): ImageItem {
  return {
    path,
    name: path.split('/').pop() ?? path,
    size: 1,
    modifiedTime: 0,
    width: 1,
    height: 1,
    resolution: 1,
    mimeType: 'image/jpeg',
    isAnimated: false,
  }
}

function setup() {
  const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')]
  return renderHook(() => {
    const [selectedIndex, setSelectedIndex] = useState(0)
    const nav = useImageNavigation(images, images, setSelectedIndex)
    return { selectedIndex, ...nav }
  })
}

describe('useImageNavigation direction tracking', () => {
  it('moving forward reports direction 1', () => {
    const { result } = setup()
    act(() => result.current.goToNextImage())
    expect(result.current.directionRef.current).toBe(1)
  })

  it('moving backward reports direction -1', () => {
    const { result } = setup()
    act(() => result.current.goToNextImage())
    act(() => result.current.goToPreviousImage())
    expect(result.current.directionRef.current).toBe(-1)
  })

  it('jumps derive direction from actual index movement', () => {
    const { result } = setup()
    act(() => result.current.selectFilteredIndex(2))
    expect(result.current.directionRef.current).toBe(1)
    act(() => result.current.selectFilteredIndex(0))
    expect(result.current.directionRef.current).toBe(-1)
  })

  it('keeps callbacks referentially stable across image list updates and reads latest lists', () => {
    const initialImages = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')]
    const { result, rerender } = renderHook(
      ({ images, filtered }: { images: ImageItem[]; filtered: ImageItem[] }) => {
        const [selectedIndex, setSelectedIndex] = useState(0)
        const nav = useImageNavigation(images, filtered, setSelectedIndex)
        return { selectedIndex, ...nav }
      },
      { initialProps: { images: initialImages, filtered: initialImages } },
    )

    const initialSelect = result.current.selectFilteredIndex
    const initialPrev = result.current.goToPreviousImage
    const initialNext = result.current.goToNextImage

    // Simulate a metadata batch replacing array/item references and adding an item.
    const updatedImages = [
      { ...makeImage('/a/1.jpg'), size: 100 },
      { ...makeImage('/a/2.jpg'), size: 200 },
      { ...makeImage('/a/3.jpg'), size: 300 },
    ]
    const reversedFiltered = [...updatedImages].reverse()
    rerender({ images: updatedImages, filtered: reversedFiltered })

    expect(result.current.selectFilteredIndex).toBe(initialSelect)
    expect(result.current.goToPreviousImage).toBe(initialPrev)
    expect(result.current.goToNextImage).toBe(initialNext)

    // Selecting filtered index 0 should pick the first item in the UPDATED filtered list (index 2 in master).
    act(() => result.current.selectFilteredIndex(0))
    expect(result.current.selectedIndex).toBe(2)

    // Moving next in the reversed filtered list moves to index 1 in master.
    act(() => result.current.goToNextImage())
    expect(result.current.selectedIndex).toBe(1)
  })

  it('exposes the O(1) path maps and derives jump direction from the live selection prop', () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')]
    const { result } = renderHook(() => {
      const [selectedIndex, setSelectedIndex] = useState(0)
      const nav = useImageNavigation(images, images, setSelectedIndex, selectedIndex)
      return { selectedIndex, setSelectedIndex, ...nav }
    })

    // The exported maps answer path lookups without a scan.
    expect(result.current.imagesIndexByPath.get('/a/3.jpg')).toBe(2)
    expect(result.current.filteredIndexByPath.get('/a/1.jpg')).toBe(0)

    // The selection moved outside the hook (App's direct setSelectedIndex
    // writes): the mirror tracks the prop, so a jump backwards from index 2
    // reports -1 even though the hook itself never committed that selection.
    act(() => result.current.setSelectedIndex(2))
    act(() => result.current.selectFilteredIndex(0))
    expect(result.current.directionRef.current).toBe(-1)
    expect(result.current.selectedIndex).toBe(0)
  })

  it('advances two images on double goToNextImage in one act, even for a 3-argument caller starting off zero', () => {
    const images = [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg'), makeImage('/a/4.jpg')]
    const { result } = renderHook(() => {
      // Non-zero INITIAL selection with the 3-argument signature: the mirror
      // never sees the prop, so every move must read the queued index.
      const [selectedIndex, setSelectedIndex] = useState(1)
      const nav = useImageNavigation(images, images, setSelectedIndex)
      return { selectedIndex, ...nav }
    })

    // Two next-steps inside ONE act block, before effects flush: the
    // functional updaters queue, so the second reads the first's committed
    // index and the pair advances by two instead of collapsing into one.
    act(() => {
      result.current.goToNextImage()
      result.current.goToNextImage()
    })
    expect(result.current.selectedIndex).toBe(3)
  })
})
