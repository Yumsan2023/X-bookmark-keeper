import type { BookmarkCardItem, FacetsResponse, MirrorPostPayload } from '../worker/types'

export type FilterKind = 'all' | 'tldr' | 'long' | 'x_article' | 'note' | 'media'
export type LayerKind = 'all' | 'hot' | 'cold'
export type SortKind = 'saved_desc' | 'created_desc' | 'views_desc' | 'likes_desc' | 'bookmarks_desc'

export interface ListResponse {
  items: BookmarkCardItem[]
  total: number
  highlight_terms: string[]
  has_more: boolean
}

export interface DailyReviewResponse {
  date: string
  seed: number
  items: BookmarkCardItem[]
}

export class UnauthorizedError extends Error {
  constructor() {
    super('Unauthorized')
    this.name = 'UnauthorizedError'
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  })
  if (res.status === 401) throw new UnauthorizedError()
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`)
  }
  return data
}

export async function checkAuth(): Promise<boolean> {
  const res = await apiFetch<{ authenticated: boolean }>('/api/auth/me')
  return !!res.authenticated
}

export async function loginWithPassphrase(passphrase: string): Promise<void> {
  await apiFetch<{ ok: boolean }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  })
}

export async function logoutReader(): Promise<void> {
  await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
}

export async function fetchFacets(): Promise<FacetsResponse> {
  return apiFetch<FacetsResponse>('/api/facets')
}

export async function fetchBookmarks(params: {
  q?: string
  folder?: string
  tag?: string
  layer?: LayerKind
  filter?: FilterKind
  sort?: SortKind
  since?: number
  until?: number
  limit?: number
  offset?: number
}): Promise<ListResponse> {
  const sp = new URLSearchParams()
  if (params.q?.trim()) sp.set('q', params.q.trim())
  if (params.folder) sp.set('folder', params.folder)
  if (params.tag) sp.set('tag', params.tag)
  if (params.layer && params.layer !== 'all') sp.set('layer', params.layer)
  if (params.filter && params.filter !== 'all') sp.set('filter', params.filter)
  if (params.sort) sp.set('sort', params.sort)
  if (params.since && Number.isFinite(params.since)) sp.set('since', String(Math.floor(params.since)))
  if (params.until && Number.isFinite(params.until)) sp.set('until', String(Math.floor(params.until)))
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  return apiFetch<ListResponse>(`/api/bookmarks?${sp.toString()}`)
}

export async function fetchBookmarkDetail(tweetId: string): Promise<MirrorPostPayload> {
  const res = await apiFetch<{ post: MirrorPostPayload }>(`/api/bookmarks/${encodeURIComponent(tweetId)}`)
  return res.post
}

export async function fetchDailyReview(date: string, seed = 0, limit = 8): Promise<DailyReviewResponse> {
  const sp = new URLSearchParams({ date, seed: String(seed), limit: String(limit) })
  return apiFetch<DailyReviewResponse>(`/api/daily-review?${sp.toString()}`)
}
