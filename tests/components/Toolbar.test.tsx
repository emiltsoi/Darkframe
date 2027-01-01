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

  it('signals sharpen state and live strength on the trigger button', () => {
    const { rerender } = render(<Toolbar {...baseProps} />)
    const button = screen.getByRole('button', { name: 'Sharpen' })
    expect(button).toHaveAttribute('title', 'Sharpen: Off (S)')
    expect(button).not.toHaveClass('toolbar-button-active')

    rerender(<Toolbar {...baseProps} isSharpened sharpenStrength={120} />)
    expect(screen.getByRole('button', { name: 'Sharpen' })).toHaveAttribute(
      'title',
      'Sharpen: 120% (S)',
    )
    expect(screen.getByRole('button', { name: 'Sharpen' })).toHaveClass('toolbar-button-active')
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

describe('Sharpen popover and compact More menu section', () => {
  afterEach(() => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  const makeCompactMatchMedia = () => {
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: query === '(max-width: 1100px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    })
  }

  it('opens the popover from the trigger and closes on outside click and Escape', () => {
    render(
      <div>
        <div data-testid="outside">Outside</div>
        <Toolbar {...baseProps} />
      </div>,
    )
    const trigger = screen.getByRole('button', { name: 'Sharpen' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveClass('toolbar-button-active')
    expect(screen.getByRole('dialog', { name: 'Sharpen settings' })).toBeInTheDocument()
    const slider = screen.getByRole('slider', { name: 'Sharpen strength' })
    expect((slider as HTMLInputElement).value).toBe('0')

    fireEvent.mouseDown(screen.getByTestId('outside'))
    expect(screen.queryByRole('dialog', { name: 'Sharpen settings' })).not.toBeInTheDocument()

    fireEvent.click(trigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Sharpen settings' })).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('disables the trigger when no image is selected', () => {
    render(<Toolbar {...baseProps} hasSelectedImage={false} />)
    expect(screen.getByRole('button', { name: 'Sharpen' })).toBeDisabled()
  })

  it('toggles sharpening from the popover switch', () => {
    const onSetSharpened = vi.fn()
    render(<Toolbar {...baseProps} isSharpened={false} onSetSharpened={onSetSharpened} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sharpen' }))
    const toggle = screen.getByRole('switch', { name: 'Toggle sharpen' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    expect(onSetSharpened).toHaveBeenCalledWith(true)
  })

  it('enables and previews while dragging, committing only on release', () => {
    const onSetSharpened = vi.fn()
    const onCommitSharpenStrength = vi.fn()
    const onPreviewSharpenStrength = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        isSharpened={false}
        sharpenStrength={50}
        onSetSharpened={onSetSharpened}
        onCommitSharpenStrength={onCommitSharpenStrength}
        onPreviewSharpenStrength={onPreviewSharpenStrength}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sharpen' }))
    const slider = screen.getByRole('slider', { name: 'Sharpen strength' })

    fireEvent.change(slider, { target: { value: '120' } })
    expect(onSetSharpened).toHaveBeenCalledWith(true)
    expect(onPreviewSharpenStrength).toHaveBeenCalledWith(120)
    expect(onCommitSharpenStrength).not.toHaveBeenCalled()
    expect((slider as HTMLInputElement).value).toBe('120')

    fireEvent.pointerUp(slider)
    expect(onCommitSharpenStrength).toHaveBeenCalledWith(120)
  })

  it('disables when dragged to zero without overwriting the remembered strength', () => {
    const onSetSharpened = vi.fn()
    const onCommitSharpenStrength = vi.fn()
    const onPreviewSharpenStrength = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        isSharpened
        sharpenStrength={140}
        onSetSharpened={onSetSharpened}
        onCommitSharpenStrength={onCommitSharpenStrength}
        onPreviewSharpenStrength={onPreviewSharpenStrength}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sharpen' }))
    const slider = screen.getByRole('slider', { name: 'Sharpen strength' })
    expect((slider as HTMLInputElement).value).toBe('140')

    fireEvent.change(slider, { target: { value: '0' } })
    expect(onSetSharpened).toHaveBeenCalledWith(false)
    expect(onPreviewSharpenStrength).not.toHaveBeenCalled()

    fireEvent.pointerUp(slider)
    expect(onCommitSharpenStrength).not.toHaveBeenCalled()
  })

  it('restores 50% and enables on slider double-click', () => {
    const onSetSharpened = vi.fn()
    const onCommitSharpenStrength = vi.fn()
    const onPreviewSharpenStrength = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        isSharpened={false}
        sharpenStrength={140}
        onSetSharpened={onSetSharpened}
        onCommitSharpenStrength={onCommitSharpenStrength}
        onPreviewSharpenStrength={onPreviewSharpenStrength}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sharpen' }))
    const slider = screen.getByRole('slider', { name: 'Sharpen strength' })
    fireEvent.doubleClick(slider)
    expect(onSetSharpened).toHaveBeenCalledWith(true)
    expect(onCommitSharpenStrength).toHaveBeenCalledWith(50)
    expect(onPreviewSharpenStrength).toHaveBeenCalledWith(50)
  })

  it('shows the reset footer off default and restores 50% on click', () => {
    const onSetSharpened = vi.fn()
    const onCommitSharpenStrength = vi.fn()
    const onPreviewSharpenStrength = vi.fn()
    const sharpenProps = {
      onSetSharpened,
      onCommitSharpenStrength,
      onPreviewSharpenStrength,
    }
    const { rerender } = render(
      <Toolbar {...baseProps} isSharpened sharpenStrength={140} {...sharpenProps} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sharpen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default (50%)' }))
    expect(onSetSharpened).toHaveBeenCalledWith(true)
    expect(onCommitSharpenStrength).toHaveBeenCalledWith(50)
    expect(onPreviewSharpenStrength).toHaveBeenCalledWith(50)

    // No footer while already sitting at the default strength.
    rerender(<Toolbar {...baseProps} isSharpened sharpenStrength={50} {...sharpenProps} />)
    expect(
      screen.queryByRole('button', { name: 'Reset to default (50%)' }),
    ).not.toBeInTheDocument()
  })

  it('exposes the toggle and slider inside the More menu in compact mode', () => {
    makeCompactMatchMedia()
    const onSetSharpened = vi.fn()
    const onCommitSharpenStrength = vi.fn()
    const onPreviewSharpenStrength = vi.fn()
    render(
      <Toolbar
        {...baseProps}
        isSharpened
        sharpenStrength={140}
        onSetSharpened={onSetSharpened}
        onCommitSharpenStrength={onCommitSharpenStrength}
        onPreviewSharpenStrength={onPreviewSharpenStrength}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    const toggle = within(menu).getByRole('menuitemcheckbox', { name: /Sharpen/ })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    const slider = within(menu).getByRole('slider', { name: 'Sharpen strength' })
    expect((slider as HTMLInputElement).value).toBe('140')

    fireEvent.change(slider, { target: { value: '80' } })
    expect(onPreviewSharpenStrength).toHaveBeenCalledWith(80)
    expect(onSetSharpened).not.toHaveBeenCalled()
    // Dragging inside the menu must not dismiss it.
    expect(screen.getByRole('menu', { name: 'More actions' })).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(onSetSharpened).toHaveBeenCalledWith(false)
  })

  it('hides the compact Sharpen section when no image is selected', () => {
    makeCompactMatchMedia()
    render(<Toolbar {...baseProps} hasSelectedImage={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(
      within(menu).queryByRole('menuitemcheckbox', { name: /Sharpen/ }),
    ).not.toBeInTheDocument()
    expect(within(menu).queryByRole('slider', { name: 'Sharpen strength' })).not.toBeInTheDocument()
  })
})

describe('Toolbar favorites filter button', () => {
  afterEach(() => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  it('is hidden when the folder has no favorites and the filter is off', () => {
    render(<Toolbar {...baseProps} />)
    expect(screen.queryByRole('button', { name: /favorites/i })).not.toBeInTheDocument()
  })

  it('appears with the numeric badge once favoriteCount > 0', () => {
    render(<Toolbar {...baseProps} favoriteCount={3} />)
    const button = screen.getByRole('button', { name: 'Filter favorites (3)' })
    expect(button).toHaveAttribute('title', 'Filter favorites (3)')
    expect(button.querySelector('.toolbar-badge')?.textContent).toBe('3')
    expect(button).not.toHaveClass('toolbar-button-active')
  })

  it('stays visible while favoritesOnly is active even at zero favorites', () => {
    const onToggleFavoritesOnly = vi.fn()
    const { rerender } = render(
      <Toolbar {...baseProps} favoriteCount={1} favoritesOnly onToggleFavoritesOnly={onToggleFavoritesOnly} />,
    )
    const active = screen.getByRole('button', { name: 'Showing favorites (1)' })
    expect(active).toHaveClass('toolbar-button-active')
    expect(active).toHaveAttribute('aria-pressed', 'true')

    // Unstarring the last favorite keeps the button mounted so the user can
    // always click it off again.
    rerender(<Toolbar {...baseProps} favoritesOnly onToggleFavoritesOnly={onToggleFavoritesOnly} />)
    const stillActive = screen.getByRole('button', { name: 'Showing favorites (0)' })
    expect(stillActive).toHaveClass('toolbar-button-active')
    fireEvent.click(stillActive)
    expect(onToggleFavoritesOnly).toHaveBeenCalledTimes(1)
  })

  it('toggles the filter and swaps the tooltip on state change', () => {
    const onToggleFavoritesOnly = vi.fn()
    const { rerender } = render(
      <Toolbar {...baseProps} favoriteCount={2} onToggleFavoritesOnly={onToggleFavoritesOnly} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Filter favorites (2)' }))
    expect(onToggleFavoritesOnly).toHaveBeenCalledTimes(1)

    rerender(
      <Toolbar {...baseProps} favoriteCount={2} favoritesOnly onToggleFavoritesOnly={onToggleFavoritesOnly} />,
    )
    expect(screen.getByRole('button', { name: 'Showing favorites (2)' })).toHaveAttribute(
      'title',
      'Showing favorites (2)',
    )
  })

  it('fills the star only while the filter is active', () => {
    const { rerender } = render(<Toolbar {...baseProps} favoriteCount={1} />)
    expect(
      screen.getByRole('button', { name: 'Filter favorites (1)' }).querySelector('svg'),
    ).toHaveAttribute('fill', 'none')
    rerender(<Toolbar {...baseProps} favoriteCount={1} favoritesOnly />)
    expect(
      screen.getByRole('button', { name: 'Showing favorites (1)' }).querySelector('svg'),
    ).toHaveAttribute('fill', 'currentColor')
  })

  it('leaves the Tag Filter absent on a favorites-only folder', () => {
    // New hasAnyTags semantics: a folder with favorites but no tags yet has
    // hasTagIndex=false, so only the Star filter may render.
    render(<Toolbar {...baseProps} hasTagIndex={false} favoriteCount={1} />)
    expect(screen.queryByRole('button', { name: /filter by tags/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Filter favorites (1)' })).toBeInTheDocument()
  })

  it('offers the same entry inside the compact More menu', () => {
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: query === '(max-width: 1100px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    })
    const onToggleFavoritesOnly = vi.fn()
    render(<Toolbar {...baseProps} favoriteCount={3} onToggleFavoritesOnly={onToggleFavoritesOnly} />)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Filter favorites (3)' }))
    expect(onToggleFavoritesOnly).toHaveBeenCalledTimes(1)
  })
})

describe('Toolbar supportsSharpen gating and slim More dedup', () => {
  afterEach(() => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  const makeCompactMatchMedia = () => {
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: query === '(max-width: 1100px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    })
  }

  // Both the compact (<= 1100px) and slim (<= 768px) tiers match at once.
  const makeSlimMatchMedia = () => {
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: query === '(max-width: 1100px)' || query === '(max-width: 768px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    })
  }

  it('hides the desktop Sharpen trigger when supportsSharpen is false', () => {
    render(<Toolbar {...baseProps} supportsSharpen={false} />)
    expect(screen.queryByRole('button', { name: 'Sharpen' })).not.toBeInTheDocument()
  })

  it('keeps the desktop Sharpen trigger when supportsSharpen is omitted', () => {
    render(<Toolbar {...baseProps} />)
    expect(screen.getByRole('button', { name: 'Sharpen' })).toBeInTheDocument()
  })

  it('hides the compact More menu Sharpen section when supportsSharpen is false', () => {
    makeCompactMatchMedia()
    render(<Toolbar {...baseProps} supportsSharpen={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(
      within(menu).queryByRole('menuitemcheckbox', { name: /Sharpen/ }),
    ).not.toBeInTheDocument()
    expect(within(menu).queryByRole('slider', { name: 'Sharpen strength' })).not.toBeInTheDocument()
  })

  it('keeps the compact More menu Sharpen section when supportsSharpen is true', () => {
    makeCompactMatchMedia()
    render(<Toolbar {...baseProps} />)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Sharpen/ })).toBeInTheDocument()
  })

  it('dedups More menu items already visible in the slim top bar', () => {
    makeSlimMatchMedia()
    render(<Toolbar {...baseProps} hasTagIndex favoriteCount={3} canCompare />)

    // The slim top bar keeps showing the four controls...
    expect(screen.getByRole('button', { name: 'Grid view' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compare' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Filter by tags' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Filter favorites (3)' })).toBeInTheDocument()

    // ...so the More menu hides its duplicates and stays crisp and short.
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(within(menu).queryByRole('menuitem', { name: 'Grid view' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'Compare' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'Filter by tags' })).not.toBeInTheDocument()
    expect(
      within(menu).queryByRole('menuitem', { name: 'Filter favorites (3)' }),
    ).not.toBeInTheDocument()

    // The slim-only sections remain.
    expect(within(menu).getByRole('group', { name: 'Sort by' })).toBeInTheDocument()
    expect(within(menu).getByRole('group', { name: 'Fit mode' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Picture mode' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Slideshow settings' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Help & shortcuts' })).toBeInTheDocument()
  })

  it('keeps the duplicated More menu items when the compact tier is not slim', () => {
    makeCompactMatchMedia()
    render(<Toolbar {...baseProps} hasTagIndex favoriteCount={3} canCompare />)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    expect(within(menu).getByRole('menuitem', { name: 'Grid view' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Compare' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Filter by tags' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Filter favorites (3)' })).toBeInTheDocument()
  })
})
