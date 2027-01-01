import { useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Lock } from 'lucide-react'
import { submitLogin } from '../api/web-bridge'

// Auth Unlock Gate (design doc §4.3): the minimal centered Darkroom card shown
// in web mode only when GET /api/auth/status reports
// { authRequired: true, authenticated: false }. Zero app chrome or folder data
// leaks until the token is answered; Enter submits, an invalid token shows an
// error line under the input.

interface WebAuthGateProps {
  onUnlocked: () => void
  // Injectable for tests; defaults to the bridge's real login call.
  login?: (token: string) => Promise<boolean>
}

export default function WebAuthGate({ onUnlocked, login = submitLogin }: WebAuthGateProps) {
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const submit = async () => {
    if (isSubmitting) {
      return
    }
    setIsSubmitting(true)
    setError('')
    const ok = await login(token)
    setIsSubmitting(false)
    if (ok) {
      onUnlocked()
    } else {
      setError('Invalid passphrase. Try again.')
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submit()
  }

  // Explicit Enter handling: happy-dom (and some embedded browsers) do not
  // implement implicit form submission, so the input owns the key itself.
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  }

  return (
    <div className="web-auth-gate" role="main" aria-label="Darkframe unlock">
      <form className="web-auth-card" onSubmit={handleSubmit}>
        <div className="web-auth-icon" aria-hidden="true">
          <Lock size={28} strokeWidth={1.6} />
        </div>
        <h1 className="web-auth-title">Darkframe</h1>
        <p className="web-auth-subtitle">This server is passphrase-protected.</p>
        <input
          className="web-auth-input"
          type="password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Passphrase"
          aria-label="Passphrase"
          aria-invalid={error.length > 0}
          autoFocus
          autoComplete="current-password"
        />
        {error ? (
          <p className="web-auth-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="web-auth-submit" disabled={isSubmitting}>
          {isSubmitting ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
    </div>
  )
}