import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import FolderBrowserModal from '../../src/components/FolderBrowserModal'
import type { DirectoryListing } from '../../src/api/web-bridge'

// A small virtual tree: / has [photos, docs]; /photos has [2026]; /docs empty.
const listings: Record<string, DirectoryListing> = {
  '/': { path: '/', parent: null, dirs: [{ name: 'photos', path: '/photos' }, { name: 'docs', path: '/docs' }] },
  '/photos': { path: '/photos', parent: '/', dirs: [{ name: '2026', path: '/photos/2026' }] },
  '/docs': { path: '/docs', parent: '/', dirs: [] },
  '/photos/2026': { path: '/photos/2026', parent: '/photos', dirs: [] },
}

function makeListSubdirectories() {
  return vi.fn(async (path: string): Promise<DirectoryListing> => {
    const listing = listings[path]
    if (!listing) {
      throw new Error(`Not found: ${path}`)
    }
    return listing
  })
}

function renderModal(overrides: Partial<React.ComponentProps<typeof FolderBrowserModal>> = {}) {
  const listSubdirectories = overrides.listSubdirectories ?? makeListSubdirectories()
  const onOpen = overrides.onOpen ?? vi.fn()
  const onClose = overrides.onClose ?? vi.fn()
  render(
    <FolderBrowserModal
      isOpen
      rootLabel="Photos"
      initialPath="/"
      onClose={onClose}
      onOpen={onOpen}
      listSubdirectories={listSubdirectories}
      {...overrides}
    />,
  )
  return { listSubdirectories, onOpen, onClose }
}

describe('FolderBrowserModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists the root subfolders and shows the rootLabel breadcrumb', async () => {
    renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    expect(screen.getByRole('option', { name: /docs/i })).toBeInTheDocument()
    // The breadcrumb root chip carries the rootLabel, never blank.
    expect(screen.getByRole('button', { name: 'Photos' })).toBeInTheDocument()
  })

  it('disables the Up button at the root', async () => {
    renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeDisabled()
  })

  it('drills into a folder on double-click and enables Up', async () => {
    const { listSubdirectories } = renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    fireEvent.doubleClick(screen.getByRole('option', { name: /photos/i }))
    await waitFor(() => expect(screen.getByRole('option', { name: /2026/i })).toBeInTheDocument())
    expect(listSubdirectories).toHaveBeenLastCalledWith('/photos')
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeEnabled()
  })

  it('navigates up via the Up button', async () => {
    renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    fireEvent.doubleClick(screen.getByRole('option', { name: /photos/i }))
    await waitFor(() => expect(screen.getByRole('option', { name: /2026/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Up one level' }))
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
  })

  it('opens the current folder through the primary button', async () => {
    const { onOpen } = renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Open this folder/i }))
    expect(onOpen).toHaveBeenCalledWith('/')
  })

  it('opens a drilled-in folder through the primary button', async () => {
    const { onOpen } = renderModal()
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    fireEvent.doubleClick(screen.getByRole('option', { name: /photos/i }))
    await waitFor(() => expect(screen.getByRole('option', { name: /2026/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Open this folder/i }))
    expect(onOpen).toHaveBeenCalledWith('/photos')
  })

  it('keyboard: ArrowDown highlights, Enter drills in, Backspace goes up, Escape closes', async () => {
    const { onClose } = renderModal()
    const dialog = await screen.findByRole('dialog', { name: 'Open folder' })
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())

    fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    expect(screen.getByRole('option', { name: /photos/i })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    expect(screen.getByRole('option', { name: /docs/i })).toHaveAttribute('aria-selected', 'true')
    // Backspace up from root is a no-op (already at '/').
    fireEvent.keyDown(dialog, { key: 'Backspace' })
    expect(screen.getByRole('button', { name: 'Up one level' })).toBeDisabled()
    // Enter on the highlighted 'docs' drills in.
    fireEvent.keyDown(dialog, { key: 'Enter' })
    await waitFor(() => expect(screen.getByText('This folder has no subfolders.')).toBeInTheDocument())
    // Escape closes.
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('reports a listing error inline', async () => {
    renderModal({ listSubdirectories: vi.fn(async () => { throw new Error('Denied') }) })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Denied'))
  })

  // --- Touch single-tap drill-in (docs/IPHONE-DUO §4.3) ----------------------

  it('drills in on a single tap when isTouch', async () => {
    const { listSubdirectories } = renderModal({ isTouch: true })
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    // One tap — no double-click, no Enter — lands inside /photos.
    fireEvent.click(screen.getByRole('option', { name: /photos/i }))
    await waitFor(() => expect(screen.getByRole('option', { name: /2026/i })).toBeInTheDocument())
    expect(listSubdirectories).toHaveBeenLastCalledWith('/photos')
  })

  it('keeps single-click highlight and double-click drill-in when isTouch is false', async () => {
    const { listSubdirectories } = renderModal({ isTouch: false })
    await waitFor(() => expect(screen.getByRole('option', { name: /photos/i })).toBeInTheDocument())
    const item = screen.getByRole('option', { name: /photos/i })
    // Single click highlights only: the listing never changes.
    fireEvent.click(item)
    expect(item).toHaveAttribute('aria-selected', 'true')
    expect(listSubdirectories).toHaveBeenCalledTimes(1)
    // Double-click drills in.
    fireEvent.doubleClick(item)
    await waitFor(() => expect(screen.getByRole('option', { name: /2026/i })).toBeInTheDocument())
    expect(listSubdirectories).toHaveBeenLastCalledWith('/photos')
  })
})
