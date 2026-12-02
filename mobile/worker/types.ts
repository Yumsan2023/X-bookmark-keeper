export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  /** Passphrase for Mobile Reader login (set via `wrangler secret put READER_PASSPHRASE`) */
  READER_PASSPHRASE: string
  /** Independent Bearer API key for desktop Chrome extension writes (`wrangler secret put SYNC_API_KEY`) */
  SYNC_API_KEY: string
  /** HMAC secret for signing session cookies (`wrangler secret put SESSION_SECRET`) */
  SESSION_SECRET?: string
}

export interface MediaItem {
  type: 'photo' | 'video' | 'animated_gif'
  url: string
  video_url?: string
  duration_ms?: number
  width?: number
  height?: number
  alt?: string
}

export interface QuotedPost {
  tweet_id: string
  screen_name: string
  name: string
  text: string
  article_id?: string
  article_title?: string
  article_preview?: string
  article_text?: string
  media?: MediaItem[]
}

export interface ThreadItem {
  tweet_id: string
  text: string
  created_at: number
  media: MediaItem[]
}

export interface PostTldr {
  summary: string
  points: string[]
  model: string
  generated_at: number
  source_hash: string
  edited_by_user?: boolean
}

export interface Metrics {
  replies: number
  retweets: number
  likes: number
  quotes: number
  bookmarks: number
  views: number
}

export type LibraryLayer = 'hot' | 'cold'

export interface MirrorPostPayload {
  tweet_id: string
  sort_index: string
  library_layer?: LibraryLayer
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
  status: 'active' | 'tweet_deleted' | 'unbookmarked'
  thread?: ThreadItem[]
  note?: string
  tldr?: PostTldr
  url: string
  has_tldr: 0 | 1
  has_note: 0 | 1
  is_long_form: 0 | 1
  is_x_article: 0 | 1
  search_tokens: string
  updated_at: number
}

export interface BookmarkCardItem {
  tweet_id: string
  sort_index: string
  library_layer: LibraryLayer
  screen_name: string
  name: string
  avatar: string
  created_at: number
  saved_at: number
  folder: string
  article_title: string
  text_preview: string
  tldr_summary: string
  note_preview: string
  url: string
  likes: number
  bookmarks_count: number
  views: number
  has_image: boolean
  has_video: boolean
  has_quote: boolean
  has_tldr: boolean
  has_note: boolean
  is_long_form: boolean
  is_x_article: boolean
  tags: string[]
  preview_media: MediaItem[]
}

export interface FacetsResponse {
  total: number
  hot_count: number
  cold_count: number
  tldr_count: number
  note_count: number
  long_form_count: number
  x_article_count: number
  media_count: number
  last_synced_at: number | null
  folders: { name: string; count: number }[]
  tags: { tag: string; count: number }[]
}
