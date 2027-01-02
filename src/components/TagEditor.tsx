import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { X } from 'lucide-react'
import type { TagIndex } from '../types'
import { getTagEntry } from '../utils/tags'

export interface TagEditorUpdatePayload {
  names: string[]
  add?: string[]
  remove?: string[]
}

export interface TagEditorProps {
  /** Basenames of the target images (1 = single photo, N>1 = multi-selection). */
  targetNames: string[]
  /** Header label, e.g. "Tag · photo_001.jpg" or "Tags · 5 selected". */
  title: string
  tagIndex: TagIndex | null
  isPictureMode: boolean
  onUpdateTags: (payload: TagEditorUpdatePayload) => void
  onClose: () => void
}

interface Chip {
  tag: string
  /** 'solid' = present on every target image; 'partial' = present on some. */
  kind: 'solid' | 'partial'
  /** How many target images carry this tag (equals targetNames.length when solid). */
  count: number
}

interface Suggestion {
  tag: string
  count: number
}

const MAX_SUGGESTIONS = 6

// Compact, keyboard-first floating tag bar. Mounted only while open (no
// backdrop, no isOpen prop): the photo stays unobstructed while tagging.
// Every mutation flows through onUpdateTags; the only local state is the
// draft input text and the autocomplete highlight index.
export function TagEditor({ targetNames, title, tagIndex, isPictureMode, onUpdateTags, onClose }: TagEditorProps) {
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [highlightIndex, setHighlightIndex] = useState(-1)

  // onClose is kept in a ref so the mount-once document listeners never call
  // a stale closure after a parent re-render swaps the callback identity.
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })

  const targetCount = targetNames.length

  // Chip computation: presence of each tag across the target images, ordered
  // curatedTags-first then first-seen so the chip row is stable and familiar.
  const chips = useMemo<Chip[]>(() => {
    const images = tagIndex?.images
    const presence = new Map<string, number>()
    const order: string[] = []
    for (const name of targetNames) {
      const tags = images ? (getTagEntry(images, name)?.tags ?? []) : []
      const seen = new Set<string>()
      for (const tag of tags) {
        if (seen.has(tag)) continue
        seen.add(tag)
        if (!presence.has(tag)) order.push(tag)
        presence.set(tag, (presence.get(tag) ?? 0) + 1)
      }
    }
    const curated = tagIndex?.curatedTags ?? []
    // Index maps instead of indexOf: the sort comparator used to scan both
    // arrays per comparison (O(N^2)); precomputed lookups keep it linear.
    const curatedIndex = new Map<string, number>()
    curated.forEach((tag, index) => {
      if (!curatedIndex.has(tag)) curatedIndex.set(tag, index)
    })
    const orderIndex = new Map<string, number>()
    order.forEach((tag, index) => orderIndex.set(tag, index))
    const ranked = [...order].sort((a, b) => {
      const ai = curatedIndex.get(a) ?? -1
      const bi = curatedIndex.get(b) ?? -1
      if (ai >= 0 && bi >= 0) return ai - bi
      if (ai >= 0) return -1
      if (bi >= 0) return 1
      return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)
    })
    return ranked.map((tag) => {
      const count = presence.get(tag) ?? 0
      return { tag, count, kind: count === targetCount ? 'solid' : 'partial' }
    })
  }, [tagIndex, targetNames, targetCount])

  const solidChips = useMemo(() => chips.filter((chip) => chip.kind === 'solid'), [chips])
  const partialChips = useMemo(() => chips.filter((chip) => chip.kind === 'partial'), [chips])

  // Folder-wide usage counts, keyed ONLY on tagIndex: typing in the draft
  // re-runs the suggestions filter but never rescans Object.values(images).
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!tagIndex) return counts
    for (const entry of Object.values(tagIndex.images ?? {})) {
      const seen = new Set<string>()
      for (const tag of entry.tags) {
        if (seen.has(tag)) continue
        seen.add(tag)
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    return counts
  }, [tagIndex])

  // Autocomplete pool: curatedTags with folder-wide usage counts, excluding
  // tags already present on ALL target images, filtered by the draft and
  // sorted by usage count desc then alphabetically.
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!tagIndex) return []
    const images = tagIndex.images ?? {}
    const curated = tagIndex.curatedTags ?? []
    const base =
      curated.length > 0
        ? curated
        : [...new Set(Object.values(images).flatMap((entry) => entry.tags))]

    const onAllTargets = new Set(solidChips.map((chip) => chip.tag))
    const query = draft.trim().toLowerCase()
    return base
      .filter((tag) => !onAllTargets.has(tag))
      .filter((tag) => (query ? tag.toLowerCase().includes(query) : true))
      .map((tag) => ({ tag, count: tagCounts.get(tag) ?? 0 }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, MAX_SUGGESTIONS)
  }, [tagIndex, solidChips, draft, tagCounts])

  const commitTags = (tags: string[]) => {
    const cleaned = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]
    if (cleaned.length === 0) return
    onUpdateTags({ names: targetNames, add: cleaned })
    setDraft('')
    setHighlightIndex(-1)
  }

  const removeTag = (tag: string) => {
    onUpdateTags({ names: targetNames, remove: [tag] })
    setHighlightIndex(-1)
  }

  // Every close path blurs whatever inside the bar holds focus first, so
  // focus lands back on document.body and the window keydown handler catches
  // ArrowLeft/ArrowRight immediately. No tabIndex is added to the stage and
  // .focus() is never called on a non-focusable element.
  const close = () => {
    const active = document.activeElement
    if (active instanceof HTMLElement && barRef.current?.contains(active)) {
      active.blur()
    }
    inputRef.current?.blur()
    onCloseRef.current()
  }

  // Autofocus the draft input on mount so typing starts immediately.
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Outside mousedown/pointerdown closes the bar (same pattern as the
  // toolbar popovers). Escape is also caught at document level so it works
  // even when focus sits on a chip button rather than the input.
  useEffect(() => {
    const handlePointerOutside = (event: MouseEvent | PointerEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        close()
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    document.addEventListener('mousedown', handlePointerOutside)
    document.addEventListener('pointerdown', handlePointerOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerOutside)
      document.removeEventListener('pointerdown', handlePointerOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'ArrowDown') {
      if (suggestions.length === 0) return
      event.preventDefault()
      setHighlightIndex((index) => (index < 0 ? 0 : Math.min(index + 1, suggestions.length - 1)))
      return
    }
    if (event.key === 'ArrowUp') {
      if (suggestions.length === 0) return
      event.preventDefault()
      setHighlightIndex((index) => (index < 0 ? suggestions.length - 1 : Math.max(index - 1, 0)))
      return
    }
    if (event.key === 'Tab') {
      // Always preventDefault: Tab must never escape the bar, even with no
      // suggestion to commit.
      event.preventDefault()
      if (suggestions.length === 0) return
      const target = highlightIndex >= 0 ? suggestions[highlightIndex] : suggestions[0]
      if (target) commitTags([target.tag])
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (highlightIndex >= 0 && suggestions[highlightIndex]) {
        commitTags([suggestions[highlightIndex].tag])
        return
      }
      const text = draft.trim()
      if (text) {
        // Comma-separated paste/typing: split, trim, dedupe, commit.
        commitTags(text.split(','))
        return
      }
      close()
      return
    }
    if (event.key === ',') {
      const text = draft.trim()
      if (text) {
        event.preventDefault()
        commitTags([text])
      }
      return
    }
    if (event.key === 'Backspace') {
      if (draft === '' && chips.length > 0) {
        event.preventDefault()
        const last =
          solidChips.length > 0 ? solidChips[solidChips.length - 1] : partialChips[partialChips.length - 1]
        if (last) removeTag(last.tag)
      }
      return
    }
  }

  return (
    <div
      ref={barRef}
      className={`tag-editor${isPictureMode ? ' tag-editor-picture-mode' : ''}`}
      aria-label={title}
    >
      {suggestions.length > 0 ? (
        <ul className="tag-editor-suggestions" role="listbox" aria-label="Tag suggestions">
          {suggestions.map((suggestion, index) => (
            <li
              key={suggestion.tag}
              role="option"
              aria-selected={index === highlightIndex}
              className={`tag-editor-suggestion${index === highlightIndex ? ' tag-editor-suggestion-active' : ''}`}
              onMouseEnter={() => setHighlightIndex(index)}
              // Keep focus in the input so the click does not blur first.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => commitTags([suggestion.tag])}
            >
              <span className="tag-editor-suggestion-name">{suggestion.tag}</span>
              <span className="tag-editor-suggestion-count">{suggestion.count}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="tag-editor-header">
        <span className="tag-editor-title">{title}</span>
        <button
          type="button"
          className="tag-editor-close"
          aria-label="Close tag editor"
          title="Close (Esc)"
          onClick={close}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="tag-editor-chips">
        {solidChips.map((chip) => (
          <span key={chip.tag} className="tag-editor-chip">
            <span className="tag-editor-chip-label">{chip.tag}</span>
            <button
              type="button"
              className="tag-editor-chip-x"
              aria-label={`Remove ${chip.tag}`}
              title={`Remove ${chip.tag}`}
              onClick={() => removeTag(chip.tag)}
            >
              <X size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          </span>
        ))}
        {partialChips.map((chip) => (
          <span key={chip.tag} className="tag-editor-chip tag-editor-chip-partial">
            <button
              type="button"
              className="tag-editor-chip-label"
              title={`Add ${chip.tag} to all ${targetCount}`}
              onClick={() => commitTags([chip.tag])}
            >
              {chip.tag}
              <span className="tag-editor-chip-count">
                {chip.count}/{targetCount}
              </span>
            </button>
            <button
              type="button"
              className="tag-editor-chip-x"
              aria-label={`Remove ${chip.tag} from ${chip.count} image${chip.count === 1 ? '' : 's'}`}
              title={`Remove ${chip.tag}`}
              onClick={() => removeTag(chip.tag)}
            >
              <X size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          className="tag-editor-input"
          placeholder="Add tag…"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setHighlightIndex(-1)
          }}
          onKeyDown={handleKeyDown}
          aria-label="Add tag"
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
        />
      </div>
    </div>
  )
}

export default TagEditor
