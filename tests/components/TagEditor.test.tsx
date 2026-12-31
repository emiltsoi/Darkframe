import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import TagEditor from '../../src/components/TagEditor'
import type { TagIndex } from '../../src/types'

// Fixture folder: photo_001 carries portrait+night, photo_002 portrait,
// photo_003 landscape, photo_004 portrait+landscape+street.
const tagIndex: TagIndex = {
  version: 1,
  totalImages: 4,
  curatedTags: ['portrait', 'night', 'landscape', 'street'],
  images: {
    'photo_001.jpg': { tags: ['portrait', 'night'], ext: '.jpg', sizeKb: 10 },
    'photo_002.jpg': { tags: ['portrait'], ext: '.jpg', sizeKb: 10 },
    'photo_003.jpg': { tags: ['landscape'], ext: '.jpg', sizeKb: 10 },
    'photo_004.jpg': { tags: ['portrait', 'landscape', 'street'], ext: '.jpg', sizeKb: 10 },
  },
}

const SINGLE_NAMES = ['photo_001.jpg']
const MULTI_NAMES = ['photo_001.jpg', 'photo_002.jpg', 'photo_004.jpg']

function renderEditor(targetNames: string[], overrides: Record<string, unknown> = {}) {
  const onUpdateTags = vi.fn()
  const onClose = vi.fn()
  const utils = render(
    <TagEditor
      targetNames={targetNames}
      title={targetNames.length === 1 ? `Tag · ${targetNames[0]}` : `Tags · ${targetNames.length} selected`}
      tagIndex={tagIndex}
      isPictureMode={false}
      onUpdateTags={onUpdateTags}
      onClose={onClose}
      {...overrides}
    />,
  )
  const input = utils.container.querySelector('.tag-editor-input') as HTMLInputElement
  return { ...utils, input, onUpdateTags, onClose }
}

describe('TagEditor — single image', () => {
  it('renders every tag on the image as a solid chip and autofocuses the input', () => {
    const { container, input } = renderEditor(SINGLE_NAMES)

    const chips = Array.from(container.querySelectorAll('.tag-editor-chip')).map((chip) =>
      chip.querySelector('.tag-editor-chip-label')?.textContent,
    )
    expect(chips).toEqual(['portrait', 'night'])
    // Solid chips never carry a k/N counter.
    expect(container.querySelector('.tag-editor-chip-partial')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('renders the title and a quiet close button', () => {
    renderEditor(SINGLE_NAMES)
    expect(screen.getByText('Tag · photo_001.jpg')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close tag editor' })).toBeInTheDocument()
  })

  it('opens the autocomplete upward with usage counts, sorted by count then name', () => {
    renderEditor(SINGLE_NAMES)
    // portrait/night are already on the (single) target, so they are excluded.
    const options = screen.getAllByRole('option')
    expect(options.map((option) => option.querySelector('.tag-editor-suggestion-name')?.textContent)).toEqual([
      'landscape',
      'street',
    ])
    expect(options.map((option) => option.querySelector('.tag-editor-suggestion-count')?.textContent)).toEqual([
      '2',
      '1',
    ])
  })

  it('adds a typed tag on Enter and clears the input', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.change(input, { target: { value: 'street' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, add: ['street'] })
    expect(input).toHaveValue('')
  })

  it('adds a typed tag on the comma key and clears the input', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.change(input, { target: { value: 'street' } })
    fireEvent.keyDown(input, { key: ',' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, add: ['street'] })
    expect(input).toHaveValue('')
  })

  it('autocompletes via ArrowDown + Enter', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.change(input, { target: { value: 'lan' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, add: ['landscape'] })
    expect(input).toHaveValue('')
  })

  it('autocompletes via Tab (commits the first suggestion when none highlighted)', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.change(input, { target: { value: 'st' } })
    fireEvent.keyDown(input, { key: 'Tab' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, add: ['street'] })
    expect(input).toHaveValue('')
  })

  it('plain Enter on typed text commits the typed text, not the suggestion', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.change(input, { target: { value: 'lan' } })
    // No ArrowDown: highlight stays -1, so Enter must not hijack to 'landscape'.
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, add: ['lan'] })
  })

  it('Backspace on empty input removes the last chip', () => {
    const { input, onUpdateTags } = renderEditor(SINGLE_NAMES)
    fireEvent.keyDown(input, { key: 'Backspace' })

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, remove: ['night'] })
  })

  it('clicking a chip × removes that tag', () => {
    const { container, onUpdateTags } = renderEditor(SINGLE_NAMES)
    const portraitChip = container.querySelector('.tag-editor-chip')!
    fireEvent.click(portraitChip.querySelector('.tag-editor-chip-x')!)

    expect(onUpdateTags).toHaveBeenCalledWith({ names: SINGLE_NAMES, remove: ['portrait'] })
  })

  it('Enter on empty input closes', () => {
    const { input, onClose } = renderEditor(SINGLE_NAMES)
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape closes, stops propagation before the window handler, and returns focus to body', () => {
    const { input, onClose } = renderEditor(SINGLE_NAMES)
    const windowHandler = vi.fn()
    window.addEventListener('keydown', windowHandler)

    fireEvent.keyDown(input, { key: 'Escape' })
    window.removeEventListener('keydown', windowHandler)

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(windowHandler).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })

  it('outside mousedown closes', () => {
    const { onClose } = renderEditor(SINGLE_NAMES)
    fireEvent.mouseDown(document.body)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the header × button closes', () => {
    const { onClose } = renderEditor(SINGLE_NAMES)
    fireEvent.click(screen.getByRole('button', { name: 'Close tag editor' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('TagEditor — multi selection', () => {
  it('shows solid chips for shared tags and k/N partial chips for partial tags', () => {
    const { container } = renderEditor(MULTI_NAMES)

    // portrait is on all 3 -> solid, no counter.
    const solid = container.querySelector('.tag-editor-chip:not(.tag-editor-chip-partial)')!
    expect(solid.querySelector('.tag-editor-chip-label')?.textContent).toBe('portrait')
    expect(solid.querySelector('.tag-editor-chip-count')).toBeNull()

    // night/landscape/street are each on 1 of 3 -> dashed partial chips.
    const partials = Array.from(container.querySelectorAll('.tag-editor-chip-partial')).map((chip) => [
      chip.querySelector('.tag-editor-chip-label')?.childNodes[0]?.textContent,
      chip.querySelector('.tag-editor-chip-count')?.textContent,
    ])
    expect(partials).toEqual([
      ['night', '1/3'],
      ['landscape', '1/3'],
      ['street', '1/3'],
    ])
  })

  it('clicking a partial chip body promotes the tag to all N', () => {
    const { container, onUpdateTags } = renderEditor(MULTI_NAMES)
    const nightChip = container.querySelectorAll('.tag-editor-chip-partial')[0]
    fireEvent.click(nightChip.querySelector('button.tag-editor-chip-label')!)

    expect(onUpdateTags).toHaveBeenCalledWith({ names: MULTI_NAMES, add: ['night'] })
  })

  it('clicking a partial chip × removes the tag from the images that have it', () => {
    const { container, onUpdateTags } = renderEditor(MULTI_NAMES)
    const landscapeChip = container.querySelectorAll('.tag-editor-chip-partial')[1]
    fireEvent.click(landscapeChip.querySelector('.tag-editor-chip-x')!)

    expect(onUpdateTags).toHaveBeenCalledWith({ names: MULTI_NAMES, remove: ['landscape'] })
  })

  it('clicking a solid chip × removes the tag from all N', () => {
    const { container, onUpdateTags } = renderEditor(MULTI_NAMES)
    const solid = container.querySelector('.tag-editor-chip:not(.tag-editor-chip-partial)')!
    fireEvent.click(solid.querySelector('.tag-editor-chip-x')!)

    expect(onUpdateTags).toHaveBeenCalledWith({ names: MULTI_NAMES, remove: ['portrait'] })
  })

  it('Backspace on empty input removes the last solid chip before any partial', () => {
    const { input, onUpdateTags } = renderEditor(MULTI_NAMES)
    fireEvent.keyDown(input, { key: 'Backspace' })

    // Only portrait is solid; it is the last (and only) solid chip.
    expect(onUpdateTags).toHaveBeenCalledWith({ names: MULTI_NAMES, remove: ['portrait'] })
  })

  it('anchors at bottom: 20px in picture mode', () => {
    const { container } = renderEditor(MULTI_NAMES, { isPictureMode: true })
    expect(container.querySelector('.tag-editor')).toHaveClass('tag-editor-picture-mode')
  })
})