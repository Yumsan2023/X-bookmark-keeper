import type { ParsedPost } from '@/api/parser'

/**
 * 「刷推助手」共享类型（需求定稿 v3）。
 * 存储全部在 chrome.storage.local，不新增 Dexie 表、不升 Dexie 版本。
 */

/** 五类垃圾（广告单独处理，不记账）。 */
export type JunkCategory = 'marketing' | 'clickbait' | 'vague' | 'reply_spam'
export const JUNK_CATEGORIES: JunkCategory[] = ['marketing', 'clickbait', 'vague', 'reply_spam']

export const JUNK_LABELS: Record<JunkCategory | 'ad' | 'blocked' | 'community' | 'account', string> = {
  marketing: '营销引流',
  clickbait: '标题党 / 引战',
  vague: '故弄玄虚',
  reply_spam: '垃圾回复',
  ad: '广告',
  blocked: '屏蔽词',
  community: '社区黑名单',
  account: '已折叠账号',
}

export interface ModelSettings {
  /** LM Studio OpenAI 兼容端点，只接受本机地址 */
  endpoint: string
  embedModel: string
  llmModel: string
}

export interface AssistantSettings {
  model: ModelSettings
  copilot: {
    enabled: boolean
    /** ≥ 该分数：好帖左侧色条 */
    highlightThreshold: number
    /** ≤ 该分数：For You 中折叠为噪音 */
    foldThreshold: number
  }
  noise: {
    enabled: boolean
    /** 本地 LLM 自动判别五类 */
    llmEnabled: boolean
    /** LLM 置信度低于此值不处理 */
    minConfidence: number
    /** 同一账号累计 N 次后整号折叠 */
    strikeThreshold: number
    hideAds: boolean
    /** 详情页评论区也生效 */
    replies: boolean
  }
  /** 屏蔽词（副驾与降噪共用） */
  blockWords: string[]
  /** 屏蔽作者（小写 handle，无 @） */
  blockAuthors: string[]
  autopilot: {
    /** 挂机时 ≥ 该分数自动收藏到 X */
    bookmarkThreshold: number
    dailyCap: number
    minGapMs: number
    maxItems: number
    maxMinutes: number
    folder: string
  }
  community: {
    enabled: boolean
    urls: string[]
  }
}

export interface LedgerEntry {
  handle: string
  counts: Partial<Record<JunkCategory, number>>
  total: number
  /** 最近记账的推文（去重与「误判」撤销用，最多 30 条） */
  marks: { tweetId: string; category: JunkCategory; source: 'manual' | 'ai'; at: number }[]
  lastAt: number
  lastSample: string
  lastCategory: JunkCategory
  /** 被用户点「误判」的次数；≥2 后 AI 不再自动标记 */
  corrections: number
  aiExempt: boolean
  xAction?: 'muted' | 'blocked'
  xActionAt?: number
}

export interface AssistantState {
  version: 1
  ledger: Record<string, LedgerEntry>
  autopilot: { day: string; bookmarked: number }
}

export interface BriefItem {
  tweetId: string
  handle: string
  name: string
  text: string
  url: string
  score: number
  reason: string
  summary: string
  /** 最接近的书签领域（收藏时自动归入该文件夹） */
  domain?: string
  status: 'new' | 'bookmarked' | 'dismissed'
  /** 收藏到 X 后写入书签库用的完整解析结果 */
  post?: ParsedPost
}

export interface Brief {
  id: string
  at: number
  scanned: number
  items: BriefItem[]
  error?: string
}

/** 内容脚本发给后台的单条推文 */
export interface TimelineItem {
  tweetId: string
  handle: string
  text: string
  quotedText?: string
  likes?: number | null
  surface: 'foryou' | 'following' | 'reply'
  isAd?: boolean
}

export type FoldReason = JunkCategory | 'ad' | 'blocked' | 'community' | 'account' | 'noise'

export interface Verdict {
  tweetId: string
  /** good=色条；fold=折叠；hide=直接隐藏（广告）；none=不处理 */
  action: 'good' | 'fold' | 'hide' | 'none'
  reason?: FoldReason
  /** 好帖原因 / 折叠说明 */
  detail?: string
  score?: number
  /** 还需要本地 LLM 判别 */
  needsJudge?: boolean
}
