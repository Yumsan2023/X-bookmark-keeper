/**
 * Lightweight localStorage cache for:
 * 1) Recently read articles (instant open + subway offline reading)
 * 2) Today's Daily Review items & reviewed progress
 * 3) Theme preference
 */
import type { BookmarkCardItem, MirrorPostPayload } from '../worker/types'

const RECENT_POSTS_KEY = 'xt_mobile_recent_posts_v1'
const DAILY_STATE_KEY = 'xt_mobile_daily_v1'
const THEME_KEY = 'xt_mobile_theme_v1'
const MAX_CACHED_POSTS = 35

interface CachedPostEntry {
  post: MirrorPostPayload
  cachedAt: number
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore storage quota errors */
  }
}

export function cachePostForOffline(post: MirrorPostPayload): void {
  const entries = readJson<CachedPostEntry[]>(RECENT_POSTS_KEY, [])
  const next = [
    { post, cachedAt: Date.now() },
    ...entries.filter((e) => e.post.tweet_id !== post.tweet_id),
  ].slice(0, MAX_CACHED_POSTS)
  writeJson(RECENT_POSTS_KEY, next)
}

export function getCachedPost(tweetId: string): MirrorPostPayload | null {
  const entries = readJson<CachedPostEntry[]>(RECENT_POSTS_KEY, [])
  return entries.find((e) => e.post.tweet_id === tweetId)?.post ?? null
}

export function listCachedPostIds(): Set<string> {
  const entries = readJson<CachedPostEntry[]>(RECENT_POSTS_KEY, [])
  return new Set(entries.map((e) => e.post.tweet_id))
}

export interface LocalDailyState {
  date: string
  seed: number
  reviewedIds: string[]
  items: BookmarkCardItem[]
}

export function loadLocalDailyState(date: string): LocalDailyState | null {
  const saved = readJson<LocalDailyState | null>(DAILY_STATE_KEY, null)
  if (!saved || saved.date !== date) return null
  return saved
}

export function saveLocalDailyState(state: LocalDailyState): void {
  writeJson(DAILY_STATE_KEY, state)
}

export type ThemePref = 'system' | 'dark' | 'light'

export function loadThemePref(): ThemePref {
  const v = localStorage.getItem(THEME_KEY)
  if (v === 'dark' || v === 'light' || v === 'system') return v
  return 'system'
}

export function saveThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(THEME_KEY, pref)
  } catch {
    /* ignore */
  }
}

export function resolveTheme(pref: ThemePref): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
