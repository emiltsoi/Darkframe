import { useEffect, useRef, useState } from 'react'

// useState mirrored to localStorage: users expect view preferences (sort
// order, thumbnail size, fit mode) to survive restarts, and Electron's
// localStorage already persists per-user in the app data folder. Values are
// JSON-encoded; anything unparseable falls back to the default rather than
// breaking the app over a corrupt preference.
//
// Writes are debounced ~300 ms trailing: a sidebar resize drag (or any rapid
// preference change) used to hit localStorage once per state commit. The last
// value always wins, and an unmount flushes whatever is still pending so the
// final preference survives the session.
const WRITE_DEBOUNCE_MS = 300

export function usePersistedState<T>(
  key: string,
  defaultValue: T,
  deserialize?: (raw: unknown) => T,
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key)
      if (stored === null) {
        return defaultValue
      }
      const parsed: unknown = JSON.parse(stored)
      return deserialize ? deserialize(parsed) : (parsed as T)
    } catch {
      return defaultValue
    }
  })

  const writeTimerRef = useRef<number | null>(null)
  // A pending write is tracked independently of the timer handle: the debounce
  // effect's cleanup nulls the timer before the unmount flush runs, so checking
  // the timer there would never flush. dirtyRef survives that ordering.
  const dirtyRef = useRef(false)
  const latestRef = useRef({ key, value })
  // The mount write is redundant: the stored value (or the default) is
  // already what the caller sees. Only post-mount changes need persisting.
  const isFirstRenderRef = useRef(true)
  useEffect(() => {
    latestRef.current = { key, value }
  })

  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false
      return
    }
    if (writeTimerRef.current !== null) {
      window.clearTimeout(writeTimerRef.current)
    }
    dirtyRef.current = true
    writeTimerRef.current = window.setTimeout(() => {
      writeTimerRef.current = null
      dirtyRef.current = false
      try {
        localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // Quota or serialization failure — preferences are best-effort.
      }
    }, WRITE_DEBOUNCE_MS)
    return () => {
      if (writeTimerRef.current !== null) {
        window.clearTimeout(writeTimerRef.current)
        writeTimerRef.current = null
      }
    }
  }, [key, value])

  // Flush the pending write on unmount AND on page teardown, so the last value
  // survives even when the window closes within the debounce window.
  useEffect(() => {
    const flush = () => {
      if (!dirtyRef.current) return
      dirtyRef.current = false
      if (writeTimerRef.current !== null) {
        window.clearTimeout(writeTimerRef.current)
        writeTimerRef.current = null
      }
      try {
        localStorage.setItem(latestRef.current.key, JSON.stringify(latestRef.current.value))
      } catch {
        // Best-effort.
      }
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [])

  return [value, setValue]
}
