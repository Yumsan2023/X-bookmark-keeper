import {
  buildClearCookieHeader,
  buildSessionCookieHeader,
  constantTimeEqual,
  createSessionToken,
  verifyReaderRequest,
  verifySyncRequest,
} from './auth'
import {
  deleteMirrorBatch,
  getBookmarkDetail,
  getDailyReview,
  getFacets,
  listBookmarks,
  upsertMirrorBatch,
  type ListBookmarksParams,
} from './db'
import type { Env, MirrorPostPayload } from './types'

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  })
}

const SYNC_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname

  // CORS preflight for desktop extension / seed script sync endpoints
  if (request.method === 'OPTIONS' && path.startsWith('/api/sync/')) {
    return new Response(null, { status: 204, headers: SYNC_CORS_HEADERS })
  }

  // Health check (no private data)
  if (path === '/api/health' && request.method === 'GET') {
    return jsonResponse({ ok: true, service: 'x-toolkit-mobile' })
  }

  // ---------------- Reader Auth ----------------
  if (path === '/api/auth/me' && request.method === 'GET') {
    const auth = await verifyReaderRequest(request, env)
    const headers: Record<string, string> = {}
    if (auth.refreshedCookie) headers['Set-Cookie'] = auth.refreshedCookie
    return jsonResponse({ authenticated: auth.ok }, 200, headers)
  }

  if (path === '/api/auth/login' && request.method === 'POST') {
    const expected = (env.READER_PASSPHRASE || '').trim()
    if (!expected) {
      return jsonResponse({ ok: false, error: '服务端尚未配置 READER_PASSPHRASE' }, 503)
    }
    let body: { passphrase?: string } = {}
    try {
      body = (await request.json()) as { passphrase?: string }
    } catch {
      return jsonResponse({ ok: false, error: '请求格式错误' }, 400)
    }
    const candidate = String(body.passphrase || '')
    const matched = await constantTimeEqual(candidate, expected)
    if (!matched) {
      await new Promise((r) => setTimeout(r, 350))
      return jsonResponse({ ok: false, error: '口令不正确' }, 401)
    }
    const token = await createSessionToken(env)
    return jsonResponse({ ok: true }, 200, {
      'Set-Cookie': buildSessionCookieHeader(token, request),
    })
  }

  if (path === '/api/auth/logout' && request.method === 'POST') {
    return jsonResponse({ ok: true }, 200, {
      'Set-Cookie': buildClearCookieHeader(request),
    })
  }

  // ---------------- Sync API (Desktop Extension & Seed Script Only) ----------------
  if (path.startsWith('/api/sync/')) {
    const ok = await verifySyncRequest(request, env)
    if (!ok) {
      return jsonResponse({ ok: false, error: 'Unauthorized Sync API Key' }, 401, SYNC_CORS_HEADERS)
    }

    if (path === '/api/sync/stats' && request.method === 'GET') {
      const facets = await getFacets(env.DB)
      return jsonResponse(
        {
          ok: true,
          count: facets.total,
          hot_count: facets.hot_count,
          cold_count: facets.cold_count,
          tldr_count: facets.tldr_count,
          note_count: facets.note_count,
          long_form_count: facets.long_form_count,
          x_article_count: facets.x_article_count,
          last_synced_at: facets.last_synced_at,
        },
        200,
        SYNC_CORS_HEADERS,
      )
    }

    if (path === '/api/sync/upsert' && request.method === 'POST') {
      let body: { posts?: MirrorPostPayload[] } = {}
      try {
        body = (await request.json()) as { posts?: MirrorPostPayload[] }
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, SYNC_CORS_HEADERS)
      }
      if (!Array.isArray(body.posts)) {
        return jsonResponse({ ok: false, error: 'Missing posts array' }, 400, SYNC_CORS_HEADERS)
      }
      const res = await upsertMirrorBatch(env.DB, body.posts)
      return jsonResponse({ ok: true, ...res }, 200, SYNC_CORS_HEADERS)
    }

    if (path === '/api/sync/delete' && request.method === 'POST') {
      let body: { tweet_ids?: string[] } = {}
      try {
        body = (await request.json()) as { tweet_ids?: string[] }
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, SYNC_CORS_HEADERS)
      }
      if (!Array.isArray(body.tweet_ids)) {
        return jsonResponse({ ok: false, error: 'Missing tweet_ids array' }, 400, SYNC_CORS_HEADERS)
      }
      const res = await deleteMirrorBatch(env.DB, body.tweet_ids)
      return jsonResponse({ ok: true, ...res }, 200, SYNC_CORS_HEADERS)
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404, SYNC_CORS_HEADERS)
  }

  // ---------------- Reader API (Requires Valid Session Cookie) ----------------
  const auth = await verifyReaderRequest(request, env)
  if (!auth.ok) {
    return jsonResponse({ ok: false, error: '请先登录阅读端' }, 401)
  }
  const extraHeaders: Record<string, string> = {}
  if (auth.refreshedCookie) extraHeaders['Set-Cookie'] = auth.refreshedCookie

  if (path === '/api/facets' && request.method === 'GET') {
    const facets = await getFacets(env.DB)
    return jsonResponse(facets, 200, extraHeaders)
  }

  if (path === '/api/bookmarks' && request.method === 'GET') {
    const sp = url.searchParams
    const layerRaw = sp.get('layer')
    const layer: ListBookmarksParams['layer'] =
      layerRaw === 'hot' || layerRaw === 'cold' ? layerRaw : 'all'
    const filter = sp.get('filter') as ListBookmarksParams['filter']
    const sort = sp.get('sort') as ListBookmarksParams['sort']
    const sinceRaw = sp.get('since')
    const untilRaw = sp.get('until')
    const data = await listBookmarks(env.DB, {
      q: sp.get('q') || undefined,
      folder: sp.get('folder') || undefined,
      tag: sp.get('tag') || undefined,
      layer,
      filter: filter || 'all',
      sort: sort || 'saved_desc',
      since: sinceRaw ? Number(sinceRaw) : undefined,
      until: untilRaw ? Number(untilRaw) : undefined,
      limit: sp.get('limit') ? Number(sp.get('limit')) : 25,
      offset: sp.get('offset') ? Number(sp.get('offset')) : 0,
    })
    return jsonResponse(data, 200, extraHeaders)
  }

  if (path.startsWith('/api/bookmarks/') && request.method === 'GET') {
    const tweetId = decodeURIComponent(path.slice('/api/bookmarks/'.length)).trim()
    if (!tweetId || tweetId.includes('/')) {
      return jsonResponse({ ok: false, error: 'Invalid tweet_id' }, 400, extraHeaders)
    }
    const post = await getBookmarkDetail(env.DB, tweetId)
    if (!post) return jsonResponse({ ok: false, error: '书签不存在' }, 404, extraHeaders)
    return jsonResponse({ post }, 200, extraHeaders)
  }

  if (path === '/api/daily-review' && request.method === 'GET') {
    const sp = url.searchParams
    const today = new Date().toISOString().slice(0, 10)
    const dateKey = (sp.get('date') || today).slice(0, 10)
    const seed = Number(sp.get('seed') || 0) || 0
    const limit = Number(sp.get('limit') || 8) || 8
    const items = await getDailyReview(env.DB, dateKey, seed, limit)
    return jsonResponse({ date: dateKey, seed, items }, 200, extraHeaders)
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404, extraHeaders)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url)
      } catch (err) {
        console.error('[x-toolkit-mobile] API error:', err)
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'Internal server error' },
          500,
        )
      }
    }
    return env.ASSETS.fetch(request)
  },
}
