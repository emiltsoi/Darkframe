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
  const latestRef = useRef({ key, value })
  useEffect(() => {
    latestRef.current = { key, value }
  })

  useEffect(() => {
    if (writeTimerRef.current !== null) {
      window.clearTimeout(writeTimerRef.current)
    }
    writeTimerRef.current = window.setTimeout(() => {
      writeTimerRef.current = null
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

  // Flush the pending write on unmount so the last value always survives.
  useEffect(
    () => () => {
      if (writeTimerRef.current !== null) {
        window.clearTimeout(writeTimerRef.current)
        writeTimerRef.current = null
        try {
          localStorage.setItem(latestRef.current.key, JSON.stringify(latestRef.current.value))
        } catch {
          // Best-effort.
        }
      }
    },
    [],
  )

  return [value, setValue]
}
