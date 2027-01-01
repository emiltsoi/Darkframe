import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import WebAuthGate from '../../src/components/WebAuthGate'

describe('WebAuthGate', () => {
  it('renders the unlock card with a passphrase input', () => {
    render(<WebAuthGate onUnlocked={vi.fn()} login={vi.fn(async () => true)} />)
    expect(screen.getByRole('heading', { name: 'Darkframe' })).toBeInTheDocument()
    expect(screen.getByLabelText('Passphrase')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeInTheDocument()
  })

  it('calls onUnlocked after a successful login', async () => {
    const onUnlocked = vi.fn()
    const login = vi.fn(async (token: string) => token === 'secret')
    render(<WebAuthGate onUnlocked={onUnlocked} login={login} />)

    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))

    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1))
    expect(login).toHaveBeenCalledWith('secret')
  })

  it('submits on Enter', async () => {
    const onUnlocked = vi.fn()
    const login = vi.fn(async () => true)
    render(<WebAuthGate onUnlocked={onUnlocked} login={login} />)

    const input = screen.getByLabelText('Passphrase')
    fireEvent.change(input, { target: { value: 'secret' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1))
  })

  it('shows an error line and stays locked on an invalid token', async () => {
    const onUnlocked = vi.fn()
    const login = vi.fn(async () => false)
    render(<WebAuthGate onUnlocked={onUnlocked} login={login} />)

    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Invalid passphrase'))
    expect(onUnlocked).not.toHaveBeenCalled()
  })

  it('blocks app content until login succeeds (renders only the card)', () => {
    const { container } = render(<WebAuthGate onUnlocked={vi.fn()} login={vi.fn(async () => true)} />)
    // The gate is the whole surface: no toolbar, viewer, or sidebar chrome.
    expect(container.querySelector('.toolbar')).toBeNull()
    expect(container.querySelector('.viewer-stage')).toBeNull()
    expect(container.querySelector('.web-auth-card')).toBeTruthy()
  })
})