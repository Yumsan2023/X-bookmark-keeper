/** 本地存储的书签推文记录 */
export type PostStatus = 'active' | 'tweet_deleted' | 'unbookmarked'
/** bookmark = 书签库; timeline = UserTweets 抓取的公开发帖 */
export type PostSource = 'bookmark' | 'timeline'

export interface MediaItem {
  type: 'photo' | 'video' | 'animated_gif'
  /** 预览图 (photo 即原图 URL) */
  url: string
  /** 视频/GIF 最高码率 mp4 */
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
  /** 补全后保存的被引用 X 文章完整正文 */
  article_text?: string
  media?: MediaItem[]
}

export interface ThreadItem {
  tweet_id: string
  text: string
  created_at: number
  media: MediaItem[]
}

/** 结构化长文中文摘要（独立于用户手写 note，通过 Antigravity 离线补丁增量写入或抽屉手动编辑） */
export interface PostTldr {
  /** 一句话核心结论（中文，建议 ≤40 字） */
  summary: string
  /** 2–4 条关键要点（中文，每条建议 ≤50 字） */
  points: string[]
  /** 生成所用模型标识（如 gemini-3.8-flash-lite / flash / manual） */
  model: string
  /** 生成或更新时间（毫秒时间戳） */
  generated_at: number
  /** 生成时有效源文本的 FNV-1a 64-bit 十六进制指纹，用于检测原文补全变化 */
  source_hash: string
  /** 用户手动编辑后置 true（Locked TLDR），默认不被补丁覆盖 */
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

export interface Post {
  /** 主键 */
  tweet_id: string
  /** X 书签排序值 (补零到定长字符串, 越大越新加入书签) */
  sort_index: string
  user_id: string
  screen_name: string
  name: string
  avatar: string
  /** 毫秒时间戳 */
  created_at: number
  text: string
  lang: string
  urls: string[]
  media: MediaItem[]
  quoted?: QuotedPost
  metrics: Metrics
  /** 布尔索引一律存 0/1 (IndexedDB 不能索引 boolean) */
  has_image: 0 | 1
  has_video: 0 | 1
  has_link: 0 | 1
  has_quote: 0 | 1
  /**
   * Twitter Article / article-like attachment.
   * Optional for older records; classify falls back to URL heuristics when missing.
   */
  has_article?: 0 | 1
  /** X Article 标题（如有） */
  article_title?: string
  /** 最近一次拉取 X 文章全文（含引用文章全文）的时间戳 */
  article_fetched_at?: number
  /** 最近一次批量体检尝试补全的时间戳（用于续跑跳过已核验过的不可用帖） */
  article_checked_at?: number
  /** 文件夹名,空字符串=未归类 */
  folder: string
  tags: string[]
  status: PostStatus
  deleted_at?: number
  /** 同作者线程中的其余推文 */
  thread?: ThreadItem[]
  thread_fetched_at?: number
  note?: string
  /** 长文书签的中文结构化 TLDR（与用户手写 note 严格分离） */
  tldr?: PostTldr
  /** 首次入库时间 */
  saved_at: number
  /** 最近一次被同步看到的 run id (用于全量同步后检测被移除的书签) */
  sync_run: string
  url: string
  /**
   * 数据来源。缺省/旧数据视为 bookmark。
   * timeline 帖会放入文件夹 timeline:@handle, 与书签分区。
   */
  source?: PostSource
  /**
   * X accounts (screen names, lowercase) that bookmarked this post.
   * Empty/missing means unknown (synced before v0.5). Not used for strike ledger.
   */
  accounts?: string[]
}

export interface Folder {
  /** 本地主键 = 名称 */
  name: string
  /** X 端文件夹 id; 本地自建为空 */
  x_id?: string
  source: 'x' | 'local'
  created_at: number
}

// ---------------- 同步 ----------------
export type SyncMode = 'incremental' | 'full' | 'resume'
export type SyncPhase = 'idle' | 'bookmarks' | 'folders' | 'threads' | 'detect' | 'timeline' | 'done'
export type SyncStatus = 'idle' | 'running' | 'paused' | 'waiting' | 'error' | 'cancelled' | 'done'

export interface SyncProgress {
  status: SyncStatus
  phase: SyncPhase
  mode: SyncMode
  run_id: string
  started_at: number
  updated_at: number
  pages: number
  fetched: number
  added: number
  updated: number
  /** 断点续传游标 (书签) */
  cursor?: string
  /** 当前文件夹 */
  folder?: string
  /** 限流等待到的时间戳 */
  wait_until?: number
  error?: string
  error_code?: 'auth' | 'rate_limit' | 'network' | 'data' | 'timeout' | 'query_id'
  message?: string
  /** timeline 同步目标 handle (不含 @) */
  handle?: string
  /** timeline 同步目标 userId */
  user_id?: string
  /** 同步种类: 缺省/旧数据视为 bookmark */
  kind?: 'bookmark' | 'timeline'
  /** Bookmark sync: screen name that owns this run (lowercase, no @) */
  account?: string
  account_id?: string
}

export interface AuthInfo {
  token: string
  csrf: string
  uuid: string
  transaction_id: string
  captured_at: number
  /** From the twid cookie when the page request included it */
  user_id?: string
}

// ---------------- 设置 ----------------
export type Lang = 'zh' | 'en'
export type Theme = 'dark' | 'light'

export interface LlmConfig {
  /** OpenAI 兼容 base, 例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1 */
  endpoint: string
  /** 云端必填。本机 Ollama 可留空, 或填任意占位符 (请求里作为 Bearer)。 */
  apiKey: string
  model: string
  batchSize: number
  /** 每批之间的最小间隔 (ms) */
  intervalMs: number
  /** 旧版「建议新文件夹」。标签分类不再使用, 保留以免旧设置丢字段。 */
  allowNewFolders: boolean
  /**
   * 允许模型提出库里还没有的内容标签。缺省视为 true
   * (mergeSettings 会补上默认值)。
   */
  allowNewTags: boolean
}

export interface NotionDatabaseEntry {
  id: string
  name: string
}

export interface CloudMirrorConfig {
  /** 是否启用移动端云端镜像单向同步（ADR-0002） */
  enabled: boolean
  /** Cloudflare Worker 端点根地址，如 https://x-toolkit-mobile.xxx.workers.dev */
  endpoint: string
  /** 桌面写入专用 Sync API Key（仅存本机，备份默认不含） */
  syncApiKey: string
  /** 本地热库发生增量变动时自动防抖推送至云端镜像 */
  autoSync: boolean
}

export interface CloudMirrorState {
  status: 'idle' | 'syncing' | 'error'
  lastSyncedAt?: number
  remoteCount?: number
  pendingUpserts: number
  pendingDeletes: number
  progressDone?: number
  progressTotal?: number
  lastError?: string
}

export interface Settings {
  lang: Lang
  /** UI theme; default dark (X-style) */
  theme: Theme
  /**
   * Extension page text size in px. Snapped to UI_FONT_STEPS.
   * 14 is the original body size; the default is one step larger.
   */
  uiFontSize: number
  syncFolders: boolean
  detectDeleted: boolean
  fetchThreads: boolean
  /** 页间随机延迟(秒) */
  delayMinSec: number
  delayMaxSec: number
  pageSize: number
  /** 手动移动文件夹时是否同步到 X (best-effort, 未验证) */
  pushFolderMoveToX: boolean
  confirmBulkDelete: boolean
  /** 分批导出每批条数 (默认 1000) */
  exportBatchSize: number
  /** v2: 打开 x.com 自动识别当前账号并静默增量同步 */
  autoSyncOnXOpen: boolean
  /** v2: 同一账号自动增量同步的最小冷却分钟数 (默认 20 分钟) */
  autoSyncCooldownMin: number
  /** v2: 新同步书签自动补全 X 文章全文（含引用文章全文） */
  autoRepairArticles: boolean
  /** v2: X 端安全清理队列每日取消收藏上限 (默认 50) */
  cleanupDailyCap: number
  /** v2: Notion Integration Token (仅存本机, 备份默认不含) */
  notionToken: string
  /** v2: Notion 默认目标数据库 ID */
  notionDatabaseId: string
  /** v2.1: 可选多个 Notion 数据库列表，支持划词引用批注时自由选择目标库 */
  notionDatabases?: NotionDatabaseEntry[]
  /** v2.2: 移动阅读端云端镜像单向同步配置 */
  cloudMirror: CloudMirrorConfig
  llm: LlmConfig
}

export const DEFAULT_SETTINGS: Settings = {
  lang: 'zh',
  theme: 'dark',
  uiFontSize: 15,
  syncFolders: false,
  detectDeleted: true,
  fetchThreads: false,
  delayMinSec: 3,
  delayMaxSec: 8,
  pageSize: 100,
  pushFolderMoveToX: false,
  confirmBulkDelete: true,
  exportBatchSize: 1000,
  autoSyncOnXOpen: false,
  autoSyncCooldownMin: 20,
  autoRepairArticles: false,
  cleanupDailyCap: 50,
  notionToken: '',
  notionDatabaseId: '',
  notionDatabases: [],
  cloudMirror: {
    enabled: false,
    endpoint: '',
    syncApiKey: '',
    autoSync: true,
  },
  llm: {
    endpoint: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    batchSize: 20,
    intervalMs: 2000,
    allowNewFolders: false,
    allowNewTags: true,
  },
}

// ---------------- 消息 ----------------
export type BgRequest =
  | { type: 'sync/start'; mode: SyncMode; account?: string }
  | { type: 'sync/autoTrigger'; screenName?: string }
  | { type: 'sync/pause' }
  | { type: 'sync/resume'; account?: string }
  | { type: 'sync/cancel' }
  | { type: 'sync/status' }
  | { type: 'timeline/start'; handle: string }
  | { type: 'timeline/startSelf' }
  | { type: 'timeline/pause' }
  | { type: 'timeline/resume' }
  | { type: 'timeline/cancel' }
  | { type: 'timeline/status' }
  | { type: 'bookmarks/delete'; tweetIds: string[]; removeLocal: boolean }
  | { type: 'cleanup/run'; limit?: number; removeLocal?: boolean }
  | { type: 'repair/incomplete'; tweetIds: string[]; batchSize?: number; continuous?: boolean }
  | { type: 'repair/single'; tweetId: string }
  | { type: 'notion/push'; tweetIds: string[] }
  | { type: 'notion/listDatabases'; token?: string }
  | {
      type: 'notion/pushQuote'
      tweetId: string
      databaseId: string
      quoteText: string
      annotation: string
      includeFullPost: boolean
      saveLocalNote: boolean
    }
  | { type: 'folder/push'; tweetIds: string[]; folder: string }
  | { type: 'threads/fetch'; tweetIds: string[] }
  | { type: 'auth/status' }
  | { type: 'queryids/refresh' }
  | { type: 'queryids/get' }
  | { type: 'ui/openLibrary' }
  | { type: 'account/current' }
  | { type: 'foryou/buildProfile' }
  | { type: 'foryou/cancelProfile' }
  | { type: 'foryou/status' }
  | { type: 'foryou/validate' }
  | { type: 'foryou/cancelValidate' }
  | { type: 'foryou/decisions' }
  | { type: 'foryou/applyValidation'; validationId: string }
  | { type: 'cloud/status' }
  | { type: 'cloud/test'; endpoint?: string; syncApiKey?: string }
  | { type: 'cloud/syncNow' }
  | { type: 'cloud/fullSync' }

export interface BgResponse<T = unknown> {
  ok: boolean
  data?: T
  error?: string
}

export const STORAGE_KEYS = {
  auth: 'bk_auth',
  settings: 'bk_settings',
  progress: 'bk_sync_progress',
  timelineProgress: 'bk_timeline_progress',
  queryIds: 'bk_query_ids',
  dbVersion: 'bk_db_version',
  printIds: 'bk_print_ids',
  rate: 'bk_rate_limit',
  task: 'bk_task',
  /** For You 画像构建 / 验证 Job 的进度（设计 §4.3） */
  foryouProgress: 'bk_foryou_progress',
  /** Last successful full bookmark sync report meta */
  lastFullSync: 'bk_last_full_sync',
  /** Library table visible columns (LibraryColumnId[]) */
  libraryColumns: 'bk_library_columns',
  /** screen_name → { user_id?, last_seen_at } for bookmark accounts. Not strike data. */
  accounts: 'bk_accounts',
  /** Last handle the user confirmed for bookmark stamps (lowercase, no @). */
  stampAccount: 'bk_stamp_account',
  /** v2: per-account last auto-sync timestamp (ms) */
  autoSyncLast: 'bk_auto_sync_last',
  /** v2: per-day X cleanup execution counter */
  cleanupDaily: 'bk_cleanup_daily',
  /** v2: Daily Review state { day, ids, reviewedIds } */
  dailyReview: 'bk_daily_review',
  /** v2.2: Cloud Mirror sync state & pending retry queue */
  cloudMirrorState: 'bk_cloud_mirror_state',
  cloudMirrorQueue: 'bk_cloud_mirror_queue',
} as const

/** v2: X 端安全清理队列行（仅分类标记，须用户手动触发限速执行） */
export type CleanupItemStatus = 'pending' | 'done' | 'failed' | 'skipped'

export interface CleanupQueueRow {
  tweet_id: string
  /** 小写收藏账号 handle 或 __unknown__ */
  account: string
  accounts: string[]
  screen_name: string
  url: string
  text_preview: string
  reason: string
  status: CleanupItemStatus
  added_at: number
  executed_at?: number
  error?: string
}

/** v2: 冷库/已清理墓碑 ID（轻量集合，防止增量同步把已瘦身移出热库的旧书签重新拉回热库） */
export interface ColdTombstoneRow {
  tweet_id: string
  archived_at: number
}

/** 时间线帖子的本地文件夹前缀, 形如 timeline:@alice */
export const TIMELINE_FOLDER_PREFIX = 'timeline:@'

export function timelineFolder(handle: string): string {
  return `${TIMELINE_FOLDER_PREFIX}${handle.replace(/^@/, '').toLowerCase()}`
}

export function postSource(p: { source?: PostSource }): PostSource {
  return p.source === 'timeline' ? 'timeline' : 'bookmark'
}

/** 后台批量任务 (取消书签 / 推送文件夹 / 抓线程 / 清理队列 / 残缺补全 / Notion 推送) 的进度 */
export interface TaskProgress {
  id: string
  kind: 'delete' | 'folder' | 'threads' | 'foryou-bookmark' | 'cleanup' | 'repair' | 'notion' | 'xaction' | 'brief'
  status: 'running' | 'done' | 'error' | 'cancelled'
  total: number
  done: number
  failed: number
  error?: string
  updated_at: number
  /** Bookmark deletes skipped because another account owns them */
  skipped?: number
  account?: string
  /** Batch metadata for continuous auto-batched tasks (e.g. repair) */
  batchIndex?: number
  batchCount?: number
  batchSize?: number
  /** Optional human-readable live note (e.g. batch cooldown or 429 backoff) */
  message?: string
}

/** Persisted after a successful full bookmark sync (for the sync report UI) */
export interface LastFullSyncMeta {
  at: number
  /** Bookmarks processed/fetched in that run */
  syncedInRun: number
  run_id: string
  mode: SyncMode
  /** UI should open the report once (cleared after shown) */
  pendingReport?: boolean
}

/** Library table column visibility prefs (v0.4+) */
export type LibraryColumnId =
  | 'index'
  | 'user'
  | 'folder'
  | 'post'
  | 'media'
  | 'views'
  | 'reposts'
  | 'favorites'
  | 'replies'
  | 'created_at'

export const DEFAULT_LIBRARY_COLUMNS: LibraryColumnId[] = [
  'index',
  'user',
  'folder',
  'post',
  'media',
  'views',
  'reposts',
  'favorites',
  'replies',
  'created_at',
]
