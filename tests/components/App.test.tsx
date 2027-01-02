import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { memo, type ComponentProps } from 'react'
import App from '../../src/App'
import { usePreviewWarmer } from '../../src/hooks/usePreviewWarmer'
import type { DirectoryLoadResult, ImageItem, TagIndex } from '../../src/types'
import { buildSharpenKernelMatrix } from '../../src/utils/sharpen'
import { UNSUPPORTED_UPDATE_MESSAGE, type UpdateStatus } from '../../electron/updater'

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

function makeTagIndex(images: Record<string, { tags: string[]; ext: string; sizeKb: number; favorite?: boolean }>): TagIndex {
  return {
    version: 1,
    totalImages: Object.keys(images).length,
    curatedTags: [...new Set(Object.values(images).flatMap((entry) => entry.tags))],
    images,
  }
}

// Simulates the main-process tags:update: applies add/remove to the named
// images' entries, drops entries whose tags become empty, and recomputes
// curatedTags — so composition tests can assert the full round trip.
function applyTagUpdate(
  existing: TagIndex | null,
  payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean },
): TagIndex {
  const images: Record<string, { tags: string[]; ext: string; sizeKb: number; favorite?: boolean }> = {}
  for (const [key, entry] of Object.entries(existing?.images ?? {})) {
    images[key] = { ...entry, tags: [...entry.tags] }
  }
  for (const name of payload.names) {
    const entry = images[name] ?? { tags: [], ext: name.slice(name.lastIndexOf('.')), sizeKb: 2 }
    const tags = [...entry.tags]
    for (const tag of payload.add ?? []) {
      if (!tags.includes(tag)) {
        tags.push(tag)
      }
    }
    const nextTags = tags.filter((tag) => !(payload.remove ?? []).includes(tag))
    // The main-process favorite rules (design doc §2.2): favorite === true
    // stars the entry — kept even when its tags are empty; favorite === false
    // clears the property and prunes the entry when its tags are empty;
    // undefined preserves whatever the entry already carries.
    if (payload.favorite === true) {
      images[name] = { ...entry, tags: nextTags, favorite: true }
    } else if (payload.favorite === false) {
      const next = { ...entry, tags: nextTags }
      delete next.favorite
      if (nextTags.length === 0) {
        delete images[name]
      } else {
        images[name] = next
      }
    } else if (nextTags.length === 0) {
      delete images[name]
    } else {
      images[name] = { ...entry, tags: nextTags }
    }
  }
  return makeTagIndex(images)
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
    getInitialFilePath: vi.fn(async () => '/a/1.jpg'),
    getVersion: vi.fn(async () => '1.4.4-test'),
    getPathForFile: vi.fn(() => '/a/1.jpg'),
    readTagIndex: vi.fn(async () => null),
    addTags: vi.fn(async () => true),
    updateTags: vi.fn(async (_directoryPath: string, payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean }) => ({
      ok: true as const,
      index: applyTagUpdate(null, payload),
    })),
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

// A folder with a live tag index: readTagIndex serves the current index and
// updateTags applies add/remove to it exactly like the main process would, so
// composition tests can assert the full round trip without a real disk.
function makeTaggingApi(initialIndex: TagIndex | null, overrides: Partial<ApiType> = {}) {
  let index = initialIndex
  const updateTags = vi.fn(
    async (_directoryPath: string, payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean }) => {
      index = applyTagUpdate(index, payload)
      return { ok: true as const, index }
    },
  )
  const api = makeApi({
    readTagIndex: vi.fn(async () => index),
    updateTags,
    ...overrides,
  })
  return { api, updateTags }
}

// The TagEditor auto-focuses its input on open; grab it without depending on
// the component's markup (it is owned by another agent).
async function waitForTagEditorInput(): Promise<HTMLInputElement> {
  return waitFor(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement)) {
      throw new Error('Tag editor input is not focused')
    }
    return active
  })
}

// The virtualized sidebar renders its rows only after its ResizeObserver
// measures the viewport, which on a slow runner can land after the viewer's
// position label. Wait for the thumbnail options before grabbing them.
async function waitForThumbnails(count = 2) {
  for (let i = 0; i < count; i++) {
    await waitFor(() => expect(document.getElementById(`thumbnail-option-${i}`)).toBeTruthy())
  }
}

// Grid View tiles carry id `grid-tile-${index}`; wait for them before grabbing.
async function waitForGridTiles(count = 2) {
  for (let i = 0; i < count; i++) {
    await waitFor(() => expect(document.getElementById(`grid-tile-${i}`)).toBeTruthy())
  }
}

// The contact sheet is the only surface that renders `.grid-view`; its absence
// means the Loupe Viewer is on screen.
function isGridView(): boolean {
  return document.querySelector('.grid-view') !== null
}

// Reads the live column count off the rendered grid window so 2D-navigation
// assertions move by exactly the columns the grid actually computed.
function readGridColumns(): number {
  const gridWindow = document.querySelector('.grid-window') as HTMLElement | null
  const match = /repeat\((\d+)/.exec(gridWindow?.style.gridTemplateColumns ?? '')
  return match ? Number(match[1]) : 1
}

// --- Compare mode helpers ----------------------------------------------------

// Compare renders a `.compare-split` stage holding two `.compare-pane` columns
// (left first, right second); the active pane carries `.compare-pane-active`
// and each pane footer is a `.compare-pane-bar`. The corner badge is the
// element whose text is exactly the side letter ('A' left, 'B' right).
function isCompareView(): boolean {
  return document.querySelector('.compare-split') !== null
}

function getComparePanes(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.compare-pane')) as HTMLElement[]
}

function getActivePaneIndex(): number {
  return getComparePanes().findIndex((pane) => pane.classList.contains('compare-pane-active'))
}

function paneBarText(index: number): string {
  const pane = getComparePanes()[index]
  return (pane?.querySelector('.compare-pane-bar') as HTMLElement | null)?.textContent ?? ''
}

function paneBadge(index: number): string {
  const pane = getComparePanes()[index]
  if (!pane) return ''
  const badge = Array.from(pane.querySelectorAll('span, div')).find(
    (element) => element.textContent?.trim() === 'A' || element.textContent?.trim() === 'B',
  )
  return badge?.textContent?.trim() ?? ''
}

// Press C and wait for the split stage to mount.
async function enterCompare(): Promise<void> {
  fireEvent.keyDown(window, { key: 'c' })
  await waitFor(() => expect(isCompareView()).toBe(true))
}

// A three-image folder: the default two-image mock leaves no room to observe
// stepping, skipping, or advancing past a trashed pane.
function makeThreeImageApi(): ApiType {
  return makeApi({
    loadDirectory: vi.fn(async () => ({
      ok: true as const,
      images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')],
    })),
  })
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
    document.title = 'Darkframe'
  })

  afterEach(() => {
    delete window.pictureBrowserAPI
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  it('loads the restored folder on mount and shows the first image', async () => {
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    // The preferred file never crosses IPC — useDirectory consumes it internally
    // — so the observable effect of the file launch is the folder load plus the
    // selected photo landing in the Loupe (title + position below).
    await waitFor(() => {
      expect(api.loadDirectory).toHaveBeenCalledWith('/a')
    })
    await waitFor(() => {
      expect(document.title).toBe('1.jpg — Darkframe')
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
    const refresh = screen.getByRole('button', { name: /refresh/i }) as HTMLButtonElement
    // On a slow runner the first load can still be in flight when the click
    // lands, leaving Refresh disabled and the mocked rejection unconsumed.
    await waitFor(() => expect(refresh.disabled).toBe(false))
    fireEvent.click(refresh)
    // The banner lands on a state flip after the mocked load rejects.
    await waitFor(() => expect(screen.getByText('Permission denied.')).toBeTruthy(), { timeout: 3000 })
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

    // "Add tags…" now opens the unified TagEditor instead of the old modal:
    // type into its auto-focused input and press Enter to commit.
    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Add tags…' }))
    const editorInput = await waitForTagEditorInput()
    fireEvent.change(editorInput, { target: { value: 'nature' } })
    fireEvent.keyDown(editorInput, { key: 'Enter' })
    await waitFor(() =>
      expect(api.updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg', '2.jpg'], add: ['nature'] }),
    )
    // The viewer chip updates immediately from the returned index, and the
    // batch path never rescans the folder.
    await waitFor(() => {
      const viewerBar = document.querySelector('.viewer-info-bar')
      expect(viewerBar?.textContent).toContain('nature')
    })
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('T opens the quick tag editor for a single image and updates chips without reloading', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length

    fireEvent.keyDown(window, { key: 't' })
    // The editor-open waits get generous slack: under parallel worker load the
    // 1000 ms default was occasionally tight, and even 3000 ms missed once on
    // the slowest coverage-instrumented runners.
    await waitFor(() => expect(screen.getByText('Tag · 1.jpg')).toBeInTheDocument(), { timeout: 6000 })

    const editorInput = await waitForTagEditorInput()
    fireEvent.change(editorInput, { target: { value: 'portrait' } })
    fireEvent.keyDown(editorInput, { key: 'Enter' })

    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg'], add: ['portrait'] }),
    )
    // The viewer chip updates immediately from the returned index...
    await waitFor(() => {
      const viewerBar = document.querySelector('.viewer-info-bar')
      expect(viewerBar?.textContent).toContain('portrait')
    })
    // ...and the folder was never rescanned.
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('T with two images selected opens the multi-selection editor', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    await waitForThumbnails()
    const first = document.getElementById('thumbnail-option-0') as HTMLElement
    const second = document.getElementById('thumbnail-option-1') as HTMLElement
    fireEvent.click(first)
    fireEvent.click(second, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(screen.getByText('Tags · 2 selected')).toBeInTheDocument(), { timeout: 3000 })
  })

  it('Shift+T toasts without opening the filter when the folder has no tags', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('No tags in this folder yet — press T to add tags'),
    )
    // The empty modal must NOT open: its focused search box would swallow the
    // very T the toast tells the user to press next.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Untagged mode shows only untagged photos and tagging one updates the list live', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
      {
        loadDirectory: vi.fn(async () => ({
          ok: true as const,
          images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')],
        })),
      },
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))

    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('radio', { name: 'Untagged' }))
    // Only the two untagged photos remain.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Close the filter and tag the first untagged photo.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(screen.getByText('Tag · 2.jpg')).toBeInTheDocument(), { timeout: 3000 })

    const editorInput = await waitForTagEditorInput()
    fireEvent.change(editorInput, { target: { value: 'night' } })
    fireEvent.keyDown(editorInput, { key: 'Enter' })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['2.jpg'], add: ['night'] }),
    )
    // The filtered list updates live: 2.jpg is tagged now, leaving only 3.jpg.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // Clear while Untagged is active resets the mode back to AND (and the
    // empty selection), so the full list returns instead of staying stuck.
    // The editor is still open after the commit (Enter-with-text only
    // clears the input), and anyModalOpen swallows Shift+T behind it — so
    // close it with an empty Enter first.
    fireEvent.keyDown(editorInput, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByText('Tag · 2.jpg')).not.toBeInTheDocument())
    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    // The full list returns (selection stays on 3.jpg, the last one).
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('3 / 3'))
  })

  it('Ctrl+A selects all filtered images and yields in inputs and modals', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Start from a single selection so select-all is observable.
    await waitForThumbnails()
    fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    await waitFor(() =>
      expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument(),
    )

    // Narrow the filter to one image: the selection (2) is now a superset of
    // the filtered list (1), so a fired Ctrl+A would shrink it to 1.
    const input = screen.getByRole('textbox', { name: 'Filter by filename' })
    fireEvent.change(input, { target: { value: '2.jpg' } })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    input.focus()
    fireEvent.keyDown(input, { key: 'a', ctrlKey: true })
    // Yielded inside the input: the selection is untouched.
    expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument()

    // Same yield while a modal owns the keyboard.
    input.blur()
    fireEvent.keyDown(window, { key: 'F1' })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument()
  })

  it('bare viewer shortcuts do not fire behind the open tag editor', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(screen.getByText('Tag · 1.jpg')).toBeInTheDocument())

    const toggleFullscreen = api.toggleFullscreen as unknown as ReturnType<typeof vi.fn>

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.queryByText('Slideshow playing')).toBeNull()
    fireEvent.keyDown(window, { key: 'f' })
    expect(toggleFullscreen).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 's' })
    expect((document.querySelector('.viewer-image') as HTMLElement).classList.contains('viewer-image-sharpened')).toBe(false)
  })

  it('context menu Edit tags… and the viewer info-bar button open the tag editor', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit tags/ }))
    await waitFor(() => expect(screen.getByText('Tag · 1.jpg')).toBeInTheDocument(), { timeout: 3000 })

    // Close the editor with Escape, then use the viewer info-bar button.
    const editorInput = await waitForTagEditorInput()
    fireEvent.keyDown(editorInput, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Tag · 1.jpg')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }))
    await waitFor(() => expect(screen.getByText('Tag · 1.jpg')).toBeInTheDocument(), { timeout: 3000 })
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

  it('never applies the persisted sharpen on WebKit and keeps S a no-op there', async () => {
    // WebKit UA stub (design doc §2.2): supportsSvgSharpen() reads navigator
    // at mount, so the stub must land before the render.
    const originalUA = window.navigator.userAgent
    const originalTouchPoints = window.navigator.maxTouchPoints
    Object.defineProperty(window.navigator, 'userAgent', {
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window.navigator, 'maxTouchPoints', {
      value: 5,
      configurable: true,
      writable: true,
    })
    try {
      // The persisted preference must never leak onto the canvas.
      localStorage.setItem('pictureBrowser.sharpen', 'true')
      render(<App />)
      await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

      const canvasImage = () => document.querySelector('.viewer-image') as HTMLElement
      expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(false)
      // The filter defs are not mounted on WebKit at all.
      expect(document.querySelector('.svg-filter-defs')).toBeNull()
      // S is a no-op: the class stays off and the persisted key is untouched.
      fireEvent.keyDown(window, { key: 's' })
      expect(canvasImage().classList.contains('viewer-image-sharpened')).toBe(false)
      expect(localStorage.getItem('pictureBrowser.sharpen')).toBe('true')
    } finally {
      Object.defineProperty(window.navigator, 'userAgent', {
        value: originalUA,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(window.navigator, 'maxTouchPoints', {
        value: originalTouchPoints,
        configurable: true,
        writable: true,
      })
    }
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

    openSharpenPopover()
    const slider = getSharpenSlider()
    // Baseline AFTER the popover opens: that open-render is not part of the
    // drag window, and on a slow runner it can otherwise land inside it and
    // read as a spurious extra Viewer render.
    const viewerBefore = viewerRenders.count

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
    // asserting on its input (findByRole's default 1000 ms was tight, and the
    // coverage-instrumented run on CI needs more headroom than 3 s).
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy(), { timeout: 6000 })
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
      expect(document.title).toBe('renamed.jpg — Darkframe')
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
      expect(document.title).toBe('2.jpg — Darkframe')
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
    // Gate the post-scan metadata batch (same trick as the test below) so its
    // merge render lands before the baseline instead of racing the keystroke
    // window and reading as a spurious extra Viewer render on a slow runner.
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
    const toolbarBefore = toolbarRenders.count
    const input = screen.getByRole('textbox', { name: 'Filter by filename' })

    // The input is controlled and synchronous: it shows the keystroke at once.
    fireEvent.change(input, { target: { value: '1.jpg' } })
    expect(input).toHaveValue('1.jpg')

    // The deferred filter chain converges to the filtered list.
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // The Toolbar's only filtered-view input is canCompare (filteredImages.length
    // >= 2); typing '1.jpg' drops the folder from two to one image, flipping it
    // and re-rendering the Toolbar exactly once. The keystroke itself costs the
    // Viewer exactly one render — for the deferred list, not a high-priority pass.
    expect(toolbarRenders.count).toBe(toolbarBefore + 1)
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

  it('skips the EXIF read while the selected image is still a metadata skeleton', async () => {
    const readExif = vi.fn(async () => null)
    let releaseMetadata: (value: Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>) => void = () => {}
    api = makeApi({
      readExif,
      loadDirectory: vi.fn(async () => ({
        ok: true as const,
        images: [
          {
            path: '/a/1.jpg',
            name: '1.jpg',
            size: 0,
            modifiedTime: 0,
            width: null,
            height: null,
            resolution: null,
            mimeType: 'image/jpeg',
            isAnimated: false,
            metadataPending: true,
          },
        ],
      })),
      // Gated so the Phase B hydration lands exactly when the test says.
      loadMetadata: vi.fn(
        () =>
          new Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>((resolve) => {
            releaseMetadata = resolve
          }),
      ),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // Open the panel while the skeleton is still pending: no IPC read yet —
    // the cache key would be path|0|0 and the read would repeat the moment
    // Phase B hydrates the real stats.
    fireEvent.keyDown(window, { key: 'i' })
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Photo information' })).toBeTruthy())
    expect(readExif).not.toHaveBeenCalled()

    // Phase B hydrates: the real stats land and the single read fires.
    await act(async () => {
      releaseMetadata([
        { path: '/a/1.jpg', size: 2048, modifiedTime: 1000, width: 4000, height: 3000, mimeType: 'image/jpeg', isAnimated: false },
      ])
    })
    await waitFor(() => expect(readExif).toHaveBeenCalledWith('/a/1.jpg'))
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

  // --- Grid View (contact sheet) composition --------------------------------

  it('boots into Grid View when launched without an initial file', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    expect(screen.queryByLabelText('Image position')).toBeNull()
  })

  it('gives the grid the full panel width when the sidebar hides in Grid View', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    // The sidebar child is gone in Grid View, so the two-track template would
    // strand the panel in the empty auto track (one column on any screen).
    expect((document.querySelector('main') as HTMLElement).className).toContain('content-grid-sidebar-collapsed')
  })

  it('boots into Loupe View when launched with an initial file', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => '/a/1.jpg') })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(isGridView()).toBe(false)
  })

  it('Enter on a focused grid button activates it instead of switching to Loupe', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()

    const mediumBtn = screen.getByRole('radio', { name: /medium/i })
    mediumBtn.focus()
    fireEvent.keyDown(window, { key: 'Enter' })
    // The button owns Enter: the grid stays put.
    expect(isGridView()).toBe(true)
    // With focus off the button, Enter opens the active photo in Loupe.
    mediumBtn.blur()
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(isGridView()).toBe(false))
  })

  it('a bare arrow collapses an existing multi-selection in Grid View', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()

    fireEvent.click(document.getElementById('grid-tile-0') as HTMLElement)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(document.querySelector('.batch-bar')).toBeTruthy())

    // Plain ArrowLeft moves to tile 1 and must collapse the selection to it.
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(document.querySelector('.batch-bar')).toBeNull())
  })

  it('keeps Loupe View across a same-folder watcher reload', async () => {
    let dirChanged: (() => void) | null = null
    api = makeApi({
      onDirectoryChanged: vi.fn((cb: () => void) => {
        dirChanged = cb
        return () => {}
      }),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(isGridView()).toBe(false)
    await act(async () => {
      dirChanged?.()
    })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    // A same-folder reload never yanks the user back into Grid View.
    expect(isGridView()).toBe(false)
  })

  it('G toggles between Loupe and Grid View', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(isGridView()).toBe(false)
  })

  it('Enter in Grid View opens the selected photo in Loupe', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    expect(isGridView()).toBe(false)
  })

  it('double-clicking a grid tile opens it in Loupe', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.doubleClick(document.getElementById('grid-tile-1') as HTMLElement)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    expect(isGridView()).toBe(false)
  })

  it('Esc in Grid View collapses the multi-selection first, then exits to Loupe', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.click(document.getElementById('grid-tile-0') as HTMLElement)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    // First Esc collapses the selection and stays in Grid View.
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).not.toBeInTheDocument())
    expect(isGridView()).toBe(true)
    // Second Esc exits Grid View back to Loupe.
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(isGridView()).toBe(false))
    expect(screen.getByLabelText('Image position')).toBeTruthy()
  })

  it('ArrowDown moves the grid selection by a whole row', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    const columns = readGridColumns()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    await waitFor(() => {
      expect(document.querySelector('.grid-tile-selected')?.id).toBe(`grid-tile-${columns}`)
    })
  })

  it('Shift+ArrowRight extends the grid selection and opens the batch bar', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    await waitFor(() =>
      expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument(),
    )
  })

  it('Shift+ArrowDown extends the grid selection by a row', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true })
    await waitFor(() =>
      expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument(),
    )
  })

  it('T opens the quick tag editor in Grid View', async () => {
    const { api: taggingApi } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(screen.getByText('Tag · 1.jpg')).toBeInTheDocument(), { timeout: 3000 })
  })

  it('Shift+T opens the tag filter in Grid View', async () => {
    const { api: taggingApi } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
  })

  it('Ctrl+A selects all filtered tiles in Grid View', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    await waitFor(() =>
      expect(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByText('2 selected')).toBeInTheDocument(),
    )
  })

  it('/ focuses the grid search input in Grid View', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: '/' })
    const input = await screen.findByRole('textbox', { name: 'Filter by filename' })
    await waitFor(() => expect(document.activeElement).toBe(input))
  })

  it('Del on a multi-selection opens the batch trash confirmation in Grid View', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.click(document.getElementById('grid-tile-0') as HTMLElement)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
  })

  it('P in Grid View switches to Loupe and activates picture mode', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await act(async () => {
      fireEvent.keyDown(window, { key: 'p' })
    })
    await waitFor(() => expect(document.querySelector('.app-shell-picture-mode')).toBeTruthy())
    expect(isGridView()).toBe(false)
  })

  it('Space in Grid View switches to Loupe and starts the slideshow', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: ' ' })
    await waitFor(() => expect(screen.getByText('Slideshow playing')).toBeTruthy())
    expect(isGridView()).toBe(false)
  })

  it('does not warm previews while in Grid View', async () => {
    const warmPreviews = vi.fn(async () => {})
    api = makeApi({
      warmPreviews,
      getInitialFilePath: vi.fn(async () => null),
    })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    // Let the metadata stream settle and the warmer's debounce elapse; the
    // contact sheet disables warming entirely, so nothing is requested.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    expect(warmPreviews).not.toHaveBeenCalled()
  })

  // --- Compare mode composition (doc section 7.3) ----------------------------

  it('C from Loupe opens Compare with the current and next image', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    const panes = getComparePanes()
    expect(panes.length).toBe(2)
    expect(paneBarText(0)).toContain('1.jpg')
    expect(paneBarText(1)).toContain('2.jpg')
  })

  it('C from Grid opens Compare with the current and next image', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    await enterCompare()
    expect(paneBarText(0)).toContain('1.jpg')
    expect(paneBarText(1)).toContain('2.jpg')
  })

  it('C toasts and stays put when the folder has fewer than 2 images', async () => {
    api = makeApi({
      loadDirectory: vi.fn(async () => ({ ok: true as const, images: [makeImage('/a/1.jpg')] })),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Need at least 2 images to compare'),
    )
    expect(isCompareView()).toBe(false)
  })

  it('C with a multi-selection opens Compare on the first two selected images', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await waitForThumbnails(3)
    fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)
    fireEvent.click(document.getElementById('thumbnail-option-2') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() => expect(isCompareView()).toBe(true))
    // selectedImages follows filtered order: 1.jpg then 3.jpg.
    expect(paneBarText(0)).toContain('1.jpg')
    expect(paneBarText(1)).toContain('3.jpg')
  })

  it('the Batch Bar Compare button opens Compare on the first two selected images', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await waitForThumbnails(3)
    fireEvent.click(document.getElementById('thumbnail-option-1') as HTMLElement)
    fireEvent.click(document.getElementById('thumbnail-option-2') as HTMLElement, { ctrlKey: true })
    const batchBar = await screen.findByRole('toolbar', { name: 'Batch actions' })
    fireEvent.click(within(batchBar).getByRole('button', { name: 'Compare' }))
    await waitFor(() => expect(isCompareView()).toBe(true))
    expect(paneBarText(0)).toContain('2.jpg')
    expect(paneBarText(1)).toContain('3.jpg')
  })

  it('Tab switches the active pane and flips the corner badge', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    // The right pane is the active target on entry (doc 2.2).
    expect(getActivePaneIndex()).toBe(1)
    expect(paneBadge(1)).toBe('B')
    fireEvent.keyDown(window, { key: 'Tab' })
    await waitFor(() => expect(getActivePaneIndex()).toBe(0))
    expect(paneBadge(0)).toBe('A')
  })

  it('ArrowRight steps only the active pane and skips the opposite pane', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    // Active is the right pane (2.jpg); stepping forward skips the left pane.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await waitFor(() => expect(paneBarText(1)).toContain('3.jpg'))
    expect(paneBarText(0)).toContain('1.jpg')
    expect(getActivePaneIndex()).toBe(1)
    // Stepping back from 3.jpg lands on 2.jpg, never collapsing onto 1.jpg.
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(paneBarText(1)).toContain('2.jpg'))
    expect(paneBarText(0)).toContain('1.jpg')
  })

  it('X swaps the left and right panes', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'x' })
    // The pane swap lands on a state cycle after the X keydown; a slow
    // coverage-instrumented runner needs more than the 1 s default.
    await waitFor(() => {
      expect(paneBarText(0)).toContain('2.jpg')
      expect(paneBarText(1)).toContain('1.jpg')
    }, { timeout: 3000 })
  })

  it('L toggles the Sync Lock and toasts the new state', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    const pill = () => screen.getByRole('button', { name: /synced|independent/i })
    expect(pill()).toHaveTextContent('Synced')
    expect(pill()).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(pill()).toHaveTextContent('Independent'))
    expect(pill()).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Zoom & pan independent'))
    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(pill()).toHaveTextContent('Synced'))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Zoom & pan synced'))
  })

  it('Enter exits Compare to Loupe on the active pane', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    // The active pane is the right one (2.jpg).
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(isCompareView()).toBe(false))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 3'))
  })

  it('Esc and C return to Loupe when Compare was entered from Loupe', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(isCompareView()).toBe(false))
    expect(screen.getByLabelText('Image position')).toBeTruthy()
    await enterCompare()
    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() => expect(isCompareView()).toBe(false))
    expect(screen.getByLabelText('Image position')).toBeTruthy()
  })

  it('Esc and C return to Grid when Compare was entered from Grid', async () => {
    api = makeApi({ getInitialFilePath: vi.fn(async () => null) })
    window.pictureBrowserAPI = api
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() => expect(isGridView()).toBe(true))
  })

  it('G goes to Grid on the active pane', async () => {
    api = makeThreeImageApi()
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'g' })
    // The compare-mode G branch flips the view on a state cycle; a slow
    // coverage-instrumented runner needs more than the 1 s default.
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 3000 })
    // The virtualizer only mounts visible tiles; two suffice to reach the
    // asserted selection without waiting on an off-screen third.
    await waitForGridTiles(2)
    // The active pane was the right one (2.jpg, filtered index 1).
    await waitFor(() => expect(document.querySelector('.grid-tile-selected')?.id).toBe('grid-tile-1'))
  })

  it('I tracks the active pane in the Photo Info drawer', async () => {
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
    await enterCompare()
    fireEvent.keyDown(window, { key: 'i' })
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Photo information' })).toBeTruthy())
    await waitFor(() => expect(readExif).toHaveBeenCalledWith('/a/2.jpg'))
    // Tab flips the active pane; the open drawer follows it.
    fireEvent.keyDown(window, { key: 'Tab' })
    await waitFor(() => expect(readExif).toHaveBeenCalledWith('/a/1.jpg'))
  })

  it('T tags the active pane', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '2.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    // The active pane is the right one (2.jpg).
    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(screen.getByText('Tag · 2.jpg')).toBeInTheDocument(), { timeout: 3000 })
    const editorInput = await waitForTagEditorInput()
    fireEvent.change(editorInput, { target: { value: 'portrait' } })
    fireEvent.keyDown(editorInput, { key: 'Enter' })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['2.jpg'], add: ['portrait'] }),
    )
  })

  it('F2 renames the active pane and keeps it in place', async () => {
    const loadDirectory = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')] })
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/renamed.jpg'), makeImage('/a/3.jpg')] })
    const renameFile = vi.fn(async () => ({ ok: true as const, newPath: '/a/renamed.jpg', newName: 'renamed.jpg' }))
    api = makeApi({ loadDirectory, renameFile })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'F2' })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy(), { timeout: 3000 })
    const input = screen.getByRole('textbox', { name: 'New file name' })
    fireEvent.change(input, { target: { value: 'renamed.jpg' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(renameFile).toHaveBeenCalledWith('/a/2.jpg', 'renamed.jpg'))
    // Still in Compare; the renamed photo holds the right pane.
    await waitFor(() => expect(isCompareView()).toBe(true))
    await waitFor(() => expect(paneBarText(0)).toContain('1.jpg'))
    await waitFor(() => expect(paneBarText(1)).toContain('renamed.jpg'))
  })

  it('Del trashes the active pane and advances it', async () => {
    const loadDirectory = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')] })
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/3.jpg')] })
    const trashFile = vi.fn(async () => ({ ok: true as const }))
    api = makeApi({ loadDirectory, trashFile })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    await enterCompare()
    // The active pane is the right one (2.jpg).
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(trashFile).toHaveBeenCalledWith('/a/2.jpg'))
    await waitFor(() => expect(isCompareView()).toBe(true))
    await waitFor(() => expect(paneBarText(0)).toContain('1.jpg'))
    await waitFor(() => expect(paneBarText(1)).toContain('3.jpg'))
  })

  it('Del exits Compare when fewer than 2 images remain', async () => {
    const loadDirectory = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')] })
      .mockResolvedValueOnce({ ok: true as const, images: [makeImage('/a/1.jpg')] })
    const trashFile = vi.fn(async () => ({ ok: true as const }))
    api = makeApi({ loadDirectory, trashFile })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => expect(trashFile).toHaveBeenCalledWith('/a/2.jpg'))
    await waitFor(() => expect(isCompareView()).toBe(false))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
  })

  it('Compare spans the full window width with the sidebar hidden', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    // The sidebar-collapse class lands on the state flip after enterCompare
    // resolves; a slow coverage runner needs the assertions waited, not
    // asserted synchronously.
    await waitFor(() => {
      const main = document.querySelector('.content-grid') as HTMLElement
      expect(main.classList.contains('content-grid-sidebar-collapsed')).toBe(true)
      expect(screen.queryByRole('complementary', { name: 'Image thumbnail list' })).toBeNull()
    }, { timeout: 3000 })
  })

  it('the Toolbar Compare button enters and exits Compare', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    const button = screen.getByRole('button', { name: 'Compare' })
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)
    await waitFor(() => expect(isCompareView()).toBe(true))
    expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await waitFor(() => expect(isCompareView()).toBe(false))
  })

  it('the Toolbar Compare button is disabled when the folder has fewer than 2 images', async () => {
    api = makeApi({
      loadDirectory: vi.fn(async () => ({ ok: true as const, images: [makeImage('/a/1.jpg')] })),
    })
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled()
  })
})

// --- Favorites composition (doc §7.3) ----------------------------------------

// The Toolbar's quiet Star filter button: visible only while favoriteCount > 0
// or favoritesOnly is active; its label carries the word "favorites" (the doc
// tooltip is `Filter favorites (N)` / `Showing favorites (N)`).
function favoritesFilterButton(): HTMLElement | null {
  return screen.queryByRole('button', { name: /filter favorites|showing favorites/i })
}

describe('Favorites composition', () => {
  let api: ApiType

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    api = makeApi()
    window.pictureBrowserAPI = api
    document.title = 'Darkframe'
  })

  afterEach(() => {
    delete window.pictureBrowserAPI
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  })

  it('Shift+F favorites the active image in Loupe via tags:update without a rescan', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2 } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    // The star filter button lives in the compact More menu unless the
    // desktop toolbar layout is pinned (same trick the sharpen tests use).
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length

    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg'], favorite: true }),
    )
    // The returned index lands straight in state: the Toolbar star filter
    // appears for the now-favorited photo, and the folder is never rescanned.
    await waitFor(() => expect(favoritesFilterButton()).toBeTruthy())
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('Shift+F favorites the active tile in Grid View', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({}),
      { getInitialFilePath: vi.fn(async () => null) },
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()

    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length

    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg'], favorite: true }),
    )
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('Shift+F favorites a Grid multi-selection', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(makeTagIndex({}))
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles()
    fireEvent.click(document.getElementById('grid-tile-0') as HTMLElement)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(document.querySelector('.batch-bar')).toBeTruthy())

    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg', '2.jpg'], favorite: true }),
    )
  })

  it('Shift+F favorites the active pane in Compare', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(makeTagIndex({}))
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    // The active pane on entry is the right one (2.jpg, doc §2.2).
    expect(getActivePaneIndex()).toBe(1)

    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length

    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['2.jpg'], favorite: true }),
    )
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('F without Shift still toggles fullscreen in Loupe, Grid, and Compare', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.keyDown(window, { key: 'f' })
    await waitFor(() => expect(api.toggleFullscreen).toHaveBeenCalledTimes(1))

    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 'f' })
    await waitFor(() => expect(api.toggleFullscreen).toHaveBeenCalledTimes(2))

    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await enterCompare()
    fireEvent.keyDown(window, { key: 'f' })
    await waitFor(() => expect(api.toggleFullscreen).toHaveBeenCalledTimes(3))
  })

  it('multi-select Shift+F favorites all when mixed and unfavorites all when all favorited', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await waitForThumbnails()
    fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)
    fireEvent.click(document.getElementById('thumbnail-option-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    const loadMock = api.loadDirectory as unknown as ReturnType<typeof vi.fn>
    const loadCallsBefore = loadMock.mock.calls.length

    // Mixed selection (1.jpg favorited, 2.jpg not): stars BOTH.
    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenNthCalledWith(1, '/a', { names: ['1.jpg', '2.jpg'], favorite: true }),
    )
    // Wait for the first write to land in state before toggling again: the
    // Batch Bar label flips to Unfavorite only once every target is
    // favorited, so the second press can't read a stale favoriteNames and
    // re-send favorite: true on a slow runner.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unfavorite' })).toBeTruthy(), { timeout: 3000 })
    // Now every target is favorited: the next toggle clears BOTH.
    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() =>
      expect(updateTags).toHaveBeenNthCalledWith(2, '/a', { names: ['1.jpg', '2.jpg'], favorite: false }),
    )
    expect(loadMock.mock.calls.length).toBe(loadCallsBefore)
  })

  it('the Batch Bar Favorite button favorites the selection and flips to Unfavorite', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await waitForThumbnails()
    fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)
    fireEvent.click(document.getElementById('thumbnail-option-1') as HTMLElement, { ctrlKey: true })
    const batchBar = await screen.findByRole('toolbar', { name: 'Batch actions' })

    // Mixed selection: the button reads 'Favorite'.
    expect(within(batchBar).getByRole('button', { name: 'Favorite' })).toBeInTheDocument()
    fireEvent.click(within(batchBar).getByRole('button', { name: 'Favorite' }))
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg', '2.jpg'], favorite: true }),
    )
    // All favorited now: the label flips and the next click clears the set.
    const refreshedBar = await screen.findByRole('toolbar', { name: 'Batch actions' })
    await waitFor(() =>
      expect(within(refreshedBar).getByRole('button', { name: 'Unfavorite' })).toBeInTheDocument(),
    )
    fireEvent.click(within(refreshedBar).getByRole('button', { name: 'Unfavorite' }))
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg', '2.jpg'], favorite: false }),
    )
  })

  it('the favorites filter narrows Loupe, Grid, and Compare, composes with Untagged and filename search, and resets on Clear filters', async () => {
    const { api: taggingApi } = makeTaggingApi(
      makeTagIndex({
        '2.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2, favorite: true },
        '3.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true },
      }),
      {
        loadDirectory: vi.fn(async () => ({
          ok: true as const,
          images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')],
        })),
      },
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))

    // Loupe: the favorites filter narrows to the two starred photos; the
    // selection falls back to the first favorite (2.jpg).
    fireEvent.click(favoritesFilterButton() as HTMLElement)
    await waitFor(() => expect(document.title).toBe('2.jpg — Darkframe'))

    // Composes with filename search: '3' keeps only the starred untagged photo.
    const input = screen.getByRole('textbox', { name: 'Filter by filename' })
    fireEvent.change(input, { target: { value: '3' } })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filename filter' }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))

    // Composes with Untagged: only the starred-but-untagged 3.jpg survives.
    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('radio', { name: 'Untagged' }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Clearing the tag filter keeps favoritesOnly: back to the two favorites.
    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Grid: the same filter narrows the contact sheet to the two favorites.
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles(2)
    expect(document.getElementById('grid-tile-2')).toBeNull()

    // Compare: entering Compare opens the two favorites side by side. The
    // active tile was 3.jpg (the LAST favorite), so it lands in the LEFT
    // pane and its neighbour 2.jpg in the right one.
    await enterCompare()
    expect(paneBarText(0)).toContain('3.jpg')
    expect(paneBarText(1)).toContain('2.jpg')

    // Back to Loupe (G leaves Compare for Grid, G again for Loupe). The
    // active pane was the right one (2.jpg), so the selection follows it.
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Reset: a filename query that matches nothing empties the list, and the
    // recovery card's Clear filters drops favoritesOnly along with the rest.
    const search = screen.getByRole('textbox', { name: 'Filter by filename' })
    fireEvent.change(search, { target: { value: 'zzz' } })
    await waitFor(() => expect(screen.getByRole('button', { name: /clear (tag )?filters/i })).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: /clear (tag )?filters/i }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))
    // favoritesOnly is off: the star filter button reads its idle label again
    // (both favorites still exist, so it stays mounted).
    await waitFor(() => expect(screen.queryByRole('button', { name: /filter favorites/i })).toBeTruthy())
  })

  it('unstarring the last favorite while favoritesOnly is active shows the filtered-empty card with Clear filters', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    fireEvent.click(favoritesFilterButton() as HTMLElement)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // Unstar it: the list empties and the recovery card takes over.
    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() => expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg'], favorite: false }))
    await waitFor(() => expect(screen.getByRole('button', { name: /clear (tag )?filters/i })).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: /clear (tag )?filters/i }))
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    // favoritesOnly is off and the folder has no favorites left: the star
    // filter button is gone entirely.
    expect(screen.queryByRole('button', { name: /filter favorites/i })).toBeNull()
  })

  it('a favorites-only folder toasts the no-tags message on Shift+T and hides the Tag Filter button', async () => {
    const { api: taggingApi } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // _tags.json exists but carries zero tags: the Toolbar must not offer an
    // empty Tag Filter (hasTagIndex={hasAnyTags}), while the star filter button
    // IS there — the folder has a favorite.
    expect(screen.queryByRole('button', { name: /filter by tags/i })).toBeNull()
    expect(favoritesFilterButton()).toBeTruthy()

    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('No tags in this folder yet — press T to add tags'),
    )
    // The empty modal must NOT open: its focused search box would swallow the
    // very T the toast tells the user to press next.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('favoritesOnly resets on a different folder and survives a same-folder reload', async () => {
    let dirChanged: (() => void) | null = null
    let openRecent: ((folderPath: string) => void) | null = null
    // makeTaggingApi keeps readTagIndex serving the live index, so the
    // watcher reload preserves the favorite the same-folder reload must not
    // lose (the default mock serves null and would wipe the index).
    const { api: taggingApi } = makeTaggingApi(makeTagIndex({}), {
      onDirectoryChanged: vi.fn((cb: () => void) => {
        dirChanged = cb
        return () => {}
      }),
      onOpenRecentFolder: vi.fn((cb: (folderPath: string) => void) => {
        openRecent = cb
        return () => {}
      }),
    })
    api = taggingApi
    window.pictureBrowserAPI = api
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // Star 1.jpg and switch the favorites filter on.
    fireEvent.keyDown(window, { key: 'F', shiftKey: true })
    await waitFor(() => expect(favoritesFilterButton()).toBeTruthy())
    fireEvent.click(favoritesFilterButton() as HTMLElement)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // Same-folder reload (watcher): the filter survives.
    await act(async () => {
      dirChanged?.()
    })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))

    // A different folder: the filter resets, the full list returns, and the
    // smart-navigation rule lands the session in Grid View (no Loupe label).
    expect(openRecent).not.toBeNull()
    act(() => {
      openRecent!('/b')
    })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitForGridTiles(2)
    await waitFor(() => expect(screen.queryByRole('button', { name: /showing favorites/i })).toBeNull())
  })

  it('relaxing one filter restores the first displayed image, not the raw first image', async () => {
    const { api: taggingApi } = makeTaggingApi(
      makeTagIndex({
        '1.jpg': { tags: ['alpha'], ext: '.jpg', sizeKb: 2, favorite: true },
        '2.jpg': { tags: ['beta'], ext: '.jpg', sizeKb: 2 },
      }),
      {
        loadDirectory: vi.fn(async () => ({
          ok: true as const,
          images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg'), makeImage('/a/3.jpg')],
        })),
      },
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    pinDesktopToolbar()
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 3'))

    // favoritesOnly narrows to the single starred photo (1.jpg).
    fireEvent.click(favoritesFilterButton() as HTMLElement)
    await waitFor(() => expect(document.title).toBe('1.jpg — Darkframe'))

    // Adding the 'beta' tag filter leaves nothing: the selection strands and
    // the recovery card owns the screen.
    fireEvent.keyDown(window, { key: 'T', shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('checkbox', { name: /beta/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /clear filters/i })).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Turning favoritesOnly back off while 'beta' is still active must restore
    // the first image under the REMAINING filter (2.jpg), not raw images[0]
    // (1.jpg) — the old recovery effect only fired when every filter was off.
    fireEvent.click(favoritesFilterButton() as HTMLElement)
    await waitFor(() => expect(document.title).toBe('2.jpg — Darkframe'), { timeout: 3000 })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
  })

  it('the context menu favorite label describes the multi-selection target set', async () => {
    const { api: taggingApi, updateTags } = makeTaggingApi(
      makeTagIndex({ '1.jpg': { tags: [], ext: '.jpg', sizeKb: 2, favorite: true } }),
    )
    api = taggingApi
    window.pictureBrowserAPI = api
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))

    // 1.jpg (favorited) + 2.jpg (not): a mixed multi-selection. The
    // virtualized filmstrip mounts its tiles a beat after first paint on a
    // slow runner, so wait for them before clicking.
    await waitFor(() => expect(document.getElementById('thumbnail-option-0')).toBeTruthy(), { timeout: 3000 })
    await waitFor(() => expect(document.getElementById('thumbnail-option-1')).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)
    fireEvent.click(document.getElementById('thumbnail-option-1') as HTMLElement, { ctrlKey: true })
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())

    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    // The label must match what onSelect does to the whole selection: mixed
    // -> 'Favorite', never 'Remove Favorite' (which would only describe the
    // single clicked photo and contradict the action).
    // The accessible name carries the shortcut suffix, so anchor on the label.
    expect(screen.getByRole('menuitem', { name: /^Favorite/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /^Remove Favorite/ })).toBeNull()

    fireEvent.click(screen.getByRole('menuitem', { name: /^Favorite/ }))
    await waitFor(() =>
      expect(updateTags).toHaveBeenCalledWith('/a', { names: ['1.jpg', '2.jpg'], favorite: true }),
    )
  })
})

// --- Update pill, manual-check toasts, and session rotation ------------------

// An api whose onUpdateStatus captures the renderer callback so tests can
// push main-process update statuses in; the update-bridge methods are mocked
// so pill actions are observable.
function makeUpdateApi(overrides: Partial<ApiType> = {}) {
  let listener: ((status: UpdateStatus) => void) | null = null
  let autoCheckListener: ((enabled: boolean) => void) | null = null
  const api = makeApi({
    checkForUpdates: vi.fn(async () => {}),
    installUpdateNow: vi.fn(async () => {}),
    openExternalUrl: vi.fn(async () => true),
    setAutoCheckUpdates: vi.fn(async () => {}),
    onUpdateStatus: vi.fn((callback: (status: UpdateStatus) => void) => {
      listener = callback
      return () => {
        listener = null
      }
    }),
    onAutoCheckChanged: vi.fn((callback: (enabled: boolean) => void) => {
      autoCheckListener = callback
      return () => {
        autoCheckListener = null
      }
    }),
    ...overrides,
  })
  return {
    api,
    emitStatus: (status: UpdateStatus) => {
      act(() => {
        listener?.(status)
      })
    },
    emitAutoCheckChanged: (enabled: boolean) => {
      act(() => {
        autoCheckListener?.(enabled)
      })
    },
  }
}

function updatePill(): HTMLElement | null {
  return document.querySelector('.update-pill')
}

// The info-bar rotate button (Viewer renders it when onRotate is passed);
// its aria-label changes with the rotation, so match on the word "rotate".
function rotateInfoButton(): HTMLButtonElement | null {
  const bar = document.querySelector('.viewer-info-bar')
  if (!bar) {
    return null
  }
  const buttons = Array.from(bar.querySelectorAll('button')) as HTMLButtonElement[]
  return buttons.find((button) => (button.getAttribute('aria-label') ?? '').toLowerCase().includes('rotate')) ?? null
}

describe('App update pill, manual-check toasts, and rotation', () => {
  let api: ApiType
  let emitStatus: (status: UpdateStatus) => void
  let emitAutoCheckChanged: (enabled: boolean) => void

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    const made = makeUpdateApi()
    api = made.api
    emitStatus = made.emitStatus
    emitAutoCheckChanged = made.emitAutoCheckChanged
    window.pictureBrowserAPI = api
    document.title = 'Darkframe'
  })

  afterEach(() => {
    delete window.pictureBrowserAPI
  })

  async function renderLoupe(): Promise<void> {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
  }

  it('syncs the persisted auto-check preference to the main process on mount', async () => {
    await renderLoupe()
    expect(api.setAutoCheckUpdates).toHaveBeenCalledWith(true)
  })

  it('persists the auto-check preference when the Help menu toggles it', async () => {
    await renderLoupe()
    emitAutoCheckChanged(false)
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.autoCheckUpdates')).toBe('false'))
    emitAutoCheckChanged(true)
    await waitFor(() => expect(localStorage.getItem('pictureBrowser.autoCheckUpdates')).toBe('true'))
  })

  it('renders the update pill for a staged download; Restart calls installUpdateNow', async () => {
    await renderLoupe()
    emitStatus({ state: 'downloaded', version: '2.2.0' })
    const pill = updatePill()
    expect(pill).toBeTruthy()
    expect(pill?.textContent).toContain('Darkframe v2.2.0 ready')
    fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: 'Restart' }))
    expect(api.installUpdateNow).toHaveBeenCalledTimes(1)
  })

  it('renders the notify-only pill; Download opens the release URL', async () => {
    await renderLoupe()
    emitStatus({
      state: 'available',
      version: '2.2.0',
      releaseUrl: 'https://github.com/emiltsoi/Darkframe/releases/tag/v2.2.0',
      mode: 'notify-only',
    })
    const pill = updatePill()
    expect(pill).toBeTruthy()
    expect(pill?.textContent).toContain('Darkframe v2.2.0 available')
    fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: 'Download' }))
    expect(api.openExternalUrl).toHaveBeenCalledWith('https://github.com/emiltsoi/Darkframe/releases/tag/v2.2.0')
  })

  it('dismisses the pill per version and re-shows it for a newer release', async () => {
    await renderLoupe()
    emitStatus({ state: 'downloaded', version: '2.2.0' })
    expect(updatePill()).toBeTruthy()
    fireEvent.click(within(updatePill() as HTMLElement).getByRole('button', { name: 'Dismiss update notification' }))
    expect(updatePill()).toBeNull()
    // The same version stays dismissed; a newer one gets its own pill.
    emitStatus({ state: 'downloaded', version: '2.2.0' })
    expect(updatePill()).toBeNull()
    emitStatus({ state: 'downloaded', version: '2.3.0' })
    expect(updatePill()?.textContent).toContain('Darkframe v2.3.0 ready')
  })

  it('never shows the pill for auto-mode available or background errors', async () => {
    await renderLoupe()
    emitStatus({ state: 'available', version: '2.2.0', mode: 'auto' })
    expect(updatePill()).toBeNull()
    emitStatus({ state: 'error', message: 'offline', manual: false })
    expect(updatePill()).toBeNull()
    expect(screen.queryByText('Update check failed: offline')).toBeNull()
  })

  it('toasts every manual check state and stays silent for background ones', async () => {
    await renderLoupe()
    emitStatus({ state: 'checking', manual: true })
    expect(screen.getByText('Checking for updates…')).toBeTruthy()
    emitStatus({ state: 'up-to-date', manual: true })
    expect(screen.getByText('Darkframe is up to date')).toBeTruthy()
    emitStatus({ state: 'error', message: 'boom', manual: true })
    expect(screen.getByText('Update check failed: boom')).toBeTruthy()
    // The dev/unpackaged report is shown verbatim, not wrapped.
    emitStatus({ state: 'error', message: UNSUPPORTED_UPDATE_MESSAGE, manual: true })
    expect(screen.getByText(UNSUPPORTED_UPDATE_MESSAGE)).toBeTruthy()
    // Background checks never toast.
    emitStatus({ state: 'checking', manual: false })
    emitStatus({ state: 'error', message: 'silent', manual: false })
    expect(screen.queryByText('Checking for updates…')).toBeNull()
    expect(screen.queryByText('Update check failed: silent')).toBeNull()
  })

  it('shows the downloading toast once per download, not per percent tick', async () => {
    await renderLoupe()
    emitStatus({ state: 'checking', manual: true })
    emitStatus({ state: 'available', version: '2.2.0', mode: 'auto' })
    emitStatus({ state: 'downloading', version: '2.2.0', percent: 10 })
    expect(screen.getByText('Downloading Darkframe v2.2.0…')).toBeTruthy()
    emitStatus({ state: 'downloading', version: '2.2.0', percent: 55 })
    expect(screen.getAllByText('Downloading Darkframe v2.2.0…')).toHaveLength(1)
  })

  it('R and Shift+R rotate in Loupe View and the info-bar button reflects the state', async () => {
    await renderLoupe()
    expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(window, { key: 'r' })
    await waitFor(() => expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('true'))
    expect(rotateInfoButton()?.classList.contains('viewer-info-btn-active')).toBe(true)
    // Shift+R rotates counter-clockwise back to 0.
    fireEvent.keyDown(window, { key: 'R', shiftKey: true })
    await waitFor(() => expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('false'))
    // Loupe rotation is silent — no toast.
    expect(screen.queryByText('Rotated 90°')).toBeNull()
  })

  it('remembers per-path rotation across navigation within the session', async () => {
    await renderLoupe()
    fireEvent.keyDown(window, { key: 'r' })
    await waitFor(() => expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('true'))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('2 / 2'))
    expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
    await waitFor(() => expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('true'))
  })

  it('offers Rotate CW/CCW items in the Loupe context menu', async () => {
    await renderLoupe()
    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 100, clientY: 100 })
    await waitFor(() => expect(screen.getByText('Rotate 90° CW')).toBeTruthy())
    expect(screen.getByText('Rotate 90° CCW')).toBeTruthy()
    fireEvent.click(screen.getByText('Rotate 90° CW'))
    await waitFor(() => expect(rotateInfoButton()?.getAttribute('aria-pressed')).toBe('true'))
  })

  it('preserves rotation during Picture Mode drag and wheel-pan', async () => {
    await renderLoupe()
    fireEvent.keyDown(window, { key: 'p' })
    await waitFor(() => expect(document.querySelector('.app-shell-picture-mode')).toBeTruthy())
    fireEvent.keyDown(window, { key: 'r' })
    await waitFor(() => {
      const img = document.querySelector('.viewer-image') as HTMLElement
      expect(img.style.transform).toContain('rotate(90deg)')
    })
    // Immersive modes confirm the rotation with a toast.
    expect(screen.getByText('Rotated 90°')).toBeTruthy()

    const stage = document.querySelector('.viewer-stage') as HTMLElement
    // Drag: the rAF transform write must keep the rotate suffix.
    fireEvent.pointerDown(stage, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 200 })
    fireEvent.pointerMove(stage, { pointerId: 1, pointerType: 'mouse', clientX: 340, clientY: 230 })
    fireEvent.pointerUp(stage, { pointerId: 1, pointerType: 'mouse' })
    await waitFor(() => {
      const img = document.querySelector('.viewer-image') as HTMLElement
      expect(img.style.transform).toContain('rotate(90deg)')
    })

    // Wheel-pan: happy-dom never decodes the image, so naturalImageSize stays
    // 0×0 and the wheel would fall through to page navigation. Give the img
    // real natural dimensions via a load event, switch to actual size, and
    // shrink the stage so the image overflows — then the wheel pans through
    // the same rAF write instead of navigating.
    const imgEl = document.querySelector('.viewer-image') as HTMLImageElement
    Object.defineProperty(imgEl, 'naturalWidth', { value: 4000, configurable: true })
    Object.defineProperty(imgEl, 'naturalHeight', { value: 3000, configurable: true })
    fireEvent.load(imgEl)
    await waitFor(() => {
      const img = document.querySelector('.viewer-image') as HTMLElement
      expect(img.style.width).not.toBe('')
    })
    fireEvent.keyDown(window, { key: '1' })
    Object.defineProperty(stage, 'clientWidth', { value: 100, configurable: true })
    Object.defineProperty(stage, 'clientHeight', { value: 100, configurable: true })
    fireEvent.wheel(stage, { deltaY: 100 })
    await waitFor(() => {
      const img = document.querySelector('.viewer-image') as HTMLElement
      expect(img.style.transform).toContain('rotate(90deg)')
      expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
    })
  })
})

// --- Web mode composition (design doc §4.3/§4.4) ----------------------------

// A minimal Response stand-in for the bridge's fetch calls under happy-dom.
function mockResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    statusText: ok ? 'OK' : 'Error',
    json: async () => body,
  } as unknown as Response
}

type WebApi = Omit<NonNullable<typeof window.pictureBrowserAPI>, 'pickImageFile'> & {
  pickImageFile?: (defaultPath?: string) => Promise<string | null>
  listSubdirectories?: (path: string) => Promise<{ path: string; parent: string | null; dirs: Array<{ name: string; path: string }> }>
  getServerConfig?: () => Promise<{ version: string; rootLabel: string; readOnly: boolean; capabilities: Record<string, boolean> }>
}

// The web bridge shape: no desktop-only file management (pickImageFile,
// trashFile, renameFile, revealInExplorer, copyFilePath, copyImageToClipboard),
// plus the two web-only methods. initialFilePath seeds getInitialFilePath so a
// test can boot into Loupe (a folder launch with no file lands in Grid);
// getServerConfig and the rest are overridable per test.
function makeWebApi(initialFilePath: string | null = '/a/1.jpg', overrides: Partial<WebApi> = {}): WebApi {
  const base: WebApi = {
    pickDirectory: vi.fn(async () => null),
    loadDirectory: vi.fn(async () => ({ ok: true as const, images: [makeImage('/a/1.jpg'), makeImage('/a/2.jpg')] })),
    loadMetadata: vi.fn(async (paths: string[]) =>
      paths.map((path) => ({ path, size: 2048, modifiedTime: 1000, width: 4000, height: 3000, mimeType: 'image/jpeg', isAnimated: false })),
    ),
    loadDimensions: vi.fn(async (paths: string[]) => paths.map((path) => ({ path, width: 4000, height: 3000 }))),
    warmPreviews: vi.fn(async () => {}),
    toggleFullscreen: vi.fn(async () => false),
    isFullscreen: vi.fn(async () => false),
    getInitialFilePath: vi.fn(async () => initialFilePath),
    getVersion: vi.fn(async () => '2.4.0-web'),
    getPathForFile: vi.fn(() => ''),
    readTagIndex: vi.fn(async () => null),
    updateTags: vi.fn(async () => ({ ok: true as const, index: makeTagIndex({}) })),
    readExif: vi.fn(async () => null),
    onFileOpenedFromAssociation: vi.fn(() => () => {}),
    onDirectoryChanged: vi.fn(() => () => {}),
    onMenuAction: vi.fn(() => () => {}),
    listSubdirectories: vi.fn(async (path: string) => ({ path, parent: null, dirs: [] })),
    getServerConfig: vi.fn(async () => ({
      version: '2.4.0-web',
      rootLabel: 'Photos',
      readOnly: false,
      capabilities: { browseSubdirs: true, tags: true, rename: false, trash: false, reveal: false, dragOut: false, autoUpdate: false, download: true },
    })),
  }
  return { ...base, ...overrides }
}

// Puts the app into web mode: stamps data-runtime, installs the web api, and
// mocks fetch for the auth-status probe. authStatus is overridable per test.
function enterWebMode(api: WebApi, authStatus = { authRequired: false, authenticated: true }): void {
  document.documentElement.dataset.runtime = 'web'
  window.pictureBrowserAPI = api as NonNullable<typeof window.pictureBrowserAPI>
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/status')) return mockResponse(authStatus)
    if (url.includes('/api/auth/login')) return mockResponse({ ok: true })
    return mockResponse({})
  })
}

function exitWebMode(): void {
  delete window.pictureBrowserAPI
  delete document.documentElement.dataset.runtime
  delete (globalThis as { fetch?: unknown }).fetch
  delete (window as unknown as { matchMedia?: unknown }).matchMedia
}

describe('App web mode', () => {
  let api: WebApi

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    api = makeWebApi()
    enterWebMode(api)
    document.title = 'Darkframe'
  })

  afterEach(() => {
    exitWebMode()
  })

  // Boots into Loupe (the default api seeds an initial file) and waits for the
  // viewer's position label.
  async function renderWebLoupe(): Promise<void> {
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
  }

  it('hides the TitleBar and desktop-only context-menu items, and shows Download original + Browse', async () => {
    await renderWebLoupe()
    // No native chrome in web mode.
    expect(document.querySelector('.titlebar')).toBeNull()
    // The Toolbar Browse button is present (it opens the Folder Browser).
    expect(screen.getByRole('button', { name: 'Browse folder' })).toBeInTheDocument()
    // The viewer info-bar carries the quiet Download button.
    expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument()

    // Right-click the stage: the curate-only menu.
    const stage = document.querySelector('.viewer-stage') as HTMLElement
    fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.getByRole('menuitem', { name: 'Download original' })).toBeInTheDocument()
    // Desktop-only items are absent (bridge methods omitted).
    expect(screen.queryByRole('menuitem', { name: 'Rename…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Move to Trash' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Explorer' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Copy File Path' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Copy Image' })).toBeNull()
  })

  it('shows the rootLabel breadcrumb at the virtual root and never blanks it', async () => {
    // No initial file → the folder launch lands in Grid, where the toolbar
    // breadcrumb still renders. Drive the root through ?dir= so the assertion
    // is deterministic regardless of what prior tests wrote to localStorage.
    api = makeWebApi(null)
    enterWebMode(api)
    window.history.replaceState(null, '', '?dir=/')
    render(<App />)
    // Generous timeout: under full-suite parallel load the auth probe →
    // startup-load chain can land well past the 5 s default.
    await waitFor(() => expect(api.loadDirectory).toHaveBeenCalledWith('/'), { timeout: 15000 })
    // The '/' chip is labelled with rootLabel, not blank.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Photos' })).toBeInTheDocument(), { timeout: 15000 })
    // Up is disabled at the root.
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeDisabled()
    window.history.replaceState(null, '', '/')
  })

  it('opens the Folder Browser modal from the Toolbar Browse button', async () => {
    await renderWebLoupe()
    fireEvent.click(screen.getByRole('button', { name: 'Browse folder' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Open folder' })).toBeInTheDocument())
    expect(api.listSubdirectories).toHaveBeenCalled()
  })

  it('fetches the loaded folder subfolders and navigates into one from Grid View', async () => {
    // No initial file → the folder launch lands in Grid View, where the
    // subfolder strip renders for the loaded folder.
    api = makeWebApi(null, {
      listSubdirectories: vi.fn(async (path: string) =>
        path === '/a'
          ? { path: '/a', parent: null, dirs: [{ name: '2026', path: '/a/2026' }] }
          : { path, parent: '/a', dirs: [] },
      ),
    })
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 15000 })
    // The subfolder fetch ran for the loaded folder and the strip appeared.
    await waitFor(() => expect(api.listSubdirectories).toHaveBeenCalledWith('/a'))
    await waitFor(() => expect(document.querySelector('.grid-subfolder-strip')).not.toBeNull())
    // Tapping the pill navigates into the subfolder through loadDirectory.
    fireEvent.click(screen.getByRole('button', { name: '2026' }))
    await waitFor(() => expect(api.loadDirectory).toHaveBeenCalledWith('/a/2026'))
    // The new folder's children replace the old strip (stale children never
    // flash inside the new folder).
    await waitFor(() => expect(api.listSubdirectories).toHaveBeenCalledWith('/a/2026'))
    await waitFor(() => expect(document.querySelector('.grid-subfolder-strip')).toBeNull())
  })

  it('omits Open Picture and the update pill in web mode', async () => {
    await renderWebLoupe()
    // No native file picker → no Open Picture button.
    expect(screen.queryByRole('button', { name: 'Open picture' })).toBeNull()
    // No updater bridge → no update pill even if a status were emitted.
    expect(document.querySelector('.update-pill')).toBeNull()
  })

  it('F2 and Delete are silent no-ops without the rename/trash bridge methods', async () => {
    await renderWebLoupe()
    fireEvent.keyDown(window, { key: 'F2' })
    fireEvent.keyDown(window, { key: 'Delete' })
    // No dialog opened, nothing thrown.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2')
  })

  describe('readOnly', () => {
    beforeEach(() => {
      api = makeWebApi('/a/1.jpg', {
        readTagIndex: vi.fn(async () =>
          makeTagIndex({
            '1.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 2, favorite: true },
            '2.jpg': { tags: [], ext: '.jpg', sizeKb: 2 },
          }),
        ),
        getServerConfig: vi.fn(async () => ({
          version: '2.4.0-web',
          rootLabel: 'Photos',
          readOnly: true,
          capabilities: { browseSubdirs: true, tags: false, rename: false, trash: false, reveal: false, dragOut: false, autoUpdate: false, download: true },
        })),
      })
      enterWebMode(api)
    })

    it('hides Edit tags… and Favorite from the context menu', async () => {
      await renderWebLoupe()
      const stage = document.querySelector('.viewer-stage') as HTMLElement
      fireEvent.contextMenu(stage, { clientX: 120, clientY: 160 })
      await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
      expect(screen.queryByRole('menuitem', { name: /Edit tags/ })).toBeNull()
      expect(screen.queryByRole('menuitem', { name: /Favorite/ })).toBeNull()
      // Read-only still offers Download original.
      expect(screen.getByRole('menuitem', { name: 'Download original' })).toBeInTheDocument()
    })

    it('hides Favorite and Add tags… from the Batch Bar', async () => {
      await renderWebLoupe()
      await waitForThumbnails()
      fireEvent.click(document.getElementById('thumbnail-option-0') as HTMLElement)
      fireEvent.click(document.getElementById('thumbnail-option-1') as HTMLElement, { ctrlKey: true })
      await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
      const bar = screen.getByRole('toolbar', { name: 'Batch actions' })
      expect(within(bar).queryByRole('button', { name: 'Favorite' })).toBeNull()
      expect(within(bar).queryByRole('button', { name: 'Add tags…' })).toBeNull()
      // Copy is also absent (no clipboard bridge in web mode).
      expect(within(bar).queryByRole('button', { name: 'Copy' })).toBeNull()
    })

    it('T toasts read-only mode while Shift+T still opens the tag filter', async () => {
      await renderWebLoupe()
      fireEvent.keyDown(window, { key: 't' })
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Server is in read-only mode'))
      // Shift+T (tag filter) keeps working for reading the existing index.
      fireEvent.keyDown(window, { key: 'T', shiftKey: true })
      await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    })

    it('the favorites filter still works under readOnly', async () => {
      // The star filter lives in the compact More menu unless the desktop
      // toolbar layout is pinned (same trick the other favorites tests use).
      pinDesktopToolbar()
      await renderWebLoupe()
      // 1.jpg is favorited → the star filter button is present.
      const star = await screen.findByRole('button', { name: /filter favorites/i })
      fireEvent.click(star)
      // Only the favorited photo remains.
      await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 1'))
    })
  })

  describe('auth gate', () => {
    it('blocks the folder load until login succeeds — no 401 banner flash', async () => {
      api = makeWebApi()
      enterWebMode(api, { authRequired: true, authenticated: false })
      render(<App />)

      // The unlock card is the whole surface; no app chrome, no error banner.
      await waitFor(() => expect(screen.getByLabelText('Passphrase')).toBeInTheDocument())
      expect(document.querySelector('.toolbar')).toBeNull()
      expect(document.querySelector('.error-banner')).toBeNull()
      // The initial folder load has NOT fired while locked.
      expect(api.loadDirectory).not.toHaveBeenCalled()

      // Answer the passphrase: the gate clears and the folder loads cleanly.
      fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'secret' } })
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
      await waitFor(() => expect(api.loadDirectory).toHaveBeenCalledWith('/a'))
      await waitFor(() => expect(screen.queryByLabelText('Passphrase')).toBeNull())
      await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
      expect(document.querySelector('.error-banner')).toBeNull()
    })

    it('renders the app directly when no token is required', async () => {
      api = makeWebApi()
      enterWebMode(api, { authRequired: false, authenticated: false })
      render(<App />)
      await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'))
      expect(screen.queryByLabelText('Passphrase')).toBeNull()
    })
  })
})

// --- Mobile chrome & posture (docs/MOBILE-SAFARI-DESIGN.md §3.2 / §5) --------

// A live matchMedia stub: every posture read goes through this object, and
// `set` flips it and fires the subscribed change listeners, which is exactly
// how an iPhone Duo fold/unfold reaches the app mid-session.
function makeViewportController(initial: { isMobile?: boolean; isTouch?: boolean; isPortrait?: boolean } = {}) {
  const state = { isMobile: false, isTouch: false, isPortrait: false, ...initial }
  const listeners: Array<() => void> = []
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      get matches() {
        if (query === '(max-width: 768px)') return state.isMobile
        if (query === '(pointer: coarse)') return state.isTouch
        if (query === '(orientation: portrait)') return state.isPortrait
        // The Toolbar's compact threshold: a phone is compact, a desktop is not.
        if (query === '(max-width: 1100px)') return state.isMobile
        return false
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.push(listener)
      },
      removeEventListener: (_type: string, listener: () => void) => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      },
    }),
    configurable: true,
    writable: true,
  })
  return {
    state,
    set(next: Partial<typeof state>) {
      Object.assign(state, next)
      for (const listener of [...listeners]) listener()
    },
  }
}

// A clean touch tap on the Loupe stage: pointerdown + pointerup inside the
// 350 ms window at the same point, which the transform hook resolves into a
// single tap and arms its 260 ms onStageTap debounce.
function tapStage(): void {
  const stage = document.querySelector('.viewer-stage') as HTMLElement | null
  if (!stage) {
    throw new Error('No viewer stage on screen')
  }
  fireEvent.pointerDown(stage, { pointerType: 'touch', pointerId: 1, clientX: 120, clientY: 140, bubbles: true })
  fireEvent.pointerUp(stage, { pointerType: 'touch', pointerId: 1, clientX: 120, clientY: 140, bubbles: true })
}

function paneNames(): string[] {
  return getComparePanes().map((pane) => pane.querySelector('.compare-pane-name')?.textContent ?? '')
}

// The active pane's position pill — the Compare-stage stand-in for the Loupe's
// "Image position" label, which unmounts with the Viewer.
function panePosition(index: number): string {
  return getComparePanes()[index]?.querySelector('.compare-pane-pos')?.textContent ?? ''
}

describe('App mobile chrome & posture', () => {
  let api: WebApi

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('pictureBrowser.lastFolder', '/a')
    api = makeWebApi()
    document.title = 'Darkframe'
  })

  afterEach(() => {
    exitWebMode()
  })

  // Boots a mobile web Loupe and waits for the action bar — the strongest
  // signal that web + touch + Loupe + a selection all lined up.
  async function renderMobileLoupe(): Promise<void> {
    makeViewportController({ isMobile: true, isTouch: true, isPortrait: true })
    api = makeWebApi('/a/1.jpg')
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(document.querySelector('.mobile-action-bar')).not.toBeNull(), { timeout: 15000 })
  }

  it('lands mobile web startup in Grid View with the sidebar collapsed', async () => {
    makeViewportController({ isMobile: true, isTouch: true })
    // No initial file → a folder launch, the only load that picks a default view.
    api = makeWebApi(null)
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 15000 })
    // The sidebar toggle reports !isSidebarCollapsed, so "false" means collapsed.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute('aria-pressed', 'false'),
    )
  })

  it('leaves desktop web startup on its existing landing with the sidebar open', async () => {
    // No matchMedia at all → the hook's safe false/false/false desktop posture.
    api = makeWebApi(null)
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 15000 })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute('aria-pressed', 'true'),
    )
  })

  it('toggles the immersive chrome on a single stage tap and back again', async () => {
    await renderMobileLoupe()
    expect(document.querySelector('.app-shell-mobile-chrome-hidden')).toBeNull()
    expect(document.querySelector('.toolbar')).not.toBeNull()

    tapStage()
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).not.toBeNull())
    // The chrome stays mounted and fades; the action bar unmounts by contract.
    expect(document.querySelector('.toolbar')).not.toBeNull()
    expect(document.querySelector('.mobile-action-bar')).toBeNull()

    tapStage()
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).toBeNull())
    await waitFor(() => expect(document.querySelector('.mobile-action-bar')).not.toBeNull())
  })

  it('restores the chrome when a modal opens over the Loupe', async () => {
    await renderMobileLoupe()
    tapStage()
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'F1' })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).toBeNull())
  })

  it('restores the chrome when switching back to Grid View', async () => {
    await renderMobileLoupe()
    tapStage()
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'g' })
    await waitFor(() => expect(isGridView()).toBe(true))
    await waitFor(() => expect(document.querySelector('.app-shell-mobile-chrome-hidden')).toBeNull())
  })

  it('preserves the view, the selection, and the Compare pair across a fold', async () => {
    const vp = makeViewportController({ isMobile: true, isTouch: true, isPortrait: true })
    api = makeWebApi('/a/1.jpg')
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'), { timeout: 15000 })

    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() => expect(isCompareView()).toBe(true))
    const pairBefore = paneNames()
    const positionBefore = panePosition(1)
    expect(pairBefore).toHaveLength(2)

    // Unfold mid-Compare: the posture flips, nothing else may move.
    vp.set({ isMobile: false, isTouch: false, isPortrait: false })
    await waitFor(() => expect(isCompareView()).toBe(true))
    expect(paneNames()).toEqual(pairBefore)
    expect(panePosition(1)).toBe(positionBefore)
  })

  it('syncs the theme-color meta to the active theme title bar color', async () => {
    // Desktop posture: the standalone theme button lives in the bar (the slim
    // mobile tier moves it into the More popover instead).
    api = makeWebApi('/a/1.jpg')
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText('Image position')).toHaveTextContent('1 / 2'), { timeout: 15000 })
    const metaContent = () =>
      document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null
    await waitFor(() => expect(metaContent()).toBe('#111317'))

    fireEvent.click(screen.getByRole('button', { name: 'Switch theme' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Darkroom/ }))
    await waitFor(() => expect(metaContent()).toBe('#141416'))

    fireEvent.click(screen.getByRole('button', { name: 'Switch theme' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Mid-Gray/ }))
    await waitFor(() => expect(metaContent()).toBe('#222428'))
  })

  it('hides the Fullscreen button in web mode when requestFullscreen is unsupported', async () => {
    await renderMobileLoupe()
    // happy-dom (like iPhone Safari) exposes no requestFullscreen on <html>.
    expect(typeof document.documentElement.requestFullscreen).toBe('undefined')
    expect(screen.queryByRole('button', { name: /fullscreen/i })).toBeNull()
  })

  it('keeps the Fullscreen button when requestFullscreen exists', async () => {
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      value: vi.fn(),
      configurable: true,
      writable: true,
    })
    try {
      await renderMobileLoupe()
      expect(screen.getByRole('button', { name: /fullscreen/i })).toBeInTheDocument()
    } finally {
      delete (document.documentElement as unknown as { requestFullscreen?: unknown }).requestFullscreen
    }
  })

  it('renders the six-action bar in mobile Loupe and wires its actions', async () => {
    api = makeWebApi('/a/1.jpg', {
      readTagIndex: vi.fn(async () =>
        makeTagIndex({ '1.jpg': { tags: ['nature'], ext: '.jpg', sizeKb: 2 } }),
      ),
    })
    makeViewportController({ isMobile: true, isTouch: true, isPortrait: true })
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(document.querySelector('.mobile-action-bar')).not.toBeNull(), { timeout: 15000 })

    const bar = document.querySelector('.mobile-action-bar') as HTMLElement
    expect(bar.querySelectorAll('.mobile-action-btn')).toHaveLength(6)
    // 1.jpg carries a tag → the count dot renders on the Tag button.
    expect(bar.querySelector('.mobile-action-dot')).not.toBeNull()

    // Info toggles the EXIF panel (a bottom sheet on this viewport).
    fireEvent.click(within(bar).getByRole('button', { name: 'Toggle photo info' }))
    await waitFor(() => expect(document.querySelector('.exif-panel')).not.toBeNull())
    fireEvent.click(within(bar).getByRole('button', { name: 'Toggle photo info' }))
    await waitFor(() => expect(document.querySelector('.exif-panel')).toBeNull())

    // Compare enters the split stage with both panes seeded.
    fireEvent.click(within(bar).getByRole('button', { name: 'Compare' }))
    await waitFor(() => expect(isCompareView()).toBe(true))
  })

  it('hides Favorite and Tag on the bar under a read-only server', async () => {
    api = makeWebApi('/a/1.jpg', {
      getServerConfig: vi.fn(async () => ({
        version: '2.4.0-web',
        rootLabel: 'Photos',
        readOnly: true,
        capabilities: { browseSubdirs: true, tags: false, rename: false, trash: false, reveal: false, dragOut: false, autoUpdate: false, download: true },
      })),
    })
    makeViewportController({ isMobile: true, isTouch: true, isPortrait: true })
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(document.querySelector('.mobile-action-bar')).not.toBeNull(), { timeout: 15000 })
    const bar = document.querySelector('.mobile-action-bar') as HTMLElement
    expect(bar.querySelectorAll('.mobile-action-btn')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Add to favorites' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit tags' })).toBeNull()
    expect(within(bar).getByRole('button', { name: 'Compare' })).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: 'Download original' })).toBeInTheDocument()
  })

  it('opens the Loupe on a single tap in touch Grid View', async () => {
    makeViewportController({ isMobile: true, isTouch: true })
    api = makeWebApi(null)
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 15000 })
    await waitForGridTiles(2)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement)
    await waitFor(() => expect(isGridView()).toBe(false))
    await waitFor(() => expect(document.querySelector('.mobile-action-bar')).not.toBeNull())
  })

  it('toggles Select mode in touch Grid View and shows the batch bar', async () => {
    makeViewportController({ isMobile: true, isTouch: true })
    api = makeWebApi(null)
    enterWebMode(api)
    render(<App />)
    await waitFor(() => expect(isGridView()).toBe(true), { timeout: 15000 })
    await waitForGridTiles(2)

    fireEvent.click(screen.getByRole('button', { name: 'Select images' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done selecting' })).toBeInTheDocument())

    // In Select mode taps toggle selection instead of opening the Loupe.
    fireEvent.click(document.getElementById('grid-tile-0') as HTMLElement)
    fireEvent.click(document.getElementById('grid-tile-1') as HTMLElement)
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'Batch actions' })).toBeInTheDocument())
    expect(isGridView()).toBe(true)

    // Done exits the mode and collapses the multi-selection.
    fireEvent.click(screen.getByRole('button', { name: 'Done selecting' }))
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Select images' })).toBeInTheDocument()
  })
})
