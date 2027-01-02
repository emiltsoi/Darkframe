import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import HelpDialog from '../../src/components/HelpDialog'

describe('HelpDialog version caching', () => {
  const originalApi = window.pictureBrowserAPI

  afterEach(() => {
    window.pictureBrowserAPI = originalApi
  })

  it('retries getVersion on reopen after a transient unknown response, then caches a valid version', async () => {
    const getVersion = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('3.2.1')
    window.pictureBrowserAPI = {
      ...originalApi,
      getVersion,
    } as typeof window.pictureBrowserAPI

    // First open: transient 'unknown' is displayed but not sticky-cached.
    const first = render(<HelpDialog isOpen onClose={() => {}} isWebMode />)
    await waitFor(() => expect(getVersion).toHaveBeenCalledTimes(1))
    expect(screen.getByText(/vunknown/i)).toBeTruthy()
    first.unmount()

    // Second open: retries getVersion, receives a real version, and caches it.
    const second = render(<HelpDialog isOpen onClose={() => {}} isWebMode />)
    await waitFor(() => expect(screen.getByText(/v3\.2\.1/i)).toBeTruthy())
    expect(getVersion).toHaveBeenCalledTimes(2)
    second.unmount()

    // Third open: uses the cached version without calling getVersion again.
    const third = render(<HelpDialog isOpen onClose={() => {}} isWebMode />)
    expect(screen.getByText(/v3\.2\.1/i)).toBeTruthy()
    expect(getVersion).toHaveBeenCalledTimes(2)
    third.unmount()
  })
})
