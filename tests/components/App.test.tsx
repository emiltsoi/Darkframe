import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { memo, type ComponentProps } from 'react'
import App from '../../src/App'
import { usePreviewWarmer } from '../../src/hooks/usePreviewWarmer'
import type { DirectoryLoadResult, ImageItem } from '../../src/types'
import { buildSharpenKernelMatrix } from '../../src/utils/sharpen'

// Render counters for the memoized components: the acceptance criteria are
// that filter keystrokes and unrelated root state do not re-render them.
const viewerRenders = vi.hoisted(() => ({ count: 0 }))
const toolbarRenders = vi.hoisted(() => ({ count: 0 }))
const sortCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../src/components/Viewer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/components/Viewer')>()
  const Original = actual.default
  function CountingViewer(props: ComponentProps<typeof Original>) {
    viewerRenders.count += 1
    return <Original {...props} />
  }
  return { default: memo(CountingViewer) }
})

vi.mock('../../src/components/Toolbar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/components/Toolbar')>()
  const Original = actual.default
  function CountingToolbar(props: ComponentProps<typeof Original>) {
    toolbarRenders.count += 1
    return <Original {...props} />
  }
  return { default: memo(CountingToolbar) }
})

vi.mock('../../src/utils/sort', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/sort')>()
  return {
    ...actual,
    sortImages: vi.fn((...args: Parameters<typeof actual.sortImages>) => {
      sortCalls.count += 1
      return actual.sortImages(...args)
    }),
  }
})

function makeImage(path: string): ImageItem {
  return {
    path,
    name: path.split(/[\\/]/).pop() ?? path,
    size: 2048,
    modifiedTime: 1000,
    width: 4000,
    height: 3000,
    resolution: 12000000,
    mimeType: 'image/jpeg',
    isAnimated: false,
    metadataPending: false,
  }
}

type ApiType = NonNullable<typeof window.pictureBrowserAPI>

function makeApi(overrides: Partial<ApiType> = {}): ApiType {
  return {
    pickDirectory: vi.fn(async () => null),
    pickImageFile: vi.fn(async () => null),
    loadDirectory: vi.fn(async () => ({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')] })),
    loadMetadata: vi.fn(async (paths: string[]) =>
      paths.map((path) => ({
        path,
        size: 2048,
        modifiedTime: 1000,
        width: 4000,
        height: 3000,
        mimeType: 'image/jpeg',
        isAnimated: false,
      })),
    ),
    loadDimensions: vi.fn(async (paths: string[]) => paths.map((path) => ({ path, width: 4000, height: 3000 }))),
    warmPreviews: vi.fn(async () => {}),
    toggleFullscreen: vi.fn(async () => false),
    isFullscreen: vi.fn(async () => false),
    setTitleBarTheme: vi.fn(async () => {}),
    getInitialFilePath: vi.fn(async () => null),
    getVersion: vi.fn(async () => '1.4.4-test'),
    getPathForFile: vi.fn(() => '/a/1.jpg'),
    readTagIndex: vi.fn(async () => null),
    addTags: vi.fn(async () => true),
    readExif: vi.fn(async () => null),
    copyFilePath: vi.fn(async () => true),
    copyImageToClipboard: vi.fn(async () => true),
    revealInExplorer: vi.fn(async () => true),
    renameFile: vi.fn(async (filePath: string, nextName: string) => {
      const dir = filePath.slice(0, filePath.lastIndexOf('/'))
      return { ok: true as const, newPath: `${dir}/${nextName}`, newName: nextName }
    }),
    trashFile: vi.fn(async () => ({ ok: true as const })),
    startFileDrag: vi.fn(),
    setRecentFolders: vi.fn(async () => {}),
    onOpenRecentFolder: vi.fn(() => () => {}),
    onFileOpenedFromAssociation: vi.fn(() => () => {}),
    onDirectoryChanged: vi.fn(() => () => {}),
    onMenuAction: vi.fn(() => () => {}),
    ...overrides,
  }
}

// The virtualized sidebar renders its rows only after its ResizeObserver
// measures the viewport, which on a slow runner can land after the viewer's
// position label. Wait for the thumbnail options before grabbing them.
async function waitForThumbnails(count = 2) {
  for (let i = 0; i < count; i++) {
    await waitFor(() => expect(document.getElementById(`thumbnail-option-${i}`)).toBeTruthy())
  }
}

// The sharpen popover lives inside the Toolbar; pin the desktop layout for
// the slider tests so the compact More-menu branch can't swallow the
// trigger, and restore the native matchMedia afterwards (see afterEach).
function pinDesktopToolbar(): void {
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    configurable: true,
  })
}

function openSharpenPopover(): void {
  const wrap = document.querySelector('.toolbar-sharpen-wrap')
  const trigger = (wrap?.querySelector('button') ??
    screen.getByRole('button', { name: /sharpen/i })) as HTMLElement
  fireEvent.click(trigger)
}

function getSharpenSlider(): HTMLElement {
  return screen.getByRole('slider', { name: 'Sharpen strength' }) as HTMLElement
}

function sharpenMatrix(): SVGFEConvolveMatrixElement {
  return document.querySelector('#pb-sharpen feConvolveMatrix') as SVGFEConvolveMatrixElement
}

function WarmerHarness({ images }: { images: ImageItem[] }) {
  usePreviewWarmer(images, 0, false)
  return null
}

describe('App composition', () => {
  let api: ApiType

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    api = makeApi()
    window.pictureBrowserAPI = api
    document.title = 'Picture Browser'
  })

  afterEach(() => {
    delete window.pictureBrowserAPI
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  it('loads the restored folder on mount and shows the first image', async () => {
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => {
      expect(api.loadDirectory).toHaveBeenCalledWith('/a')
    })
    await waitFor(() => {
      expect(document.title).toBe('1.jpg — Picture Browser')
    })
  })

  it('arrow keys navigate the filtered list', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
  })

  it('Home and End jump to the ends', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'End' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    fireEvent.keyDown(window, { key: 'Home' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
  })

  it('a modal owns the keyboard: F1 opens help and Space stops reaching the slideshow', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'F1' })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.queryByText('Slideshow playing')).toBeNull()
  })

  it('modified combos do not trigger bare-key bindings', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'p', altKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Slideshow playing')).toBeNull()
  })

  it('dropping an image opens its folder with that file preferred', async () => {
    render(<App />)
    await waitFor(() => expect(api.loadDirectory).toHaveBeenCalled())
    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const callsBefore = loadMock.mock.calls.length
    const shell = document.querySelector('.app-shell') as HTMLElement
    // happy-dom's DragEvent init ignores dataTransfer, so build the event by
    // hand and attach the transfer the handler reads.
    api.getPathForFile = vi.fn(() => '/a/2.jpg')
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [{ name: '2.jpg' }], dropEffect: 'none' },
    })
    shell.dispatchEvent(dropEvent)
    await waitFor(() => expect(loadMock.mock.calls.length).toBe(callsBefore + 1))
    expect(loadMock.mock.calls[callsBefore][0]).toBe('/a')
    // The preferred file never crosses IPC — it is consumed inside the hook,
    // so the observable effect is the selection landing on the dropped file.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
  })

  it('shows a loading state instead of the cold-start copy while a folder loads', async () => {
    let release: (value: DirectoryLoadResult) => void = () => {}
    api = makeApi({
      loadDirectory: vi.fn(
        () =>
          new Promise<DirectoryLoadResult>((resolve) => {
            release = resolve
          }),
      ),
    })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(screen.getByText('Loading folder…')).toBeTruthy())
    await act(async () => {
      release({ ok: true, images: [makeImage('/a/1.jpg')] })
    })
    await waitFor(() => expect(screen.queryByText('Loading folder…')).toBeNull())
  })

  it('a failed load reports the main process message and keeps the session', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    loadMock.mockResolvedValueOnce({ ok: false, code: 'scan-failed', message: 'Permission denied.' })
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    await waitFor(() => expect(screen.getByText('Permission denied.')).toBeTruthy())
    expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
  })

  it('ctrl-click extends the selection and the batch bar trashes the set', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    // Establish the single selection deterministically (a plain click routes
    // through the same handler as the mount effect) before extending it, so the
    // ctrl-click can't race the mount-selection effect on a slow runner.
    fireEvent.click(first)
    fireEvent.click(second, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Trash' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))
    await waitFor(() => expect(api.trashFile).toHaveBeenCalledTimes(2))
  })

  it('batch renames as a sequence and batch tags through the API', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    // Select the first explicitly, then Ctrl-click the second to make a
    // two-image selection — deterministic regardless of mount-effect timing.
    fireEvent.click(first)
    fireEvent.click(second, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    expect(screen.getByLabelText('Selection size')).toHaveTextContent('2 selected')

    fireEvent.click(screen.getByRole('button', { name: 'Rename sequence…' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    // The confirm button is a submit inside the form, like the Batch Tags
    // modal; happy-dom does not implement implicit Enter submission.
    fireEvent.click(screen.getByRole('button', { name: 'Rename 2' }))
    await waitFor(() => expect(api.renameFile).toHaveBeenCalledTimes(2))
    expect(api.renameFile).toHaveBeenNthCalledWith(1, '/a/1.jpg', '1 (1).jpg')
    expect(api.renameFile).toHaveBeenNthCalledWith(2, '/a/2.jpg', '2 (2).jpg')

    // The rename reload resets the list; rebuild the selection and tag.
    await waitForThumbnails()
    const firstAfter = document.getElementById('thumbnail-option-0') as HTMLElement
    const secondAfter = document.getElementById('thumbnail-option-1') as HTMLElement
    fireEvent.click(firstAfter)
    fireEvent.click(secondAfter, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Add tags…' }))
    fireEvent.change(screen.getByLabelText('Tags to add'), { target: { value: 'nature, sunset' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add to 2' }))
    await waitFor(() =>
      expect(api.addTags).toHaveBeenCalledWith('/a', ['1.jpg', '2.jpg'], ['nature', 'sunset']),
    )
  })

  it('Escape collapses a multi-selection and Clear empties it', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    fireEvent.click(first)
    fireEvent.click(second, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).not.toBeInTheDocument())

    fireEvent.click(first, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).not.toBeInTheDocument())
  })

  it('shift-click ranges the selection from the anchor', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    fireEvent.click(first)
    fireEvent.click(second, { shiftKey: true })
    await waitFor(() =>
      expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument(),
    )
  })

  it('ctrl-clicking another image deselects it without collapsing the set', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    fireEvent.click(first)
    fireEvent.click(second, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    // Ctrl-click the other member: it leaves the set and the set stays put.
    fireEvent.click(first, { ctrlKey: true })
    await waitFor(() =>
      expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2')
  })

  it('switches theme, persists it, updates dataset.theme, and syncs title bar theme', async () => {
    const setTitleBarTheme = api.setTitleBarTheme as unknown as ReturnType<typeof vi.fn>
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    expect(document.documentElement.dataset.theme).toBe('obsidian')
    expect(setTitleBarTheme).toHaveBeenCalledWith('#111317', '#cbd5e1')

    fireEvent.click(screen.getByRole('button', { name: 'Switch theme' }))
    await waitFor(() => expect(screen.getByRole('menu', { name: 'Themes' })).toBeTruthy())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Darkroom/ }))
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('darkroom')
    })
    // The persisted write is debounced ~300 ms trailing.
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.theme')).toBe('"darkroom"'))
    expect(setTitleBarTheme).toHaveBeenCalledWith('#141416', '#d4d4d8')
  })

  it('filters images by filename in the sidebar and restores them when cleared', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const input = screen.getByRole('textbox', { name: 'Filter by filename' })
    fireEvent.change(input, { target: { value: '2.jpg' } })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    fireEvent.click(screen.getByRole('button', { name: 'Clear filename filter' }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
  })

  it('toggles sidebar collapse state and persists it', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' })
    const main = document.querySelector('.content-grid') as HTMLElement
    expect(screen.getByRole('complementary', { name: 'Image thumbnail list' })).toBeTruthy()
    expect(main.classList.contains('content-grid-sidebar-collapsed')).toBe(false)

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Image thumbnail list' })).toBeNull()
    })
    expect(main.classList.contains('content-grid-sidebar-collapsed')).toBe(true)
    // The persisted write is debounced ~300 ms trailing.
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.sidebarCollapsed')).toBe('true'))

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(screen.getByRole('complementary', { name: 'Image thumbnail list' })).toBeTruthy()
    })
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.sidebarCollapsed')).toBe('false'))
  })

  it('shows the drop overlay while dragging files and hides it on leave or drop', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const shell = document.querySelector('.app-shell') as HTMLElement
    const makeDragEvent = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', {
        value: { types: ['Files'], files: [{ name: '1.jpg' }], dropEffect: 'none' },
      })
      return event
    }

    // The overlay is always mounted; visibility is a direct DOM write.
    const overlay = document.querySelector('.drop-overlay') as HTMLElement
    expect(overlay.style.display).toBe('none')

    fireEvent(shell, makeDragEvent('dragenter'))
    expect(overlay.style.display).not.toBe('none')

    // Nested dragenter/dragleave keeps overlay visible until count returns to 0
    fireEvent(shell, makeDragEvent('dragenter'))
    fireEvent(shell, makeDragEvent('dragleave'))
    expect(overlay.style.display).not.toBe('none')

    fireEvent(shell, makeDragEvent('dragleave'))
    expect(overlay.style.display).toBe('none')

    // Drop also dismisses the overlay
    fireEvent(shell, makeDragEvent('dragenter'))
    expect(overlay.style.display).not.toBe('none')
    fireEvent(shell, makeDragEvent('drop'))
    expect(overlay.style.display).toBe('none')
  })

  it('toggles the active tag filter when clicking a tag chip in the viewer info bar', async () => {
    api = makeApi({
      readTagIndex: vi.fn(async () => ({
        version: 1,
        totalImages: 2,
        curatedTags: ['landscape', 'portrait'],
        images: {
          '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 },
          '2.jpg': { tags: ['portrait'], ext: '.jpg', sizeKb: 2 },
        },
      })),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const tagBtn = await screen.findByRole('button', { name: 'landscape' })
    expect(tagBtn).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(tagBtn)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    expect(screen.getByRole('button', { name: 'landscape' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'landscape' }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(screen.getByRole('button', { name: 'landscape' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('I key toggles the Photo Info panel and fetches EXIF metadata for the selected image', async () => {
    const readExif = vi.fn(async () => ({
      make: 'SONY',
      model: 'ILCE-7M4',
      lens: 'FE 35mm F1.4 GM',
      focalLength: 35,
      focalLength35mm: null,
      aperture: 2.8,
      shutterSpeed: 0.002,
      iso: 400,
      exposureBias: 0,
      dateTaken: '2024-05-10T14:30:00Z',
      colorSpace: 'sP3C',
      orientation: 1,
    }))
    api = makeApi({ readExif })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(readExif).not.toHaveBeenCalled()
    expect(screen.queryByRole('complementary', { name: 'Photo information' })).toBeNull()

    fireEvent.keyDown(window, { key: 'i' })
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Photo information' })).toBeTruthy())
    expect(readExif).toHaveBeenCalledWith('/a/1.jpg')
    await waitFor(() => expect(screen.getByText('SONY ILCE-7M4')).toBeTruthy())
    expect(screen.getByText('35mm')).toBeTruthy()
    expect(screen.getByText('f/2.8')).toBeTruthy()
    expect(screen.getByText('1/500s')).toBeTruthy()
    expect(screen.getByText('ISO 400')).toBeTruthy()
    expect(screen.getByText('Display P3')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'I' })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Photo information' })).toBeNull())
  })

  it('toggles sharpen on the main canvas with the S key', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const canvasImage = () => document.querySelector('.viewer-image') as HTMLElement
    expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(false)

    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(true))

    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(false))
  })

  it('previews the kernel through rAF while dragging the slider, without re-rendering the Viewer', async () => {
    pinDesktopToolbar()
    localStorage.setItem('pictureBrowser.sharpen', 'true')
    // Gate the post-scan metadata batch so its merge render can't land inside
    // the drag window and read as a spurious Viewer render.
    let releaseMetadata: (value: Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>) => void = () => {}
    api = makeApi({
      loadMetadata: vi.fn(
        () =>
          new Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>((resolve) => {
            releaseMetadata = resolve
          }),
      ),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Sharpened at the default 50%: the mount kernel is the 50% one.
    expect(sharpenMatrix().getAttribute('kernelMatrix')).toBe(buildSharpenKernelMatrix(50))

    const viewerBefore = viewerRenders.count
    openSharpenPopover()
    const slider = getSharpenSlider()

    // Drag through several values: each tick writes the kernel imperatively
    // through one coalesced rAF — no App state, no Viewer render.
    for (const value of [60, 90, 120]) {
      fireEvent.change(slider, { target: { value: String(value) } })
      await waitFor(() =>
        expect(sharpenMatrix().getAttribute('kernelMatrix')).toBe(buildSharpenKernelMatrix(value)),
      )
    }
    expect(viewerRenders.count).toBe(viewerBefore)

    await act(async () => {
      releaseMetadata([])
    })
  })

  it('S toggles sharpen off and back on, preserving the committed strength and persisting both keys', async () => {
    localStorage.setItem('pictureBrowser.sharpen', 'true')
    localStorage.setItem('pictureBrowser.sharpenStrength', '140')
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const canvasImage = () => document.querySelector('.viewer-image') as HTMLElement
    expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(true)
    expect(sharpenMatrix().getAttribute('kernelMatrix')).toBe(buildSharpenKernelMatrix(140))

    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(false))
    // Off keeps the remembered strength: the kernel is untouched.
    expect(sharpenMatrix().getAttribute('kernelMatrix')).toBe(buildSharpenKernelMatrix(140))

    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(true))
    expect(sharpenMatrix().getAttribute('kernelMatrix')).toBe(buildSharpenKernelMatrix(140))

    // The persisted writes are debounced ~300 ms trailing.
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.sharpen')).toBe('true'))
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.sharpenStrength')).toBe('140'))
  })

  it('shows a sharpen toast when S is pressed in picture mode', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await act(async () => {
      fireEvent.keyDown(window, { key: 'p' })
    })
    expect(document.querySelector('.app-shell-picture-mode')).toBeTruthy()

    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Sharpen on (50%)'))
  })

  it('a focused slider keeps arrow keys for itself instead of navigating images', async () => {
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    openSharpenPopover()
    const slider = getSharpenSlider()
    slider.focus()
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
  })

  it('/ key expands a collapsed sidebar and focuses the filename filter input', async () => {
    localStorage.setItem('pictureBrowser.sidebarCollapsed', 'true')
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(screen.queryByRole('complementary', { name: 'Image thumbnail list' })).toBeNull()

    fireEvent.keyDown(window, { key: '/' })
    const input = await screen.findByRole('textbox', { name: 'Filter by filename' })
    expect(screen.getByRole('complementary', { name: 'Image thumbnail list' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(input))
  })

  it('displays position text in the viewer info bar when the sidebar is collapsed', async () => {
    localStorage.setItem('pictureBrowser.sidebarCollapsed', 'true')
    render(<App />)
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Image thumbnail list' })).toBeNull())
    expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('persists recent folders, syncs them to main process, and loads on onOpenRecentFolder', async () => {
    let openRecentCallback: ((folderPath: string) => void) | null = null
    const setRecentFolders = vi.fn(async () => {})
    const loadDirectory = vi.fn(async (dir: string) => ({
      ok: true as const,
      images: [makeImage(`${dir}/1.jpg`), makeImage(`${dir}/2.jpg`)],
    }))
    api = makeApi({
      loadDirectory,
      setRecentFolders,
      onOpenRecentFolder: vi.fn((cb) => {
        openRecentCallback = cb
        return () => {}
      }),
    })
    window.pictureBrowserAPI = api
    render(<App />)

    await waitFor(() => {
      expect(localStorage.getItem('pictureBrowser.recentFolders')).toBe(JSON.stringify(['/a']))
    })
    expect(setRecentFolders).toHaveBeenCalledWith(['/a'])

    expect(openRecentCallback).not.toBeNull()
    act(() => {
      openRecentCallback!('/b')
    })

    await waitFor(() => {
      expect(loadDirectory).toHaveBeenCalledWith('/b')
    })
    await waitFor(() => {
      expect(localStorage.getItem('pictureBrowser.recentFolders')).toBe(JSON.stringify(['/b', '/a']))
    })
    expect(setRecentFolders).toHaveBeenCalledWith(['/b', '/a'])
  })

  it('opens the context menu on stage right-click and copies file path with a toast', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })

    const menu = await screen.findByRole('menu')
    expect(menu).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy File Path' }))
    await waitFor(() => {
      expect(api.copyFilePath).toHaveBeenCalledWith('/a/1.jpg')
    })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Copied file path')
    })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('F2 opens Rename Image dialog, calls renameFile, and reloads with the renamed file selected', async () => {
    const loadDirectory = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')] })
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/2.jpg'), makeImage('/a/renamed.jpg')] })
    const renameFile = vi.fn(async () => ({
      ok: true as const,
      newPath: '/a/renamed.jpg',
      newName: 'renamed.jpg',
    }))
    api = makeApi({ loadDirectory, renameFile })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(window, { key: 'F2' })
    // The dialog opens on a state flip; give a slow CI runner room before
    // asserting on its input (findByRole's default 1000 ms was tight).
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy(), { timeout: 3000 })
    const input = screen.getByRole('textbox', { name: 'New file name' })
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.change(input, { target: { value: 'renamed.jpg' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))

    await waitFor(() => {
      expect(renameFile).toHaveBeenCalledWith('/a/1.jpg', 'renamed.jpg')
    })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Renamed to renamed.jpg')
    })
    await waitFor(() => {
      expect(document.title).toBe('renamed.jpg — Picture Browser')
    })
  })

  it('Delete calls trashFile, shows toast, and reloads with the next neighbor selected', async () => {
    const loadDirectory = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')] })
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/2.jpg'), makeImage('/a/3.jpg')] })
    const trashFile = vi.fn(async () => ({ ok: true as const }))
    api = makeApi({ loadDirectory, trashFile })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => {
      expect(trashFile).toHaveBeenCalledWith('/a/1.jpg')
    })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Moved 1.jpg to Trash')
    })
    await waitFor(() => {
      expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
      expect(document.title).toBe('2.jpg — Picture Browser')
    })
  })

  it('Ctrl+C copies the image only when focus is outside inputs and there is no text selection', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })
    await waitFor(() => {
      expect(api.copyImageToClipboard).toHaveBeenCalledWith('/a/1.jpg')
    })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Copied image to clipboard')
    })

    const copyMock = api.copyImageToClipboard as unknown as ReturnType<typeof vi.fn>
    copyMock.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Edit folder path' }))
    const pathInput = screen.getByRole('textbox', { name: 'Folder path' })
    pathInput.focus()
    fireEvent.keyDown(pathInput, { key: 'c', ctrlKey: true })
    expect(copyMock).not.toHaveBeenCalled()
  })

  it('deferred filename search keeps the input synchronous, converges the list, and spares Viewer/Toolbar', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const viewerBefore = viewerRenders.count
    const toolbarBefore = toolbarRenders.count
    const input = screen.getByRole('textbox', { name: 'Filter by filename' })

    // The input is controlled and synchronous: it shows the keystroke at once.
    fireEvent.change(input, { target: { value: '1.jpg' } })
    expect(input).toHaveValue('1.jpg')

    // The deferred filter chain converges to the filtered list.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // Toolbar consumes nothing the filter chain touches: it never re-rendered.
    expect(toolbarRenders.count).toBe(toolbarBefore)
    // Viewer re-rendered exactly once — for the deferred list itself, not for
    // the keystroke's high-priority pass.
    expect(viewerRenders.count).toBe(viewerBefore + 1)
  })

  it('unrelated root state does not re-render the memoized Viewer', async () => {
    // Gate the post-scan metadata batch so its merge render lands before the
    // baseline instead of racing the context-menu assertion. The default mock
    // resolves immediately, and on a slower CI runner that merge can land
    // inside the window and read as a spurious Viewer render.
    let releaseMetadata: (value: Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>) => void = () => {}
    api = makeApi({
      loadMetadata: vi.fn(
        () =>
          new Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>((resolve) => {
            releaseMetadata = resolve
          }),
      ),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Land the metadata batch and flush its merge render before the baseline.
    await act(async () => {
      releaseMetadata(
        ['/a/1.jpg', '/a/2.jpg'].map((path) => ({
          path,
          size: 2048,
          modifiedTime: 1000,
          width: 4000,
          height: 3000,
          mimeType: 'image/jpeg',
          isAnimated: false,
        })),
      )
    })

    const viewerBefore = viewerRenders.count
    // Opening the context menu is root state the Viewer does not consume.
    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(viewerRenders.count).toBe(viewerBefore)
  })

  it('does not re-sort on a metadata batch when the sort field keys are unchanged', async () => {
    localStorage.setItem('pictureBrowser.sortField', '"size"')
    const sizes: Record<string, number> = { '/a/big.jpg': 3000, '/a/mid.jpg': 2000, '/a/small.jpg': 1000 }
    const skeleton = (path: string): ImageItem => ({
      path,
      name: path.split('/').pop() ?? path,
      size: sizes[path],
      modifiedTime: 0,
      width: null,
      height: null,
      resolution: null,
      mimeType: 'image/jpeg',
      isAnimated: false,
      metadataPending: true,
    })
    let releaseMetadata: (value: Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>) => void = () => {}
    api = makeApi({
      loadDirectory: vi.fn(async () => ({
        ok: true as const,
        images: [skeleton('/a/big.jpg'), skeleton('/a/mid.jpg'), skeleton('/a/small.jpg')],
      })),
      // Gated so the batches land exactly when the test says they do.
      loadMetadata: vi.fn(
        () =>
          new Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>((resolve) => {
            releaseMetadata = resolve
          }),
      ),
      loadDimensions: vi.fn(async (paths: string[]) =>
        paths.map((path) => ({ path, width: 1920, height: 1080 }))
      ),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    // The selection is path-based: the first scanned image (big.jpg) sits at
    // the END of the size-ascending list, so the viewer reads 3 / 3.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('3 / 3'))

    // The skeleton list is sorted once (plus the empty initial array). From
    // here, no batch may re-sort while the size keys stand still.
    const sortsAfterLoad = sortCalls.count

    // Metadata batch: sizes unchanged, modifiedTime/dims move.
    await act(async () => {
      releaseMetadata(
        ['/a/big.jpg', '/a/mid.jpg', '/a/small.jpg'].map((path) => ({
          path,
          size: sizes[path],
          modifiedTime: 1000,
          width: null,
          height: null,
          mimeType: 'image/jpeg',
          isAnimated: false,
        })),
      )
    })
    // The dimension fill lands next (widths were null): also key-neutral.
    await waitFor(() => expect(screen.getAllByText('1920 × 1080').length).toBeGreaterThan(0))

    expect(sortCalls.count).toBe(sortsAfterLoad)
    // And the order is the size-ascending one.
    expect(document.getElementById('thumbnail-option-0')).toHaveAttribute('title', 'small.jpg')
  })

  it('caches readExif results per path and answers re-opens from the cache', async () => {
    const readExif = vi.fn(async () => ({
      make: 'SONY',
      model: 'ILCE-7M4',
      lens: 'FE 35mm F1.4 GM',
      focalLength: 35,
      focalLength35mm: null,
      aperture: 2.8,
      shutterSpeed: 0.002,
      iso: 400,
      exposureBias: 0,
      dateTaken: '2024-05-10T14:30:00Z',
      colorSpace: 'sP3C',
      orientation: 1,
    }))
    api = makeApi({ readExif })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Open EXIF for image 1: one IPC read.
    fireEvent.keyDown(window, { key: 'i' })
    await waitFor(() => expect(readExif).toHaveBeenCalledWith('/a/1.jpg'))
    await waitFor(() => expect(screen.getByText('SONY ILCE-7M4')).toBeTruthy())

    // Navigate away and back with the panel open: image 2 reads once, and the
    // return to image 1 is answered from the LRU cache.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await waitFor(() => expect(readExif).toHaveBeenCalledTimes(2))
    expect(screen.getByText('SONY ILCE-7M4')).toBeTruthy()
  })

  it('invalidates the cached EXIF when the file content changes on disk', async () => {
    const readExif = vi.fn(async () => ({
      make: 'SONY',
      model: 'ILCE-7M4',
      lens: null,
      focalLength: null,
      focalLength35mm: null,
      aperture: null,
      shutterSpeed: null,
      iso: null,
      exposureBias: null,
      dateTaken: null,
      colorSpace: null,
      orientation: 1,
    }))
    let dirChanged: (() => void) | null = null
    const skeleton = (path: string, size: number, modifiedTime: number) => ({
      path,
      name: path.split('/').pop() ?? path,
      size,
      modifiedTime,
      width: 4000,
      height: 3000,
      resolution: 12000000,
      mimeType: 'image/jpeg',
      isAnimated: false,
      metadataPending: false,
    })
    const loadDirectory = vi.fn(async () => ({
      ok: true as const,
      images: [skeleton('/a/1.jpg', 2048, 1000), skeleton('/a/2.jpg', 2048, 1000)],
    }))
    api = makeApi({
      readExif,
      loadDirectory,
      onDirectoryChanged: vi.fn((cb: () => void) => {
        dirChanged = cb
        return () => {}
      }),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(window, { key: 'i' })
    await waitFor(() => expect(readExif).toHaveBeenCalledTimes(1))

    // External edit at the same path: new mtime/size. The watcher reload updates
    // the list; the EXIF cache key (path|mtime|size) no longer matches, so the
    // open panel re-reads instead of serving the stale entry.
    loadDirectory.mockResolvedValue({
      ok: true as const,
      images: [skeleton('/a/1.jpg', 4096, 2000), skeleton('/a/2.jpg', 2048, 1000)],
    })
    await act(async () => {
      dirChanged?.()
    })
    await waitFor(() => expect(readExif).toHaveBeenCalledTimes(2))
  })

  it('hides the cursor and shows the exit pill via direct DOM writes in picture mode', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    vi.useFakeTimers()
    try {
      // Enter picture mode.
      await act(async () => {
        fireEvent.keyDown(window, { key: 'p' })
      })
      // No waitFor past this point: its polling timers are faked now, and the
      // picture-mode render already flushed inside the act above.
      expect(document.querySelector('.app-shell-picture-mode')).toBeTruthy()

      const shell = document.querySelector('.app-shell') as HTMLElement
      const pill = document.querySelector('.mode-exit-pill') as HTMLElement
      expect(pill).toBeTruthy()
      expect(pill.style.display).toBe('none')

      // Pointer movement arms the pill; the cursor is still visible.
      act(() => {
        vi.advanceTimersByTime(300)
        window.dispatchEvent(new Event('mousemove'))
      })
      expect(pill.style.display).toBe('')
      expect(shell.classList.contains('app-shell-cursor-hidden')).toBe(false)

      // After 2.5s of stillness the cursor hides and the pill hides with it.
      act(() => {
        vi.advanceTimersByTime(2500)
      })
      expect(shell.classList.contains('app-shell-cursor-hidden')).toBe(true)
      expect(pill.style.display).toBe('none')

      // Movement restores the cursor and re-arms the pill.
      act(() => {
        vi.advanceTimersByTime(300)
        window.dispatchEvent(new Event('mousemove'))
      })
      expect(shell.classList.contains('app-shell-cursor-hidden')).toBe(false)
      expect(pill.style.display).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips preview warming while metadata streams and warms once it settles', async () => {
    const warmPreviews = vi.fn(async (_items: Array<{ path: string; mtime: number; size: number }>) => {})
    let releaseMetadata: (value: Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>) => void = () => {}
    api = makeApi({
      warmPreviews,
      loadDirectory: vi.fn(async () => ({
        ok: true as const,
        images: ['/a/1.jpg', '/a/2.jpg', '/a/3.jpg'].map((path) => ({
          path,
          name: path.split('/').pop() ?? path,
          size: 0,
          modifiedTime: 0,
          width: null,
          height: null,
          resolution: null,
          mimeType: 'image/jpeg',
          isAnimated: false,
          metadataPending: true,
        })),
      })),
      loadMetadata: vi.fn(
        () =>
          new Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>((resolve) => {
            releaseMetadata = resolve
          }),
      ),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))

    // Metadata in flight: the warmer skips entirely.
    expect(warmPreviews).not.toHaveBeenCalled()

    await act(async () => {
      releaseMetadata(
        ['/a/1.jpg', '/a/2.jpg', '/a/3.jpg'].map((path) => ({
          path,
          size: 2048,
          modifiedTime: 1000,
          width: 4000,
          height: 3000,
          mimeType: 'image/jpeg',
          isAnimated: false,
        })),
      )
    })

    // Settled: one debounced warm walk over the real candidates.
    await waitFor(() => expect(warmPreviews).toHaveBeenCalledTimes(1), { timeout: 2000 })
    const warmed = warmPreviews.mock.calls[0][0] as Array<{ path: string }>
    expect(warmed.length).toBe(2)
  })

  it('re-warms when an order-only re-sort changes a neighbour of the selection', async () => {
    const warmPreviews = vi.fn(async (_items: Array<{ path: string; mtime: number; size: number }>) => {})
    window.pictureBrowserAPI = { ...makeApi(), warmPreviews }
    const mk = (path: string, size: number): ImageItem => ({
      path,
      name: path.split('/').pop() ?? path,
      size,
      modifiedTime: 1000,
      width: 4000,
      height: 3000,
      resolution: 12000000,
      mimeType: 'image/jpeg',
      isAnimated: false,
      metadataPending: false,
    })
    // a.jpg is the smallest, so it stays at index 0 across the re-sort; b and c
    // swap, changing the neighbour at index 1.
    const before = [mk('/a/a.jpg', 1000), mk('/a/b.jpg', 3000), mk('/a/c.jpg', 2000)]
    const after = [mk('/a/a.jpg', 1000), mk('/a/c.jpg', 2000), mk('/a/b.jpg', 3000)]
    const { rerender } = render(<WarmerHarness images={before} />)
    await waitFor(() => expect(warmPreviews).toHaveBeenCalledTimes(1), { timeout: 2000 })
    // Order-only re-sort: the selection stays at index 0, but the neighbour at
    // index 1 is now c. The signature includes neighbour paths, so warming
    // re-fires (the old size/modified sums alone were commutative and looked
    // identical, which would have skipped the new neighbour).
    rerender(<WarmerHarness images={after} />)
    await waitFor(() => expect(warmPreviews).toHaveBeenCalledTimes(2), { timeout: 2000 })
    const second = warmPreviews.mock.calls[1][0] as Array<{ path: string }>
    expect(second.map((item) => item.path)).toContain('/a/c.jpg')
  })
})
