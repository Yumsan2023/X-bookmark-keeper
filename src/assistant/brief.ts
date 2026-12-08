/**
 * AI 预刷简报（只能手动触发）：
 * 拉首页推荐 ≤4 页 / ≤200 条（页间隔 3–8 秒，遇 429 立即停）
 * → 屏蔽词 / 已折叠账号 / 已收藏过滤 → bge-m3 打分 → Top 20 → 本地 LLM 写推荐理由与摘要。
 * 简报保留 7 天。
 */
import { XApiError } from '@/api/errors'
import { findInstructions, padSortIndex, tweetToPost, unwrapTweetResult, type ParsedPost } from '@/api/parser'
import { fastVerdict, type CachedJudge } from './filter'
import { chatJson } from './model'
import type { AssistantSettings, AssistantState, Brief, BriefItem, ModelSettings } from './types'

export const BRIEFS_KEY = 'xa_briefs'
export const BRIEF_PROGRESS_KEY = 'xa_brief_progress'
export const BRIEF_MAX_PAGES = 4
export const BRIEF_MAX_TWEETS = 200
export const BRIEF_TOP = 20
const BRIEF_KEEP_MS = 7 * 86_400_000

export interface BriefProgress {
  status: 'running' | 'done' | 'error'
  message: string
  scanned: number
  updated_at: number
}

/** 解析首页时间线一页：普通推文条目 + 会话模块（conversation module）里的推文。 */
export function parseHomeTimeline(json: unknown): { posts: ParsedPost[]; cursor?: string } {
  const instructions = findInstructions(json as Record<string, unknown>)
  const posts: ParsedPost[] = []
  let cursor: string | undefined
  const pushTweet = (itemContent: any, sortIndex: string) => {
    if (!itemContent || (itemContent.itemType && itemContent.itemType !== 'TimelineTweet')) return
    if (itemContent.promotedMetadata) return
    const tweet = unwrapTweetResult(itemContent.tweet_results?.result)
    if (!tweet) return
    const post = tweetToPost(tweet, sortIndex)
    if (post) posts.push(post)
  }
  for (const ins of instructions) {
    const entries = ins.type === 'TimelineAddEntries' ? ins.entries ?? [] : ins.type === 'TimelineReplaceEntry' && ins.entry ? [ins.entry] : []
    for (const e of entries) {
      const content = e.content ?? {}
      if (String(e.entryId ?? '').startsWith('promoted')) continue
      if (content.entryType === 'TimelineTimelineCursor' || content.__typename === 'TimelineTimelineCursor') {
        if (content.cursorType === 'Bottom' && content.value) cursor = content.value
        continue
      }
      const sortIndex = padSortIndex(String(e.sortIndex ?? ''))
      if (content.itemContent) pushTweet(content.itemContent, sortIndex)
      for (const it of content.items ?? []) pushTweet(it?.item?.itemContent, sortIndex)
    }
  }
  return { posts, cursor }
}

export function dedupePosts(posts: ParsedPost[]): ParsedPost[] {
  const seen = new Set<string>()
  return posts.filter((p) => (seen.has(p.tweet_id) ? false : (seen.add(p.tweet_id), true)))
}

export function postText(p: ParsedPost): string {
  return [p.article_title, p.text, p.quoted?.text].filter(Boolean).join('\n').slice(0, 500)
}

/** 过滤掉屏蔽词 / 已折叠账号 / 社区黑名单 / 自己已收藏过的。 */
export function filterCandidates(
  posts: ParsedPost[],
  ctx: { settings: AssistantSettings; state: AssistantState; community: Set<string>; bookmarked: Set<string> },
): ParsedPost[] {
  const cache = new Map<string, CachedJudge>()
  return posts.filter((p) => {
    if (ctx.bookmarked.has(p.tweet_id)) return false
    const v = fastVerdict(
      { tweetId: p.tweet_id, handle: p.screen_name, text: p.text, quotedText: p.quoted?.text, surface: 'foryou' },
      { settings: ctx.settings, state: ctx.state, community: ctx.community, cache },
    )
    return v.action !== 'fold' && v.action !== 'hide'
  })
}

const SUMMARY_SYSTEM = `你是用户的刷推助手。用户的兴趣来自他的 X 书签。对每条推文，用简体中文写：
- reason：一句话说明为什么值得他看（≤30 字，具体，不要套话）
- summary：一句话概括推文讲了什么（≤50 字）`

const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' }, summary: { type: 'string' } },
        required: ['id', 'reason', 'summary'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
}

export async function summarize(
  model: ModelSettings,
  items: { id: string; handle: string; text: string; hint: string }[],
  fetchImpl?: typeof fetch,
): Promise<Map<string, { reason: string; summary: string }>> {
  const out = new Map<string, { reason: string; summary: string }>()
  for (let i = 0; i < items.length; i += 10) {
    const batch = items.slice(i, i + 10)
    const rows = batch.map((b, j) => ({ id: String(j + 1), author: `@${b.handle}`, interest: b.hint, text: b.text.slice(0, 400) }))
    try {
      const raw = (await chatJson(model, {
        system: SUMMARY_SYSTEM,
        user: `按 id 返回 results：\n${JSON.stringify(rows)}`,
        schemaName: 'brief_summary',
        schema: SUMMARY_SCHEMA,
        maxTokens: 120 * batch.length + 80,
        fetchImpl,
      })) as { results?: { id?: string; reason?: string; summary?: string }[] }
      for (const r of raw?.results ?? []) {
        const b = batch[Number(r.id) - 1]
        if (b) out.set(b.id, { reason: String(r.reason ?? '').slice(0, 80), summary: String(r.summary ?? '').slice(0, 140) })
      }
    } catch {
      /* LLM 不可用时退回副驾原因 + 正文开头 */
    }
  }
  return out
}

export interface BriefDeps {
  settings: AssistantSettings
  state: AssistantState
  community: Set<string>
  bookmarked: (ids: string[]) => Promise<Set<string>>
  fetchPage: (cursor?: string) => Promise<unknown>
  score: (items: { tweetId: string; handle: string; text: string }[]) => Promise<Map<string, { score: number; detail: string; domain?: string }>>
  summarize?: typeof summarize
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  onProgress?: (p: BriefProgress) => void
  now?: () => number
}

export async function runBrief(deps: BriefDeps): Promise<Brief> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const random = deps.random ?? Math.random
  const progress = (status: BriefProgress['status'], message: string, scanned: number) =>
    deps.onProgress?.({ status, message, scanned, updated_at: now() })

  let all: ParsedPost[] = []
  let cursor: string | undefined
  let stoppedEarly = ''
  for (let page = 0; page < BRIEF_MAX_PAGES && all.length < BRIEF_MAX_TWEETS; page++) {
    if (page > 0) await sleep(3000 + random() * 5000)
    progress('running', `拉取推荐流第 ${page + 1}/${BRIEF_MAX_PAGES} 页…`, all.length)
    try {
      const parsed = parseHomeTimeline(await deps.fetchPage(cursor))
      all = dedupePosts([...all, ...parsed.posts]).slice(0, BRIEF_MAX_TWEETS)
      if (!parsed.cursor || parsed.cursor === cursor || !parsed.posts.length) break
      cursor = parsed.cursor
    } catch (e) {
      if (e instanceof XApiError && e.code === 'rate_limit') {
        stoppedEarly = '触发 X 限流，已立即停止拉取'
        break
      }
      if (!all.length) throw e
      stoppedEarly = (e as Error).message
      break
    }
  }
  if (!all.length) throw new Error('没有拉到推荐内容：请先在浏览器里打开一次 x.com 首页')

  progress('running', `已拉取 ${all.length} 条，过滤与打分中…`, all.length)
  const bookmarked = await deps.bookmarked(all.map((p) => p.tweet_id))
  const candidates = filterCandidates(all, { settings: deps.settings, state: deps.state, community: deps.community, bookmarked })
  const scores = await deps.score(candidates.map((p) => ({ tweetId: p.tweet_id, handle: p.screen_name, text: postText(p) })))
  if (!scores.size && candidates.length) throw new Error('打分失败：请确认 LM Studio 已加载 bge-m3，并已建好兴趣画像')
  const top = candidates
    .filter((p) => scores.has(p.tweet_id))
    .sort((a, b) => scores.get(b.tweet_id)!.score - scores.get(a.tweet_id)!.score)
    .slice(0, BRIEF_TOP)

  progress('running', `本地 LLM 正在为 Top ${top.length} 写推荐理由…`, all.length)
  const sums = await (deps.summarize ?? summarize)(
    deps.settings.model,
    top.map((p) => ({ id: p.tweet_id, handle: p.screen_name, text: postText(p), hint: scores.get(p.tweet_id)!.detail })),
  )
  const items: BriefItem[] = top.map((p) => {
    const s = scores.get(p.tweet_id)!
    const sum = sums.get(p.tweet_id)
    return {
      tweetId: p.tweet_id,
      handle: p.screen_name,
      name: p.name,
      text: postText(p),
      url: p.url || `https://x.com/${p.screen_name}/status/${p.tweet_id}`,
      score: Math.round(s.score * 100) / 100,
      reason: sum?.reason || s.detail,
      summary: sum?.summary || p.text.replace(/\s+/g, ' ').slice(0, 80),
      domain: s.domain,
      status: 'new',
      post: p,
    }
  })
  const brief: Brief = { id: String(now()), at: now(), scanned: all.length, items, ...(stoppedEarly ? { error: stoppedEarly } : {}) }
  progress('done', `完成：从 ${all.length} 条里挑出 ${items.length} 条${stoppedEarly ? `（${stoppedEarly}）` : ''}`, all.length)
  return brief
}

export function pruneBriefs(briefs: Brief[], now = Date.now()): Brief[] {
  return briefs.filter((b) => now - b.at < BRIEF_KEEP_MS).sort((a, b) => b.at - a.at).slice(0, 20)
}
