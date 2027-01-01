import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import MobileActionBar from '../../src/components/MobileActionBar'
import type { ComponentProps } from 'react'

type BarProps = ComponentProps<typeof MobileActionBar>

function defaultProps(overrides: Partial<BarProps> = {}): BarProps {
  return {
    imageName: 'sunset.jpg',
    isFavorite: false,
    tagCount: 0,
    canCompare: true,
    isExifOpen: false,
    readOnly: false,
    onToggleFavorite: vi.fn(),
    onEditTags: vi.fn(),
    onCompare: vi.fn(),
    onToggleInfo: vi.fn(),
    onRotate: vi.fn(),
    onDownload: vi.fn(),
    ...overrides,
  }
}

// The six §5.2 actions, in dock order.
const ALL_ACTIONS = [
  'Add to favorites',
  'Edit tags',
  'Compare',
  'Toggle photo info',
  'Rotate 90 degrees clockwise',
  'Download original',
]

describe('MobileActionBar', () => {
  it('renders all six actions on a writable surface', () => {
    const { container } = render(<MobileActionBar {...defaultProps()} />)
    const bar = container.querySelector('.mobile-action-bar')
    expect(bar).not.toBeNull()
    expect(bar).toHaveAttribute('role', 'toolbar')
    expect(bar).toHaveAttribute('aria-label', 'Photo actions')
    for (const label of ALL_ACTIONS) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
    expect(container.querySelectorAll('.mobile-action-btn')).toHaveLength(6)
  })

  it('hides Favorite and Tag under readOnly but keeps the other four', () => {
    const { container } = render(<MobileActionBar {...defaultProps({ readOnly: true })} />)
    expect(screen.queryByRole('button', { name: 'Add to favorites' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit tags' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Compare' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Toggle photo info' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rotate 90 degrees clockwise' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument()
    expect(container.querySelectorAll('.mobile-action-btn')).toHaveLength(4)
  })

  it('reflects isFavorite through aria-pressed and the filled amber class', () => {
    const { rerender, container } = render(<MobileActionBar {...defaultProps()} />)
    const unstarred = screen.getByRole('button', { name: 'Add to favorites' })
    expect(unstarred).toHaveAttribute('aria-pressed', 'false')
    expect(unstarred).not.toHaveClass('mobile-action-btn-favorite')

    rerender(<MobileActionBar {...defaultProps({ isFavorite: true })} />)
    const starred = screen.getByRole('button', { name: 'Remove from favorites' })
    expect(starred).toHaveAttribute('aria-pressed', 'true')
    expect(starred).toHaveClass('mobile-action-btn-favorite')
    expect(container.querySelector('.mobile-action-btn-favorite')).not.toBeNull()
  })

  it('shows the tag count dot only when the image carries tags', () => {
    const { rerender, container } = render(<MobileActionBar {...defaultProps()} />)
    expect(container.querySelector('.mobile-action-dot')).toBeNull()
    rerender(<MobileActionBar {...defaultProps({ tagCount: 3 })} />)
    expect(container.querySelector('.mobile-action-dot')).not.toBeNull()
  })

  it('disables Compare when fewer than two images are filtered', () => {
    render(<MobileActionBar {...defaultProps({ canCompare: false })} />)
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled()
  })

  it('marks the Info button pressed while the EXIF panel is open', () => {
    render(<MobileActionBar {...defaultProps({ isExifOpen: true })} />)
    const info = screen.getByRole('button', { name: 'Toggle photo info' })
    expect(info).toHaveAttribute('aria-pressed', 'true')
    expect(info).toHaveClass('mobile-action-btn-active')
  })

  it('routes every button to its handler', () => {
    const props = defaultProps()
    render(<MobileActionBar {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    fireEvent.click(screen.getByRole('button', { name: 'Toggle photo info' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rotate 90 degrees clockwise' }))
    fireEvent.click(screen.getByRole('button', { name: 'Download original' }))
    expect(props.onToggleFavorite).toHaveBeenCalledTimes(1)
    expect(props.onEditTags).toHaveBeenCalledTimes(1)
    expect(props.onCompare).toHaveBeenCalledTimes(1)
    expect(props.onToggleInfo).toHaveBeenCalledTimes(1)
    expect(props.onRotate).toHaveBeenCalledTimes(1)
    expect(props.onDownload).toHaveBeenCalledTimes(1)
  })

  it('names the selected image in the write-action titles', () => {
    render(<MobileActionBar {...defaultProps({ imageName: 'duo-fold.jpg' })} />)
    expect(screen.getByRole('button', { name: 'Add to favorites' })).toHaveAttribute(
      'title',
      'Favorite — duo-fold.jpg',
    )
    expect(screen.getByRole('button', { name: 'Edit tags' })).toHaveAttribute(
      'title',
      'Tags — duo-fold.jpg',
    )
  })
})