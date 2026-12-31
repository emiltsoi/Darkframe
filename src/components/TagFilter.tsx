import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'

export type TagFilterMode = 'and' | 'or' | 'untagged'

export interface TagFilterProps {
  curatedTags: string[]
  selectedTags: Set<string>
  mode: TagFilterMode
  /** Live per-tag image counts for the loaded folder, keyed by tag name. */
  tagCounts?: Map<string, number>
  onTagToggle: (tag: string) => void
  onModeChange: (mode: TagFilterMode) => void
  onClear: () => void
}

export function TagFilter({
  curatedTags,
  selectedTags,
  mode,
  tagCounts,
  onTagToggle,
  onModeChange,
  onClear,
}: TagFilterProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  // Autofocus on mount so Shift+T -> type -> Esc is completely hands-free.
  useEffect(() => {
    searchRef.current?.focus()
  }, [])

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filteredTags = normalizedQuery
    ? curatedTags.filter((tag) => tag.toLowerCase().includes(normalizedQuery))
    : curatedTags

  const selectedCount = selectedTags.size
  const isUntagged = mode === 'untagged'

  // In Untagged mode the checkboxes stay live: clicking one switches the
  // mode back to AND and selects that tag in the same gesture.
  const handleTagToggle = (tag: string) => {
    if (isUntagged) {
      onModeChange('and')
      onTagToggle(tag)
      return
    }
    onTagToggle(tag)
  }

  return (
    <div className="tag-filter">
      <div className="tag-filter-header">
        <div className="segmented-control" role="radiogroup" aria-label="Tag match mode">
          <label className={`segmented-option${mode === 'and' ? ' segmented-option-active' : ''}`}>
            <input
              type="radio"
              className="segmented-radio"
              name="tag-mode"
              value="and"
              checked={mode === 'and'}
              onChange={() => onModeChange('and')}
            />
            <span>AND</span>
          </label>
          <label className={`segmented-option${mode === 'or' ? ' segmented-option-active' : ''}`}>
            <input
              type="radio"
              className="segmented-radio"
              name="tag-mode"
              value="or"
              checked={mode === 'or'}
              onChange={() => onModeChange('or')}
            />
            <span>OR</span>
          </label>
          <label className={`segmented-option${isUntagged ? ' segmented-option-active' : ''}`}>
            <input
              type="radio"
              className="segmented-radio"
              name="tag-mode"
              value="untagged"
              checked={isUntagged}
              onChange={() => onModeChange('untagged')}
            />
            <span>Untagged</span>
          </label>
        </div>
        {(selectedCount > 0 || isUntagged) && (
          <button type="button" className="tag-filter-clear" onClick={onClear}>
            {selectedCount > 0 ? `Clear (${selectedCount})` : 'Clear'}
          </button>
        )}
      </div>

      <div className="tag-filter-search-wrap">
        <Search size={14} strokeWidth={1.75} className="tag-filter-search-icon" aria-hidden="true" />
        <input
          ref={searchRef}
          type="text"
          className="tag-filter-search"
          placeholder="Search tags..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search tags"
        />
        {searchQuery ? (
          <button
            type="button"
            className="tag-filter-search-clear"
            onClick={() => setSearchQuery('')}
            aria-label="Clear tag search"
            title="Clear tag search"
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {isUntagged ? <p className="tag-filter-untagged-note">Showing images with no tags</p> : null}

      <div className="tag-filter-list">
        {filteredTags.length === 0 ? (
          <p className="tag-filter-empty">No tags found</p>
        ) : (
          filteredTags.map((tag) => {
            const isSelected = selectedTags.has(tag)
            const count = tagCounts?.get(tag)
            return (
              <label
                key={tag}
                className={`tag-filter-item${isSelected ? ' tag-filter-item-selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => handleTagToggle(tag)}
                />
                <span>{tag}</span>
                {typeof count === 'number' ? (
                  <span className="tag-filter-count">{count}</span>
                ) : null}
              </label>
            )
          })
        )}
      </div>
    </div>
  )
}