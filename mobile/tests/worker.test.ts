import { describe, expect, it } from 'vitest'
import { buildFtsMatchQuery, tokenize } from '../worker/tokenizer'
import {
  constantTimeEqual,
  createSessionToken,
  verifyReaderRequest,
  verifySessionToken,
  verifySyncRequest,
} from '../worker/auth'
import worker from '../worker/index'
import type { Env } from '../worker/types'

function mockEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ASSETS: { fetch: async () => new Response('<html>SPA</html>', { status: 200 }) } as unknown as Fetcher,
    READER_PASSPHRASE: 'my-reader-pass',
    SYNC_API_KEY: 'my-sync-key',
    SESSION_SECRET: 'my-session-secret',
    ...overrides,
  }
}

describe('Mobile Worker tokenizer (ADR-0003)', () => {
  it('segments 2-char Chinese words and Latin prefix tokens cleanly', () => {
    const tokens = tokenize('AI工具与工作流 量化副业')
    expect(tokens).toContain('ai')
    expect(tokens).toContain('工具')
    expect(tokens).toContain('量化')
    expect(tokens).toContain('副业')
    // Query and index share identical segmentation (e.g. 工作流 -> 工作 + 流)
    for (const qTok of tokenize('工作流')) {
      expect(tokens).toContain(qTok)
    }
  })

  it('builds safe FTS5 MATCH query and strips dangerous operators', () => {
    const q = buildFtsMatchQuery('量化 "agent" OR (test*)')
    expect(q.tokens).toContain('量化')
    expect(q.matchExpr).toContain('"量化"')
    expect(q.matchExpr).toContain('"agent"*')
    expect(q.matchExpr).not.toContain('(')
    expect(q.matchExpr).not.toContain(')')
  })
})

describe('Mobile Worker dual-token auth (ADR-0002)', () => {
  it('verifies constantTimeEqual accurately', async () => {
    expect(await constantTimeEqual('abc123', 'abc123')).toBe(true)
    expect(await constantTimeEqual('abc123', 'abc124')).toBe(false)
    expect(await constantTimeEqual('', '')).toBe(false)
  })

  it('signs, verifies, refreshes, and expires reader session tokens', async () => {
    const env = mockEnv()
    const now = 1_700_000_000
    const token = await createSessionToken(env, now)
    expect(await verifySessionToken(token, env, now + 60)).toEqual({ valid: true, shouldRefresh: false })
    expect(await verifySessionToken(token, env, now + 60 * 60 * 24 * 10)).toEqual({ valid: true, shouldRefresh: true })
    expect(await verifySessionToken(token, env, now + 60 * 60 * 24 * 91)).toEqual({ valid: false, shouldRefresh: false })
    expect(await verifySessionToken(token + 'x', env, now + 60)).toEqual({ valid: false, shouldRefresh: false })
  })

  it('strictly isolates Reader Cookie from Sync API Key', async () => {
    const env = mockEnv()

    // Login with reader passphrase -> receives HttpOnly cookie
    const loginRes = await worker.fetch(
      new Request('https://mirror.example.workers.dev/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'my-reader-pass' }),
      }),
      env,
    )
    expect(loginRes.status).toBe(200)
    const setCookie = loginRes.headers.get('Set-Cookie') || ''
    expect(setCookie).toContain('xt_reader_session=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('Secure')

    const cookiePair = setCookie.split(';')[0]

    // Reader cookie authenticates reader routes
    const readerCheck = await verifyReaderRequest(
      new Request('https://mirror.example.workers.dev/api/bookmarks', { headers: { Cookie: cookiePair } }),
      env,
    )
    expect(readerCheck.ok).toBe(true)

    // Reader cookie CANNOT access /api/sync/*
    const syncWithCookie = await worker.fetch(
      new Request('https://mirror.example.workers.dev/api/sync/stats', {
        headers: { Cookie: cookiePair },
      }),
      env,
    )
    expect(syncWithCookie.status).toBe(401)

    // Sync API Key authenticates sync requests
    expect(
      await verifySyncRequest(
        new Request('https://mirror.example.workers.dev/api/sync/upsert', {
          headers: { Authorization: 'Bearer my-sync-key' },
        }),
        env,
      ),
    ).toBe(true)

    // Sync API Key CANNOT access reader routes without reader session cookie
    const readerWithSyncKey = await worker.fetch(
      new Request('https://mirror.example.workers.dev/api/bookmarks', {
        headers: { Authorization: 'Bearer my-sync-key' },
      }),
      env,
    )
    expect(readerWithSyncKey.status).toBe(401)
  })
})
