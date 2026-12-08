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
import { getDailyReview, getFacets, listBookmarks, upsertMirrorBatch } from '../worker/db'
import type { Env, MirrorPostPayload } from '../worker/types'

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

function makeSamplePost(overrides: Partial<MirrorPostPayload> = {}): MirrorPostPayload {
  return {
    tweet_id: '100',
    sort_index: '100',
    library_layer: 'hot',
    user_id: 'u1',
    screen_name: 'alice',
    name: 'Alice',
    avatar: '',
    created_at: 1_700_000_000_000,
    saved_at: 1_700_000_100_000,
    text: 'Sample bookmark text',
    lang: 'zh',
    urls: [],
    media: [],
    metrics: { replies: 0, retweets: 0, likes: 10, quotes: 0, bookmarks: 50, views: 1000 },
    has_image: 0,
    has_video: 0,
    has_link: 0,
    has_quote: 0,
    has_article: 0,
    folder: 'AI与工具',
    tags: ['AI'],
    status: 'active',
    url: 'https://x.com/alice/status/100',
    has_tldr: 0,
    has_note: 0,
    is_long_form: 0,
    is_x_article: 0,
    search_tokens: 'sample bookmark',
    updated_at: 1_700_000_100_000,
    ...overrides,
  }
}

describe('Layered Full-Library Cloud Mirror DB contracts (ADR-0004)', () => {
  it('protects existing hot records from being overwritten or downgraded by cold upserts', async () => {
    const executedSql: { sql: string; args: unknown[] }[] = []
    const mockDb = {
      prepare(sql: string) {
        return {
          sql,
          args: [] as unknown[],
          bind(...args: unknown[]) {
            return {
              sql,
              args,
              async all() {
                if (sql.includes('SELECT tweet_id, library_layer FROM bookmarks WHERE tweet_id IN')) {
                  return { results: [{ tweet_id: 'hot-1', library_layer: 'hot' }] }
                }
                return { results: [] }
              },
              async first() {
                return null
              },
            }
          },
        }
      },
      async batch(stmts: { sql: string; args: unknown[] }[]) {
        executedSql.push(...stmts)
        return []
      },
    } as unknown as D1Database

    const res = await upsertMirrorBatch(mockDb, [
      makeSamplePost({ tweet_id: 'hot-1', library_layer: 'cold', note: '' }),
      makeSamplePost({ tweet_id: 'cold-2', library_layer: 'cold', metrics: { replies: 0, retweets: 0, likes: 5, quotes: 0, bookmarks: 999, views: 5000 } }),
    ])

    expect(res).toEqual({ upserted: 1, skipped: 1 })
    const insertStmts = executedSql.filter((s) => s.sql.includes('INSERT INTO bookmarks ('))
    expect(insertStmts).toHaveLength(1)
    expect(insertStmts[0].args[0]).toBe('cold-2')
    expect(insertStmts[0].args[2]).toBe('cold')
    // New inserts skip DELETE FROM bookmarks_fts to avoid FTS5 full-table scans
    expect(executedSql.some((s) => s.sql.includes('DELETE FROM bookmarks_fts'))).toBe(false)
    expect(executedSql.some((s) => s.sql.includes("DELETE FROM sync_meta WHERE key = 'facets_cache'"))).toBe(true)
  })

  it('builds SQL with bookmarks_count DESC sort, layer filter, and created_at time window', async () => {
    const queries: { sql: string; args: unknown[] }[] = []
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                queries.push({ sql, args })
                return { cnt: 1 }
              },
              async all() {
                queries.push({ sql, args })
                return {
                  results: [
                    {
                      tweet_id: 'cold-top',
                      sort_index: '50',
                      library_layer: 'cold',
                      screen_name: 'bob',
                      name: 'Bob',
                      avatar: '',
                      created_at: 1_700_000_000_000,
                      saved_at: 1_700_000_100_000,
                      folder: '投资理财',
                      article_title: '',
                      text: 'High bookmarks post',
                      tldr_summary: '',
                      note: '',
                      url: 'https://x.com/bob/status/cold-top',
                      likes: 200,
                      bookmarks_count: 1500,
                      views: 50000,
                      has_image: 0,
                      has_video: 0,
                      has_quote: 0,
                      has_tldr: 0,
                      has_note: 0,
                      is_long_form: 0,
                      is_x_article: 0,
                      tags_json: '[]',
                      preview_media_json: '[]',
                    },
                  ],
                }
              },
            }
          },
        }
      },
    } as unknown as D1Database

    const res = await listBookmarks(mockDb, {
      layer: 'cold',
      sort: 'bookmarks_desc',
      since: 1_699_000_000_000,
      limit: 25,
      offset: 0,
    })

    expect(res.total).toBe(1)
    expect(res.items[0].library_layer).toBe('cold')
    expect(res.items[0].bookmarks_count).toBe(1500)
    const dataQuery = queries.find((q) => q.sql.includes('ORDER BY'))
    expect(dataQuery?.sql).toContain('b.library_layer = ?')
    expect(dataQuery?.sql).toContain('b.created_at >= ?')
    expect(dataQuery?.sql).toContain('ORDER BY b.bookmarks_count DESC, b.sort_index DESC')
    expect(dataQuery?.args).toContain('cold')
    expect(dataQuery?.args).toContain(1_699_000_000_000)
  })

  it('returns hot_count and cold_count in getFacets and scopes getDailyReview to hot layer', async () => {
    const dailyQueries: string[] = []
    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first() {
                dailyQueries.push(sql)
                return {
                  tweet_id: 'hot-1',
                  sort_index: '1',
                  library_layer: 'hot',
                  screen_name: 'alice',
                  name: 'Alice',
                  avatar: '',
                  created_at: 1_700_000_000_000,
                  saved_at: 1_700_000_000_000,
                  folder: 'AI',
                  article_title: '',
                  text: 'Hot post',
                  tldr_summary: 'Summary',
                  note: '',
                  url: 'https://x.com/alice/status/hot-1',
                  likes: 500,
                  bookmarks_count: 300,
                  views: 10000,
                  has_image: 0,
                  has_video: 0,
                  has_quote: 0,
                  has_tldr: 1,
                  has_note: 0,
                  is_long_form: 1,
                  is_x_article: 0,
                  tags_json: '[]',
                  preview_media_json: '[]',
                }
              },
            }
          },
          async first() {
            dailyQueries.push(sql)
            if (sql.includes('hot_count')) {
              return {
                total: 60510,
                hot_count: 19535,
                cold_count: 40975,
                tldr_count: 1200,
                note_count: 45,
                long_form_count: 3000,
                x_article_count: 200,
                media_count: 15000,
              }
            }
            if (sql.includes('sync_meta')) return { value: '1700000000000' }
            return { cnt: 10 }
          },
          async all() {
            return { results: [] }
          },
        }
      },
    } as unknown as D1Database

    const facets = await getFacets(mockDb)
    expect(facets.total).toBe(60510)
    expect(facets.hot_count).toBe(19535)
    expect(facets.cold_count).toBe(40975)

    const daily = await getDailyReview(mockDb, '2026-12-02', 0, 3)
    expect(daily.length).toBeGreaterThan(0)
    expect(daily[0].library_layer).toBe('hot')
    expect(dailyQueries.some((q) => q.includes("WHERE library_layer = 'hot'"))).toBe(true)
  })
})
