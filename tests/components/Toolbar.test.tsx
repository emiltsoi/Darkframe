import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import Toolbar from '../../src/components/Toolbar'
import type { SortDirection, SortField, FitMode } from '../../src/types'

const baseProps = {
  directoryPath: '/a',
  onDirectoryPathChange: vi.fn(),
  onOpen: vi.fn(),
  onBrowse: vi.fn(),
  onOpenPicture: vi.fn(),
  onRefresh: vi.fn(),
  sortField: 'name' as SortField,
  onSortFieldChange: vi.fn(),
  sortDirection: 'asc' as SortDirection,
  onSortDirectionChange: vi.fn(),
  fitMode: 'fit-screen' as FitMode,
  onFitModeChange: vi.fn(),
  thumbnailSize: { width: 96, height: 72 },
  onThumbnailSizeChange: vi.fn(),
  customZoomPercent: 100,
  onCustomZoomPercentChange: vi.fn(),
  isFullscreen: false,
  onToggleFullscreen: vi.fn(),
  isPictureMode: false,
  onTogglePictureMode: vi.fn(),
  onShowHelp: vi.fn(),
  onShowSlideshowConfig: vi.fn(),
  hasTagIndex: false,
  activeTagCount: 0,
  onShowTagFilter: vi.fn(),
  isLoading: false,
  hasSelectedImage: true,
  isHidden: false,
}

describe('Toolbar breadcrumb, suggestions, and overflow', () => {
  afterEach(() => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  it('navigates up one level and via breadcrumb segments', () => {
    const onNavigateToFolder = vi.fn()
    render(
      <Toolbar {...baseProps} loadedDirectoryPath="/a/b" onNavigateToFolder={onNavigateToFolder} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Up one level' }))
    expect(onNavigateToFolder).toHaveBeenLastCalledWith('/a')

    fireEvent.click(screen.getByRole('button', { name: 'b' }))
    expect(onNavigateToFolder).toHaveBeenLastCalledWith('/a/b')
  })

  it('disables the up button at the drive root', () => {
    render(<Toolbar {...baseProps} loadedDirectoryPath="C:/" onNavigateToFolder={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeDisabled()
  })

  it('renders a sharpen toggle that reflects and toggles its pressed state', () => {
    const onToggleSharpen = vi.fn()
    const { rerender } = render(
      <Toolbar {...baseProps} isSharpened={false} onToggleSharpen={onToggleSharpen} />,
    )
    const button = screen.getByRole('button', { name: 'Sharpen' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)
    expect(onToggleSharpen).toHaveBeenCalledTimes(1)

    rerender(<Toolbar {...baseProps} isSharpened onToggleSharpen={onToggleSharpen} />)
    expect(screen.getByRole('button', { name: 'Sharpen' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('suggests recent folders while typing and opens the highlighted one on Enter', () => {
    const onOpenRecentFolder = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        directoryPath="wo"
        recentFolders={['/work/photos', '/work/projects']}
        onOpenRecentFolder={onOpenRecentFolder}
      />,
    )

    const input = screen.getByLabelText('Folder path')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'wo' } })
    const listbox = screen.getByRole('listbox', { name: 'Folder suggestions' })
    expect(within(listbox).getAllByRole('option')).toHaveLength(2)

    // Nothing is highlighted initially: the first ArrowDown takes the first
    // row, the second the second.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpenRecentFolder).toHaveBeenLastCalledWith('/work/projects')
  })

  it('plain Enter opens the typed path even when a suggestion matches', () => {
    const onOpen = vi.fn()
    const onOpenRecentFolder = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        onOpen={onOpen}
        directoryPath="wo"
        recentFolders={['/work/projects']}
        onOpenRecentFolder={onOpenRecentFolder}
      />,
    )
    const input = screen.getByLabelText('Folder path')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'wo' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpenRecentFolder).not.toHaveBeenCalled()
  })

  it('swaps to the input on edit and back to breadcrumbs on Escape', () => {
    render(<Toolbar {...baseProps} loadedDirectoryPath="/a/b" onNavigateToFolder={vi.fn()} />)
    expect(screen.queryByRole('textbox', { name: 'Folder path' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit folder path' }))
    expect(screen.getByRole('textbox', { name: 'Folder path' })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Folder path' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Folder path' })).not.toBeInTheDocument()
  })

  it('returns to breadcrumbs when clicking outside the path bar in edit mode', () => {
    render(
      <div>
        <div data-testid="outside">Outside</div>
        <Toolbar {...baseProps} loadedDirectoryPath="/a/b" onNavigateToFolder={vi.fn()} />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit folder path' }))
    expect(screen.getByRole('textbox', { name: 'Folder path' })).toBeInTheDocument()
    fireEvent.mouseDown(screen.getByTestId('outside'))
    expect(screen.queryByRole('textbox', { name: 'Folder path' })).not.toBeInTheDocument()
  })

  it('keeps the UNC prefix on breadcrumb segments for network shares', () => {
    const onNavigateToFolder = vi.fn()
    render(
      <Toolbar {...baseProps} loadedDirectoryPath="\\\\server\\share\\photos" onNavigateToFolder={onNavigateToFolder} />,
    )
    // The first segment is the share root, never a bare hostname.
    fireEvent.click(screen.getByRole('button', { name: 'server/share' }))
    expect(onNavigateToFolder).toHaveBeenLastCalledWith('//server/share')
    fireEvent.click(screen.getByRole('button', { name: 'photos' }))
    expect(onNavigateToFolder).toHaveBeenLastCalledWith('//server/share/photos')
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeEnabled()
  })

  it('disables up-one-level at a UNC share root', () => {
    render(<Toolbar {...baseProps} loadedDirectoryPath="\\\\server\\share" onNavigateToFolder={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeDisabled()
  })

  it('selects a theme from the popover', () => {
    const onThemeChange = vi.fn()
    render(<Toolbar {...baseProps} theme="obsidian" onThemeChange={onThemeChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Switch theme' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Mid-Gray/ }))
    expect(onThemeChange).toHaveBeenCalledWith('midgray')
  })

  it('collapses the action group into a More menu below the wrap threshold', () => {
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: query === '(max-width: 1100px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    })
    const onToggleExif = vi.fn()
    render(<Toolbar {...baseProps} onToggleExif={onToggleExif} />)

    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Photo info' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(menu).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Photo info' }))
    expect(onToggleExif).toHaveBeenCalledTimes(1)
  })
})
