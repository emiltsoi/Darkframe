import crypto from 'node:crypto'
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'

// Private-network security for the headless server: IP allowlist, drive-by
// CSRF guard on every POST, and the optional stateless token gate. All three
// are pure functions over request data so they unit-test without a socket.

// ---------------------------------------------------------------------------
// IP allowlist
// ---------------------------------------------------------------------------

export const DEFAULT_ALLOW_CIDRS: readonly string[] = [
  '127.0.0.0/8',
  '::1/128',
  '192.168.0.0/16',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '100.64.0.0/10',
  'fd7a:115c:a1e0::/48',
]

interface Cidr {
  family: 4 | 6
  prefix: bigint
  mask: bigint
}

/**
 * Normalizes a socket address for matching: lowercases, strips the IPv4-mapped
 * IPv6 prefix (::ffff:) so ::ffff:192.168.1.5 matches the IPv4 CIDRs, strips
 * brackets, and drops any IPv6 zone index (%eth0).
 */
export function normalizeIp(ip: string): string {
  let value = ip.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1)
  }
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice('::ffff:'.length)
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
      value = mapped
    }
  }
  const zone = value.indexOf('%')
  if (zone >= 0) {
    value = value.slice(0, zone)
  }
  return value
}

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split('.')
  if (parts.length !== 4) {
    return null
  }
  let value = 0n
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null
    }
    const octet = Number(part)
    if (octet > 255) {
      return null
    }
    value = (value << 8n) | BigInt(octet)
  }
  return value
}

function ipv6ToBigInt(ip: string): bigint | null {
  let text = ip
  if (text.startsWith('[') && text.endsWith(']')) {
    text = text.slice(1, -1)
  }
  const doubleColon = text.indexOf('::')
  let headGroups: string[]
  let tailGroups: string[]
  if (doubleColon >= 0) {
    const left = text.slice(0, doubleColon)
    const right = text.slice(doubleColon + 2)
    headGroups = left.length > 0 ? left.split(':') : []
    tailGroups = right.length > 0 ? right.split(':') : []
  } else {
    headGroups = text.split(':')
    tailGroups = []
  }
  if (headGroups.length + tailGroups.length > 8) {
    return null
  }
  const groups = [...headGroups]
  if (doubleColon >= 0) {
    const fill = 8 - groups.length - tailGroups.length
    for (let index = 0; index < fill; index++) {
      groups.push('0')
    }
  }
  groups.push(...tailGroups)
  if (groups.length !== 8) {
    return null
  }
  let value = 0n
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null
    }
    value = (value << 16n) | BigInt(parseInt(group, 16))
  }
  return value
}

function parseCidr(cidr: string): Cidr | null {
  const separator = cidr.indexOf('/')
  if (separator < 0) {
    return null
  }
  const address = normalizeIp(cidr.slice(0, separator))
  const prefixText = cidr.slice(separator + 1).trim()
  if (!/^\d{1,3}$/.test(prefixText)) {
    return null
  }
  const prefix = Number(prefixText)
  const isV6 = address.includes(':')
  const bits = isV6 ? 128 : 32
  if (prefix > bits) {
    return null
  }
  const value = isV6 ? ipv6ToBigInt(address) : ipv4ToBigInt(address)
  if (value === null) {
    return null
  }
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix)
  return { family: isV6 ? 6 : 4, prefix: value & mask, mask }
}

export interface IpAllowlist {
  /** True when filtering is disabled (--allow-cidr any). */
  readonly disabled: boolean
  /** The parsed CIDR list in effect. */
  readonly cidrs: readonly string[]
  allows(ip: string | undefined | null): boolean
}

/**
 * Builds the IP allowlist. `spec` is the raw --allow-cidr value: undefined
 * keeps the defaults, 'any' disables filtering entirely, anything else is a
 * comma-separated CIDR list (invalid entries are ignored).
 */
export function createIpAllowlist(spec?: string): IpAllowlist {
  const trimmed = spec?.trim()
  if (trimmed !== undefined && trimmed.toLowerCase() === 'any') {
    return { disabled: true, cidrs: [], allows: () => true }
  }
  const sources = trimmed === undefined || trimmed.length === 0 ? DEFAULT_ALLOW_CIDRS : trimmed.split(',')
  const cidrs: Cidr[] = []
  const valid: string[] = []
  for (const source of sources) {
    const parsed = parseCidr(source.trim())
    if (parsed) {
      cidrs.push(parsed)
      valid.push(source.trim())
    }
  }
  return {
    disabled: false,
    cidrs: valid,
    allows(ip) {
      if (typeof ip !== 'string' || ip.length === 0) {
        return false
      }
      const normalized = normalizeIp(ip)
      if (normalized.length === 0) {
        return false
      }
      const isV6 = normalized.includes(':')
      const value = isV6 ? ipv6ToBigInt(normalized) : ipv4ToBigInt(normalized)
      if (value === null) {
        return false
      }
      const family = isV6 ? 6 : 4
      for (const cidr of cidrs) {
        if (cidr.family === family && (value & cidr.mask) === cidr.prefix) {
          return true
        }
      }
      return false
    },
  }
}

// ---------------------------------------------------------------------------
// CSRF guard
// ---------------------------------------------------------------------------

/**
 * Drive-by LAN protection for every POST: the request must carry
 * X-Darkframe-Client: 1 (cross-origin sites cannot attach custom headers
 * without a CORS preflight, and /api/* never sends permissive CORS), and when
 * an Origin header is present its host must match the request host.
 */
export function isCsrfSafe(headers: IncomingHttpHeaders): boolean {
  if (headers['x-darkframe-client'] !== '1') {
    return false
  }
  const origin = headers.origin
  if (origin !== undefined) {
    let host: string
    try {
      host = new URL(origin).host
    } catch {
      return false
    }
    if (host !== headers.host) {
      return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Token auth (stateless session cookie)
// ---------------------------------------------------------------------------

export const SESSION_COOKIE = 'df_session'
const SESSION_PEPPER = 'darkframe-session-v1'
const SESSION_MAX_AGE_SECONDS = 31536000 // 365 days (long-lived cookie: login once per device per year)

/** The cookie value for a token: HMAC-SHA256(token, pepper), stateless. */
export function computeSessionToken(token: string): string {
  return crypto.createHmac('sha256', token).update(SESSION_PEPPER).digest('hex')
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!header) {
    return cookies
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) {
      continue
    }
    const name = part.slice(0, separator).trim()
    if (name.length === 0) {
      continue
    }
    cookies[name] = part.slice(separator + 1).trim()
  }
  return cookies
}

function timingSafeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  // timingSafeEqual throws on length mismatch; a length check first is the
  // standard pattern and leaks nothing meaningful (both are fixed hex digests).
  if (left.length !== right.length) {
    return false
  }
  return crypto.timingSafeEqual(left, right)
}

export interface SessionCookieContext {
  /** True when the request socket is TLS-encrypted. */
  encrypted: boolean
  /** X-Forwarded-Proto value when a TLS-terminating proxy sits in front. */
  forwardedProto?: string
}

export interface TokenAuth {
  /** True when --token is configured and a gate is enforced. */
  readonly authRequired: boolean
  /** True when the cookie header carries a valid session (or no token is set). */
  isAuthenticated(cookieHeader: string | undefined): boolean
  /** Set-Cookie value granting a session. */
  sessionCookieValue(): string
  /** Cookie attributes, adding Secure behind TLS or a TLS-terminating proxy. */
  cookieAttributes(context: SessionCookieContext): string
  setSessionCookie(res: ServerResponse, context: SessionCookieContext): void
  clearSessionCookie(res: ServerResponse): void
}

export function createTokenAuth(token: string | undefined): TokenAuth {
  const expected = token !== undefined && token.length > 0 ? computeSessionToken(token) : null

  function cookieAttributes(context: SessionCookieContext): string {
    const secure = context.encrypted || context.forwardedProto === 'https'
    const attributes = [`HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age=${SESSION_MAX_AGE_SECONDS}`]
    if (secure) {
      attributes.push('Secure')
    }
    return attributes.join('; ')
  }

  return {
    authRequired: expected !== null,
    isAuthenticated(cookieHeader) {
      if (expected === null) {
        return true
      }
      const value = parseCookies(cookieHeader)[SESSION_COOKIE]
      if (typeof value !== 'string' || value.length === 0) {
        return false
      }
      return timingSafeEquals(value, expected)
    },
    sessionCookieValue() {
      return expected ?? ''
    },
    cookieAttributes,
    setSessionCookie(res, context) {
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${expected ?? ''}; ${cookieAttributes(context)}`)
    },
    clearSessionCookie(res) {
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`)
    },
  }
}