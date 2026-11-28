import type { Env } from './types'

const COOKIE_NAME = 'xt_reader_session'
const SESSION_TTL_SEC = 60 * 60 * 24 * 90 // 90 days
const REFRESH_AFTER_SEC = 60 * 60 * 24 * 7 // Auto-refresh cookie if older than 7 days

const encoder = new TextEncoder()

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null
  const buf = new ArrayBuffer(hex.length / 2)
  const out = new Uint8Array(buf)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

/** Constant-time equality over SHA-256 digests so lengths do not leak. */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ])
  const ba = new Uint8Array(ha)
  const bb = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i]
  return diff === 0
}

async function getSigningKey(env: Env): Promise<CryptoKey> {
  const secret = (env.SESSION_SECRET || env.READER_PASSPHRASE || '').trim()
  if (!secret) throw new Error('READER_PASSPHRASE is not configured')
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(`xt-session-v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

export async function createSessionToken(env: Env, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const payload = `v1.${nowSec}.${nowSec + SESSION_TTL_SEC}`
  const key = await getSigningKey(env)
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))
  return `${payload}.${toHex(sig)}`
}

export async function verifySessionToken(
  token: string,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ valid: boolean; shouldRefresh: boolean }> {
  const parts = token.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') return { valid: false, shouldRefresh: false }
  const issuedAt = Number(parts[1])
  const expiresAt = Number(parts[2])
  const sigBytes = fromHex(parts[3])
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || !sigBytes) {
    return { valid: false, shouldRefresh: false }
  }
  if (nowSec > expiresAt) return { valid: false, shouldRefresh: false }
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`
  try {
    const key = await getSigningKey(env)
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, encoder.encode(payload))
    if (!ok) return { valid: false, shouldRefresh: false }
    return { valid: true, shouldRefresh: nowSec - issuedAt > REFRESH_AFTER_SEC }
  } catch {
    return { valid: false, shouldRefresh: false }
  }
}

export function extractSessionCookie(request: Request): string {
  const header = request.headers.get('Cookie') || ''
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    if (k === COOKIE_NAME) return decodeURIComponent(part.slice(idx + 1).trim())
  }
  return ''
}

export function buildSessionCookieHeader(token: string, request: Request): string {
  const isHttps = new URL(request.url).protocol === 'https:'
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SEC}`,
  ]
  if (isHttps) attrs.push('Secure')
  return attrs.join('; ')
}

export function buildClearCookieHeader(request: Request): string {
  const isHttps = new URL(request.url).protocol === 'https:'
  const attrs = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (isHttps) attrs.push('Secure')
  return attrs.join('; ')
}

export async function verifyReaderRequest(
  request: Request,
  env: Env,
): Promise<{ ok: boolean; refreshedCookie?: string }> {
  const token = extractSessionCookie(request)
  if (!token) return { ok: false }
  const verified = await verifySessionToken(token, env)
  if (!verified.valid) return { ok: false }
  if (verified.shouldRefresh) {
    const nextToken = await createSessionToken(env)
    return { ok: true, refreshedCookie: buildSessionCookieHeader(nextToken, request) }
  }
  return { ok: true }
}

export async function verifySyncRequest(request: Request, env: Env): Promise<boolean> {
  const expected = (env.SYNC_API_KEY || '').trim()
  if (!expected) return false
  const header = request.headers.get('Authorization') || ''
  if (!header.startsWith('Bearer ')) return false
  const token = header.slice(7).trim()
  return constantTimeEqual(token, expected)
}
