import { useEffect, useRef, type RefObject } from 'react'

export interface UseDismissablePopoverOptions {
  /** Whether the popover is currently open; listeners bind only while true. */
  isOpen: boolean
  /** Wrapper element whose inside clicks must NOT dismiss the popover. */
  containerRef: RefObject<HTMLElement | null>
  /** Called when the popover should close: outside mousedown/pointerdown or Escape. */
  onDismiss: () => void
  /**
   * Close on document-level Escape (preventDefault + stopPropagation first,
   * matching every original dismiss effect). Defaults true. Popovers whose
   * own input already handles Escape (the toolbar path input) pass false so
   * the key is never handled twice.
   */
  escapeToClose?: boolean
  /**
   * Also close on window blur/resize — the context menu's contract.
   * Defaults false.
   */
  closeOnWindowBlurResize?: boolean
}

/**
 * Shared outside-click + Escape dismissal for the toolbar popovers (sharpen,
 * theme, recent folders, More menu, path suggestions, path edit mode), the
 * context menu, and the tag editor.
 *
 * Both `mousedown` and `pointerdown` are listened for, exactly like the six
 * effects this hook replaces: mouse fires both for one physical click (the
 * dismiss action is idempotent for boolean state), while touch/pen fire
 * pointerdown first. The callback lives in a ref so re-renders never rebind
 * the document listeners and a stale closure can never fire.
 */
export function useDismissablePopover({
  isOpen,
  containerRef,
  onDismiss,
  escapeToClose = true,
  closeOnWindowBlurResize = false,
}: UseDismissablePopoverOptions) {
  const onDismissRef = useRef(onDismiss)
  useEffect(() => {
    onDismissRef.current = onDismiss
  })

  useEffect(() => {
    if (!isOpen) return

    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      const container = containerRef.current
      if (container && !container.contains(event.target as Node)) {
        onDismissRef.current()
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onDismissRef.current()
      }
    }

    const handleWindowClose = () => {
      onDismissRef.current()
    }

    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    if (escapeToClose) {
      document.addEventListener('keydown', handleKeyDown)
    }
    if (closeOnWindowBlurResize) {
      window.addEventListener('blur', handleWindowClose)
      window.addEventListener('resize', handleWindowClose)
    }

    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      if (escapeToClose) {
        document.removeEventListener('keydown', handleKeyDown)
      }
      if (closeOnWindowBlurResize) {
        window.removeEventListener('blur', handleWindowClose)
        window.removeEventListener('resize', handleWindowClose)
      }
    }
  }, [isOpen, containerRef, escapeToClose, closeOnWindowBlurResize])
}