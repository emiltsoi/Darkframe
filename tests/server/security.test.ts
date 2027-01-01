// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  createIpAllowlist,
  createTokenAuth,
  computeSessionToken,
  isCsrfSafe,
  normalizeIp,
  parseCookies,
  DEFAULT_ALLOW_CIDRS,
  SESSION_COOKIE,
} from '../../server/security'
import { createDarkframeServer, type DarkframeServer } from '../../server/app'
import { configureCacheRuntime, resetCacheRuntimeForTests } from '../../electron/cache-runtime'

// Unit coverage for the pure security primitives, plus a live server for the
// cookie/401/logout behaviors that only exist over HTTP.

const tmpDirs: string[] = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  resetCacheRuntimeForTests()
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('normalizeIp', () => {
  it('strips the IPv4-mapped IPv6 prefix', () => {
    expect(normalizeIp('::ffff:192.168.1.5')).toBe('192.168.1.5')
    expect(normalizeIp('::FFFF:100.105.63.58')).toBe('100.105.63.58')
  })

  it('leaves plain IPv4 and IPv6 untouched', () => {
    expect(normalizeIp('127.0.0.1')).toBe('127.0.0.1')
    expect(normalizeIp('::1')).toBe('::1')
    expect(normalizeIp('fd7a:115c:a1e0::1234')).toBe('fd7a:115c:a1e0::1234')
  })

  it('strips brackets and zone indices', () => {
    expect(normalizeIp('[::1]')).toBe('::1')
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1')
  })
})

describe('createIpAllowlist: defaults', () => {
  const allowlist = createIpAllowlist()

  it('exposes the documented default CIDR set', () => {
    expect(allowlist.cidrs).toEqual([...DEFAULT_ALLOW_CIDRS])
    expect(allowlist.disabled).toBe(false)
  })

  it('allows loopback IPv4 and IPv6', () => {
    expect(allowlist.allows('127.0.0.1')).toBe(true)
    expect(allowlist.allows('127.5.5.5')).toBe(true)
    expect(allowlist.allows('::1')).toBe(true)
  })

  it('allows RFC1918 LAN ranges including the Docker bridge', () => {
    expect(allowlist.allows('192.168.1.50')).toBe(true)
    expect(allowlist.allows('10.0.0.7')).toBe(true)
    expect(allowlist.allows('172.16.0.1')).toBe(true)
    expect(allowlist.allows('172.31.255.254')).toBe(true)
  })

  it('allows Tailscale IPv4 CGNAT and IPv6', () => {
    expect(allowlist.allows('100.64.0.1')).toBe(true)
    expect(allowlist.allows('100.127.255.254')).toBe(true)
    expect(allowlist.allows('fd7a:115c:a1e0::1234')).toBe(true)
  })

  it('matches IPv4-mapped IPv6 socket addresses', () => {
    expect(allowlist.allows('::ffff:100.105.63.58')).toBe(true)
    expect(allowlist.allows('::ffff:192.168.1.5')).toBe(true)
    expect(allowlist.allows('::ffff:8.8.8.8')).toBe(false)
  })

  it('rejects public IPs', () => {
    expect(allowlist.allows('8.8.8.8')).toBe(false)
    expect(allowlist.allows('1.1.1.1')).toBe(false)
    expect(allowlist.allows('2001:4860:4860::8888')).toBe(false)
    expect(allowlist.allows('172.32.0.1')).toBe(false)
  })

  it('rejects malformed and missing addresses', () => {
    expect(allowlist.allows(undefined)).toBe(false)
    expect(allowlist.allows('')).toBe(false)
    expect(allowlist.allows('not-an-ip')).toBe(false)
  })
})

describe('createIpAllowlist: overrides', () => {
  it("'any' disables filtering entirely", () => {
    const allowlist = createIpAllowlist('any')
    expect(allowlist.disabled).toBe(true)
    expect(allowlist.allows('8.8.8.8')).toBe(true)
    expect(allowlist.allows('203.0.113.9')).toBe(true)
  })

  it('replaces the defaults with a custom CIDR list', () => {
    const allowlist = createIpAllowlist('10.1.0.0/16, 192.168.50.0/24')
    expect(allowlist.allows('10.1.2.3')).toBe(true)
    expect(allowlist.allows('192.168.50.99')).toBe(true)
    expect(allowlist.allows('192.168.1.1')).toBe(false)
    expect(allowlist.allows('127.0.0.1')).toBe(false)
  })

  it('ignores invalid entries in a custom list', () => {
    const allowlist = createIpAllowlist('10.0.0.0/8, garbage, ::1/128')
    expect(allowlist.cidrs).toEqual(['10.0.0.0/8', '::1/128'])
    expect(allowlist.allows('10.9.9.9')).toBe(true)
    expect(allowlist.allows('::1')).toBe(true)
  })
})

describe('isCsrfSafe', () => {
  const baseHeaders = { host: '192.168.1.50:4173', 'x-darkframe-client': '1' }

  it('passes with the client header and no Origin', () => {
    expect(isCsrfSafe(baseHeaders)).toBe(true)
  })

  it('passes when Origin matches the request host', () => {
    expect(isCsrfSafe({ ...baseHeaders, origin: 'http://192.168.1.50:4173' })).toBe(true)
  })

  it('rejects a missing or wrong client header', () => {
    expect(isCsrfSafe({ host: 'x:1' })).toBe(false)
    expect(isCsrfSafe({ host: 'x:1', 'x-darkframe-client': '0' })).toBe(false)
    expect(isCsrfSafe({ host: 'x:1', 'x-darkframe-client': 'true' })).toBe(false)
  })

  it('rejects a mismatched Origin host', () => {
    expect(isCsrfSafe({ ...baseHeaders, origin: 'http://evil.example:4173' })).toBe(false)
    expect(isCsrfSafe({ ...baseHeaders, origin: 'http://192.168.1.50:9999' })).toBe(false)
  })

  it('rejects an unparseable Origin', () => {
    expect(isCsrfSafe({ ...baseHeaders, origin: 'not a url' })).toBe(false)
  })
})

describe('token auth primitives', () => {
  it('computeSessionToken is a stable HMAC-SHA256 digest', () => {
    const first = computeSessionToken('secret')
    const second = computeSessionToken('secret')
    expect(first).toBe(second)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(computeSessionToken('other')).not.toBe(first)
  })

  it('parseCookies splits name=value pairs', () => {
    expect(parseCookies('a=1; df_session=abc; b=x=y')).toEqual({ a: '1', df_session: 'abc', b: 'x=y' })
    expect(parseCookies(undefined)).toEqual({})
  })

  it('createTokenAuth without a token authenticates everything', () => {
    const auth = createTokenAuth(undefined)
    expect(auth.authRequired).toBe(false)
    expect(auth.isAuthenticated(undefined)).toBe(true)
  })

  it('createTokenAuth compares the cookie timing-safely', () => {
    const auth = createTokenAuth('secret')
    expect(auth.authRequired).toBe(true)
    expect(auth.isAuthenticated(undefined)).toBe(false)
    expect(auth.isAuthenticated(`${SESSION_COOKIE}=wrong`)).toBe(false)
    expect(auth.isAuthenticated(`${SESSION_COOKIE}=${computeSessionToken('secret')}`)).toBe(true)
    // A cookie of the right length but wrong content must not pass.
    expect(auth.isAuthenticated(`${SESSION_COOKIE}=${'0'.repeat(64)}`)).toBe(false)
  })

  it('cookie attributes carry HttpOnly, SameSite=Strict, Path and Max-Age', () => {
    const auth = createTokenAuth('secret')
    const attributes = auth.cookieAttributes({ encrypted: false })
    expect(attributes).toContain('HttpOnly')
    expect(attributes).toContain('SameSite=Strict')
    expect(attributes).toContain('Path=/')
    expect(attributes).toContain('Max-Age=31536000')
    expect(attributes).not.toContain('Secure')
  })

  it('cookie attributes add Secure behind TLS or a TLS proxy', () => {
    const auth = createTokenAuth('secret')
    expect(auth.cookieAttributes({ encrypted: true })).toContain('Secure')
    expect(auth.cookieAttributes({ encrypted: false, forwardedProto: 'https' })).toContain('Secure')
  })
})

describe('live server: token gate', () => {
  let root: string
  let cacheDir: string
  let staticDir: string
  let server: DarkframeServer
  let baseUrl: string

  beforeEach(async () => {
    root = makeTmpDir('pb-sec-root-')
    cacheDir = makeTmpDir('pb-sec-cache-')
    staticDir = makeTmpDir('pb-sec-static-')
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Darkframe</title>')
    fs.writeFileSync(path.join(root, 'photo.jpg'), Buffer.from('not-really-a-jpeg'))
    configureCacheRuntime({ getCacheRootDir: () => cacheDir })
    server = createDarkframeServer({ root, token: 'open-sesame', staticDir })
    const port = await server.listen(0, '127.0.0.1')
    baseUrl = `http://127.0.0.1:${port}`
  })

  afterEach(async () => {
    await server.close()
  })

  it('reports auth state without requiring a session', async () => {
    const response = await fetch(`${baseUrl}/api/auth/status`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ authRequired: true, authenticated: false })
  })

  it('401s /api/* and /media/* when unauthenticated, but still serves the SPA', async () => {
    const config = await fetch(`${baseUrl}/api/config`)
    expect(config.status).toBe(401)
    const media = await fetch(`${baseUrl}/media/original?path=/photo.jpg`)
    expect(media.status).toBe(401)
    const dirs = await fetch(`${baseUrl}/api/dirs?path=/`)
    expect(dirs.status).toBe(401)
    // The static SPA still loads so the unlock screen can render.
    const index = await fetch(`${baseUrl}/`)
    expect(index.status).toBe(200)
    expect(await index.text()).toContain('Darkframe')
  })

  it('login rejects a missing CSRF header and a wrong token', async () => {
    const noCsrf = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'open-sesame' }),
    })
    expect(noCsrf.status).toBe(403)

    const wrong = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Darkframe-Client': '1' },
      body: JSON.stringify({ token: 'wrong' }),
    })
    expect(wrong.status).toBe(401)
  })

  it('login issues the session cookie and unlocks the API', async () => {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Darkframe-Client': '1' },
      body: JSON.stringify({ token: 'open-sesame' }),
    })
    expect(login.status).toBe(200)
    const setCookie = login.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain(`${SESSION_COOKIE}=${computeSessionToken('open-sesame')}`)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).toContain('Path=/')
    expect(setCookie).toContain('Max-Age=31536000')
    expect(setCookie).not.toContain('Secure')

    const cookie = setCookie.split(';')[0]
    const status = await fetch(`${baseUrl}/api/auth/status`, { headers: { Cookie: cookie } })
    expect(await status.json()).toEqual({ authRequired: true, authenticated: true })

    const config = await fetch(`${baseUrl}/api/config`, { headers: { Cookie: cookie } })
    expect(config.status).toBe(200)
  })

  it('adds Secure when the request arrives over a TLS proxy', async () => {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Darkframe-Client': '1',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ token: 'open-sesame' }),
    })
    expect(login.headers.get('set-cookie')).toContain('Secure')
  })

  it('logout clears the session cookie', async () => {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Darkframe-Client': '1' },
      body: JSON.stringify({ token: 'open-sesame' }),
    })
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { 'X-Darkframe-Client': '1', Cookie: cookie },
    })
    expect(logout.status).toBe(200)
    const cleared = logout.headers.get('set-cookie') ?? ''
    expect(cleared).toContain(`${SESSION_COOKIE}=;`)
    expect(cleared).toContain('Max-Age=0')

    // Without the session cookie the gate is enforced again.
    const status = await fetch(`${baseUrl}/api/auth/status`)
    expect(await status.json()).toEqual({ authRequired: true, authenticated: false })
  })
})