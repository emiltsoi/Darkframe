import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { TagFilter, type TagFilterMode } from '../../src/components/TagFilter'

const curatedTags = ['portrait', 'night', 'landscape']
const tagCounts = new Map([
  ['portrait', 3],
  ['night', 1],
  ['landscape', 2],
])

function renderFilter(overrides: { mode?: TagFilterMode; selectedTags?: Set<string>; tagCounts?: Map<string, number> } = {}) {
  const onTagToggle = vi.fn()
  const onModeChange = vi.fn()
  const onClear = vi.fn()
  const utils = render(
    <TagFilter
      curatedTags={curatedTags}
      selectedTags={overrides.selectedTags ?? new Set()}
      mode={overrides.mode ?? 'and'}
      tagCounts={overrides.tagCounts ?? tagCounts}
      onTagToggle={onTagToggle}
      onModeChange={onModeChange}
      onClear={onClear}
    />,
  )
  return { ...utils, onTagToggle, onModeChange, onClear }
}

describe('TagFilter', () => {
  it('auto-focuses the search input on mount', () => {
    renderFilter()
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search tags...'))
  })

  it('displays the live count per tag, right-aligned in the row', () => {
    const { container } = renderFilter()
    const counts = Array.from(container.querySelectorAll('.tag-filter-count')).map((node) => node.textContent)
    expect(counts).toEqual(['3', '1', '2'])
    // Counts follow their tag label inside the same row.
    const firstItem = container.querySelector('.tag-filter-item')!
    expect(firstItem.querySelector('span')?.textContent).toBe('portrait')
    expect(firstItem.querySelector('.tag-filter-count')?.textContent).toBe('3')
  })

  it('omits counts when tagCounts is not provided', () => {
    const { container } = render(
      <TagFilter
        curatedTags={curatedTags}
        selectedTags={new Set()}
        mode="and"
        onTagToggle={vi.fn()}
        onModeChange={vi.fn()}
        onClear={vi.fn()}
      />,
    )
    expect(container.querySelector('.tag-filter-count')).toBeNull()
  })

  it('switches to the Untagged segment', () => {
    const { onModeChange } = renderFilter()
    fireEvent.click(screen.getByDisplayValue('untagged'))
    expect(onModeChange).toHaveBeenCalledWith('untagged')
  })

  it('in Untagged mode shows the note and a checkbox click switches back to AND and selects the tag', () => {
    const { container, onTagToggle, onModeChange } = renderFilter({ mode: 'untagged' })

    expect(screen.getByText('Showing images with no tags')).toBeInTheDocument()

    const portraitInput = container.querySelectorAll('.tag-filter-item input')[0] as HTMLInputElement
    fireEvent.click(portraitInput)

    expect(onModeChange).toHaveBeenCalledWith('and')
    expect(onTagToggle).toHaveBeenCalledWith('portrait')
    // Mode switch happens before the toggle.
    expect(onModeChange.mock.invocationCallOrder[0]).toBeLessThan(onTagToggle.mock.invocationCallOrder[0])
  })

  it('in AND mode a checkbox click only toggles the tag', () => {
    const { container, onTagToggle, onModeChange } = renderFilter()
    const nightInput = container.querySelectorAll('.tag-filter-item input')[1] as HTMLInputElement
    fireEvent.click(nightInput)

    expect(onTagToggle).toHaveBeenCalledWith('night')
    expect(onModeChange).not.toHaveBeenCalled()
  })

  it('shows Clear for selected tags and for Untagged mode with none selected', () => {
    const selected = renderFilter({ selectedTags: new Set(['portrait']) })
    fireEvent.click(screen.getByRole('button', { name: 'Clear (1)' }))
    expect(selected.onClear).toHaveBeenCalled()

    const untagged = renderFilter({ mode: 'untagged' })
    const clearButton = untagged.container.querySelector('.tag-filter-clear')
    expect(clearButton?.textContent).toBe('Clear')
    fireEvent.click(clearButton!)
    expect(untagged.onClear).toHaveBeenCalled()
  })

  it('preserves curatedTags order', () => {
    const { container } = renderFilter()
    const labels = Array.from(container.querySelectorAll('.tag-filter-item span:first-of-type')).map(
      (node) => node.textContent,
    )
    expect(labels).toEqual(['portrait', 'night', 'landscape'])
  })
})