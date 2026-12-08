/**
 * Shared Cloud Mirror contract between desktop Chrome extension and Cloudflare Worker.
 * Pure TypeScript (no chrome.* or Dexie dependencies) so both runtimes share one truth.
 */
import type { MediaItem, Metrics, Post, PostStatus, PostTldr, QuotedPost, ThreadItem } from '@/shared/types'
import { postSource } from '@/shared/types'
import { tokenize } from '@/search/tokenizer'
import { extractEffectiveText, hasTldr, isXArticlePost, LONG_FORM_MIN_CHARS } from '@/db/tldr'

export const MIRROR_SCHEMA_VERSION = 1 as const
export const MIRROR_UPSERT_BATCH_SIZE = 150
export const MIRROR_DELETE_BATCH_SIZE = 200

export interface MirrorPostPayload {
  tweet_id: string
  sort_index: string
  user_id: string
  screen_name: string
  name: string
  avatar: string
  created_at: number
  saved_at: number
  text: string
  lang: string
  urls: string[]
  media: MediaItem[]
  quoted?: QuotedPost
  metrics: Metrics
  has_image: 0 | 1
  has_video: 0 | 1
  has_link: 0 | 1
  has_quote: 0 | 1
  has_article: 0 | 1
  article_title?: string
  folder: string
  tags: string[]
  status: PostStatus
  thread?: ThreadItem[]
  note?: string
  tldr?: PostTldr
  url: string
  /** Computed flags for fast D1 filtering */
  has_tldr: 0 | 1
  has_note: 0 | 1
  is_long_form: 0 | 1
  is_x_article: 0 | 1
  /** Pre-tokenized Intl.Segmenter('zh') text fed into D1 FTS5 (ADR-0003) */
  search_tokens: string
  updated_at: number
}

/**
 * Only active bookmark-sourced Hot Library posts belong in the Cloud Mirror.
 * Timeline scrapes, unbookmarked items, and Strike Ledger never upload (ADR-0002).
 */
export function isMirrorEligiblePost(post: Pick<Post, 'source' | 'status'>): boolean {
  return postSource(post) === 'bookmark' && post.status !== 'unbookmarked'
}

/** Build the pre-tokenized search string matching desktop MiniSearch fields (ADR-0003). */
export function buildMirrorSearchTokens(post: Pick<Post, 'article_title' | 'text' | 'name' | 'screen_name' | 'folder' | 'tags' | 'quoted' | 'note' | 'tldr' | 'thread' | 'urls'>): string {
  const raw = [
    post.article_title,
    post.text,
    post.name,
    post.screen_name,
    post.folder,
    ...(post.tags ?? []),
    post.quoted?.name,
    post.quoted?.screen_name,
    post.quoted?.article_title,
    post.quoted?.text,
    post.quoted?.article_text,
    post.note,
    post.tldr?.summary,
    ...(post.tldr?.points ?? []),
    ...(post.thread ?? []).map((t) => t.text),
    ...(post.urls ?? []),
  ]
    .filter(Boolean)
    .join('\n')
  const tokens = tokenize(raw)
  // Cap token payload length to keep D1 row sizes compact even on huge articles
  const dedupedOrCapped = tokens.length > 4000 ? tokens.slice(0, 4000) : tokens
  return dedupedOrCapped.join(' ')
}

export function toMirrorPayload(post: Post, now = Date.now()): MirrorPostPayload {
  const isXArticle = isXArticlePost(post)
  const effectiveLen = extractEffectiveText(post).length
  const isLongForm = isXArticle || effectiveLen >= LONG_FORM_MIN_CHARS || (post.tags ?? []).includes('长文章')
  const noteTrimmed = post.note?.trim() ?? ''
  return {
    tweet_id: post.tweet_id,
    sort_index: post.sort_index || '',
    user_id: post.user_id || '',
    screen_name: post.screen_name || '',
    name: post.name || '',
    avatar: post.avatar || '',
    created_at: post.created_at || 0,
    saved_at: post.saved_at || 0,
    text: post.text || '',
    lang: post.lang || '',
    urls: Array.isArray(post.urls) ? post.urls : [],
    media: Array.isArray(post.media) ? post.media : [],
    quoted: post.quoted,
    metrics: post.metrics ?? { replies: 0, retweets: 0, likes: 0, quotes: 0, bookmarks: 0, views: 0 },
    has_image: post.has_image ? 1 : 0,
    has_video: post.has_video ? 1 : 0,
    has_link: post.has_link ? 1 : 0,
    has_quote: post.has_quote ? 1 : 0,
    has_article: isXArticle ? 1 : 0,
    article_title: post.article_title,
    folder: post.folder || '',
    tags: Array.isArray(post.tags) ? post.tags : [],
    status: post.status || 'active',
    thread: post.thread,
    note: noteTrimmed || undefined,
    tldr: post.tldr,
    url: post.url || `https://x.com/${post.screen_name || 'i'}/status/${post.tweet_id}`,
    has_tldr: hasTldr(post) ? 1 : 0,
    has_note: noteTrimmed.length > 0 ? 1 : 0,
    is_long_form: isLongForm ? 1 : 0,
    is_x_article: isXArticle ? 1 : 0,
    search_tokens: buildMirrorSearchTokens(post),
    updated_at: now,
  }
}

export interface MirrorStatsResponse {
  ok: true
  count: number
  tldr_count: number
  note_count: number
  long_form_count: number
  x_article_count: number
  last_synced_at: number | null
}
