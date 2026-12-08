/**
 * 刷推助手 · 后台消息入口（service worker）。
 * 内容脚本：xa/analyze（秒判 + 副驾打分）、xa/judge（本地 LLM）、xa/mark（Alt+T）、xa/correct（误判）、xa/feedback
 * 工作台：设置、模型检测、账本、批量静音/拉黑、社区名单、简报、画像
 */
import { fastVerdict, type CachedJudge } from './filter'
import { JUDGE_BATCH_SIZE, judgeBatch } from './judge'
import { correctMark, ledgerKey, readState, recordMark, releaseAccount, withState } from './ledger'
import { checkModels } from './model'
import { readAssistantSettings, saveAssistantSettings } from './settings'
import { JUNK_CATEGORIES, type JunkCategory, type LedgerEntry, type TimelineItem, type Verdict } from './types'
import { applyFeedback, copilotScores, hasProfile, invalidateProfile } from './copilot'
import { cancelProfileBuild, PROFILE_PROGRESS_KEY, profileBuilding, readProfile, startProfileBuild } from './profile'
import type { XClient } from '@/api/client'
import { XApiError } from '@/api/errors'
import { db } from '@/db/db'
import { addTags, moveToFolder, upsertParsed } from '@/db/posts'
import { buildForYouParsedPost } from '@/background/actions'
import { bumpDbVersion } from '@/shared/storage'
import { postSource, STORAGE_KEYS } from '@/shared/types'
import { BRIEF_PROGRESS_KEY, BRIEFS_KEY, pruneBriefs, runBrief, type BriefProgress } from './brief'
import type { Brief } from './types'

export interface AssistantDeps {
  client: XClient
  runXActions: (handles: string[], action: 'mute' | 'block', onDone: (handle: string) => Promise<void>) => Promise<unknown>
}

let deps: AssistantDeps | null = null

/** 由 background/index.ts 注入 XClient 等依赖（避免循环引用） */
export function initAssistant(d: AssistantDeps) {
  deps = d
}

const VERDICTS_KEY = 'xa_verdicts'
const COMMUNITY_KEY = 'xa_community'
const VERDICT_CACHE_CAP = 3000

// ---------------- LLM 判别结果缓存（按推文 id） ----------------

let cache: Map<string, CachedJudge> | null = null
let cacheSaveTimer: ReturnType<typeof setTimeout> | undefined

async function verdictCache(): Promise<Map<string, CachedJudge>> {
  if (cache) return cache
  try {
    const got = await chrome.storage.local.get(VERDICTS_KEY)
    const obj = (got[VERDICTS_KEY] ?? {}) as Record<string, CachedJudge>
    cache = new Map(Object.entries(obj))
  } catch {
    cache = new Map()
  }
  return cache
}

function rememberVerdict(id: string, v: CachedJudge) {
  if (!cache) return
  cache.delete(id)
  cache.set(id, v)
  while (cache.size > VERDICT_CACHE_CAP) cache.delete(cache.keys().next().value as string)
  clearTimeout(cacheSaveTimer)
  cacheSaveTimer = setTimeout(() => {
    void chrome.storage.local.set({ [VERDICTS_KEY]: Object.fromEntries(cache ?? []) }).catch(() => {})
  }, 3000)
}

// ---------------- 社区黑名单 ----------------

let community: Set<string> | null = null

async function communitySet(): Promise<Set<string>> {
  if (community) return community
  try {
    const got = await chrome.storage.local.get(COMMUNITY_KEY)
    community = new Set(((got[COMMUNITY_KEY] as { handles?: string[] } | undefined)?.handles ?? []).map((h) => h.toLowerCase()))
  } catch {
    community = new Set()
  }
  return community
}

export function parseCommunityDocument(text: string): string[] {
  const out = new Set<string>()
  const add = (v: unknown) => {
    const h = String(v ?? '').trim().replace(/^@/, '').toLowerCase()
    if (/^[a-z0-9_]{1,15}$/.test(h)) out.add(h)
  }
  try {
    const json = JSON.parse(text) as unknown
    const list = Array.isArray(json) ? json : ((json as { handles?: unknown[]; accounts?: unknown[] }).handles ?? (json as { accounts?: unknown[] }).accounts ?? [])
    for (const item of list) add(typeof item === 'object' && item ? (item as { handle?: string; screen_name?: string }).handle ?? (item as { screen_name?: string }).screen_name : item)
    return [...out]
  } catch {
    /* 不是 JSON：按行解析 */
  }
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/#.*$/, '').trim()
    if (s) add(s.split(/[\s,]+/)[0])
  }
  return [...out]
}

async function refreshCommunity(): Promise<{ handles: number; sources: { url: string; count: number; error?: string }[] }> {
  const settings = await readAssistantSettings()
  const all = new Set<string>()
  const sources: { url: string; count: number; error?: string }[] = []
  for (const url of settings.community.urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000), credentials: 'omit' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const handles = parseCommunityDocument((await res.text()).slice(0, 2_000_000))
      handles.forEach((h) => all.add(h))
      sources.push({ url, count: handles.length })
    } catch (e) {
      sources.push({ url, count: 0, error: (e as Error).message })
    }
  }
  await chrome.storage.local.set({ [COMMUNITY_KEY]: { handles: [...all], sources, fetchedAt: Date.now() } })
  community = all
  return { handles: all.size, sources }
}

// ---------------- AI 预刷简报 ----------------

let briefRunning = false

async function readBriefs(): Promise<Brief[]> {
  const got = await chrome.storage.local.get(BRIEFS_KEY)
  return Array.isArray(got[BRIEFS_KEY]) ? (got[BRIEFS_KEY] as Brief[]) : []
}

async function startBrief(): Promise<void> {
  if (!deps) throw new Error('not ready')
  if (briefRunning) throw new Error('简报正在生成中')
  if (!(await hasProfile())) throw new Error('还没有兴趣画像：先在「设置」里建一次画像')
  briefRunning = true
  const client = deps.client
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000)
  const onProgress = (p: BriefProgress) => void chrome.storage.local.set({ [BRIEF_PROGRESS_KEY]: p }).catch(() => {})
  void (async () => {
    try {
      const [settings, state, comm] = await Promise.all([readAssistantSettings(), readState(), communitySet()])
      const brief = await runBrief({
        settings,
        state,
        community: comm,
        fetchPage: (cursor) => client.getHomeTimeline(cursor),
        bookmarked: async (ids) => {
          const rows = await db.posts.bulkGet(ids)
          return new Set(rows.filter((p) => p && p.status === 'active' && postSource(p) === 'bookmark').map((p) => p!.tweet_id))
        },
        score: (items) => copilotScores(items, settings.model),
        onProgress,
      })
      await chrome.storage.local.set({ [BRIEFS_KEY]: pruneBriefs([brief, ...(await readBriefs())]) })
    } catch (e) {
      const message = e instanceof XApiError && e.code === 'auth' ? '登录凭证失效：请在浏览器里打开并刷新一次 x.com' : (e as Error).message
      onProgress({ status: 'error', message, scanned: 0, updated_at: Date.now() })
    } finally {
      clearInterval(keepAlive)
      briefRunning = false
    }
  })()
}

async function actOnBrief(briefId: string, tweetId: string, action: 'bookmark' | 'dismiss'): Promise<string> {
  const briefs = await readBriefs()
  const brief = briefs.find((b) => b.id === briefId)
  const item = brief?.items.find((i) => i.tweetId === tweetId)
  if (!brief || !item) throw new Error('简报条目不存在')
  if (action === 'bookmark') {
    if (!deps) throw new Error('not ready')
    await deps.client.createBookmark(tweetId)
    if (item.post) {
      const account = String((await chrome.storage.local.get(STORAGE_KEYS.stampAccount))[STORAGE_KEYS.stampAccount] ?? '')
      await upsertParsed([item.post], `brief-${Date.now()}`, { source: 'bookmark', account: account || undefined })
      if (item.domain) await moveToFolder([tweetId], item.domain)
      await bumpDbVersion()
    }
    item.status = 'bookmarked'
  } else {
    const settings = await readAssistantSettings()
    await applyFeedback({ tweetId, text: item.text }, 'dislike', settings.model).catch(() => false)
    item.status = 'dismissed'
  }
  await chrome.storage.local.set({ [BRIEFS_KEY]: briefs })
  return item.status
}

// ---------------- 挂机模式：极高分自动收藏 ----------------

let lastAutoBookmarkAt = 0
let autoChain: Promise<unknown> = Promise.resolve()

export function localDay(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function autopilotBookmark(item: TimelineItem): Promise<{ bookmarked: boolean; stop?: string }> {
  const run = autoChain.then(async () => {
    if (!deps) return { bookmarked: false, stop: '扩展后台未就绪' }
    const settings = await readAssistantSettings()
    const today = localDay()
    const state = await readState()
    const used = state.autopilot.day === today ? state.autopilot.bookmarked : 0
    if (used >= settings.autopilot.dailyCap) return { bookmarked: false, stop: `今天的自动收藏已达上限 ${settings.autopilot.dailyCap} 条` }
    const existing = await db.posts.get(item.tweetId)
    if (existing && existing.status === 'active' && postSource(existing) === 'bookmark') return { bookmarked: false }
    const wait = lastAutoBookmarkAt + settings.autopilot.minGapMs + 1000 + Math.random() * 1500 - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    try {
      await deps.client.createBookmark(item.tweetId)
    } catch (e) {
      if (e instanceof XApiError && e.code === 'rate_limit') return { bookmarked: false, stop: '触发 X 限流，已停止挂机' }
      if (e instanceof XApiError && (e.code === 'auth' || e.code === 'query_id')) return { bookmarked: false, stop: `收藏接口不可用：${e.message}` }
      return { bookmarked: false }
    } finally {
      lastAutoBookmarkAt = Date.now()
    }
    const account = String((await chrome.storage.local.get(STORAGE_KEYS.stampAccount))[STORAGE_KEYS.stampAccount] ?? '')
    await upsertParsed([buildForYouParsedPost({ tweetId: item.tweetId, handle: item.handle, text: item.text, final: 1 } as never, existing ?? undefined)], `autopilot-${Date.now()}`, {
      source: 'bookmark',
      account: account || undefined,
    })
    await moveToFolder([item.tweetId], settings.autopilot.folder)
    await addTags([item.tweetId], ['auto'])
    await bumpDbVersion()
    const after = await withState((st) => {
      const day = localDay()
      st.autopilot = { day, bookmarked: (st.autopilot.day === day ? st.autopilot.bookmarked : 0) + 1 }
      return st.autopilot.bookmarked
    })
    return after >= settings.autopilot.dailyCap
      ? { bookmarked: true, stop: `今天的自动收藏已达上限 ${settings.autopilot.dailyCap} 条` }
      : { bookmarked: true }
  })
  autoChain = run.catch(() => undefined)
  return run
}

// ---------------- 判别 ----------------

/** LM Studio 不可用时 60 秒内不再请求，避免刷屏失败 */
let llmDownUntil = 0
let judgeChain: Promise<unknown> = Promise.resolve()

async function analyze(items: TimelineItem[]): Promise<Verdict[]> {
  const [settings, state, cacheMap, comm] = await Promise.all([readAssistantSettings(), readState(), verdictCache(), communitySet()])
  const ctx = { settings, state, community: comm, cache: cacheMap }
  const verdicts = items.map((it) => fastVerdict(it, ctx))
  const llmDown = Date.now() < llmDownUntil
  for (const v of verdicts) if (v.needsJudge && llmDown) v.needsJudge = false
  // 副驾：只给没被折叠/隐藏的帖子打分
  const toScore = items.filter((it, i) => verdicts[i].action === 'none' && it.surface !== 'reply')
  if (settings.copilot.enabled && toScore.length) {
    const scores = await copilotScores(toScore, settings.model).catch(() => new Map<string, { score: number; detail: string }>())
    for (const v of verdicts) {
      const s = scores.get(v.tweetId)
      if (!s) continue
      v.score = s.score
      const item = items.find((it) => it.tweetId === v.tweetId)!
      if (s.score >= settings.copilot.highlightThreshold) {
        v.action = 'good'
        v.detail = s.detail
      } else if (s.score <= settings.copilot.foldThreshold && item.surface === 'foryou') {
        v.action = 'fold'
        v.reason = 'noise'
        v.detail = '和你的兴趣不相关'
        v.needsJudge = false
      }
    }
  }
  return verdicts
}

async function judge(items: TimelineItem[]): Promise<{ verdicts: Verdict[]; accountFolded: string[] }> {
  const run = judgeChain.then(async () => {
    const settings = await readAssistantSettings()
    const cacheMap = await verdictCache()
    const todo = items.filter((it) => !cacheMap.has(it.tweetId)).slice(0, JUDGE_BATCH_SIZE)
    if (todo.length && Date.now() >= llmDownUntil) {
      try {
        const results = await judgeBatch(settings.model, todo)
        for (const r of results) rememberVerdict(r.tweetId, { category: r.category, confidence: r.confidence })
      } catch {
        llmDownUntil = Date.now() + 60_000
      }
    }
    const accountFolded: string[] = []
    const marks = items
      .map((it) => ({ it, c: cacheMap.get(it.tweetId) }))
      .filter(({ c }) => c?.category && c.confidence >= settings.noise.minConfidence && !c.cleared)
    if (marks.length) {
      await withState((state) => {
        let changed = false
        for (const { it, c } of marks) {
          const before = state.ledger[ledgerKey(it.handle)]?.total ?? 0
          if (recordMark(state, { handle: it.handle, tweetId: it.tweetId, category: c!.category!, sample: it.text, source: 'ai' })) {
            changed = true
            const after = state.ledger[ledgerKey(it.handle)]?.total ?? 0
            if (before < settings.noise.strikeThreshold && after >= settings.noise.strikeThreshold) accountFolded.push(ledgerKey(it.handle))
          }
        }
        return changed
      }, (changed) => changed)
    }
    return { verdicts: await analyze(items), accountFolded }
  })
  judgeChain = run.catch(() => undefined)
  return run
}

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  try {
    return !!sender.url?.startsWith(chrome.runtime.getURL(''))
  } catch {
    return false
  }
}

function isXPage(sender: chrome.runtime.MessageSender): boolean {
  try {
    const host = new URL(sender.url || '').hostname
    return ['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com'].includes(host)
  } catch {
    return false
  }
}

function asItems(raw: unknown): TimelineItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, 40)
    .map((r) => r as Partial<TimelineItem>)
    .filter((r) => r && /^\d+$/.test(String(r.tweetId)) && /^[A-Za-z0-9_]{1,15}$/.test(String(r.handle)))
    .map((r) => ({
      tweetId: String(r.tweetId),
      handle: String(r.handle),
      text: String(r.text ?? '').slice(0, 2000),
      quotedText: r.quotedText ? String(r.quotedText).slice(0, 1000) : undefined,
      likes: typeof r.likes === 'number' ? r.likes : null,
      surface: r.surface === 'reply' || r.surface === 'following' ? r.surface : 'foryou',
      isAd: !!r.isAd,
    }))
}

export type AssistantResponse = { ok: true; data?: unknown } | { ok: false; error: string }

export function isAssistantMessage(msg: unknown): msg is { type: string } {
  const type = (msg as { type?: unknown } | null)?.type
  return typeof type === 'string' && type.startsWith('xa/')
}

export async function handleAssistantMessage(msg: Record<string, any>, sender: chrome.runtime.MessageSender): Promise<AssistantResponse> {
  const fromPage = isXPage(sender)
  const fromExt = isExtensionPage(sender)
  if (!fromPage && !fromExt) return { ok: false, error: 'forbidden' }
  try {
    switch (msg.type) {
      case 'xa/settings/get':
        return { ok: true, data: await readAssistantSettings() }
      case 'xa/analyze':
        return { ok: true, data: await analyze(asItems(msg.items)) }
      case 'xa/judge':
        return { ok: true, data: await judge(asItems(msg.items)) }
      case 'xa/mark': {
        const category = msg.category as JunkCategory
        if (!JUNK_CATEGORIES.includes(category)) return { ok: false, error: 'bad category' }
        const [item] = asItems([{ tweetId: msg.tweetId, handle: msg.handle, text: msg.text }])
        if (!item) return { ok: false, error: 'bad item' }
        await withState((state) =>
          recordMark(state, { handle: item.handle, tweetId: item.tweetId, category, sample: item.text, source: 'manual' }),
        )
        await verdictCache()
        rememberVerdict(item.tweetId, { category, confidence: 1 })
        return { ok: true }
      }
      case 'xa/autopilot/bookmark': {
        const [item] = asItems([msg.item])
        if (!item) return { ok: false, error: 'bad item' }
        return { ok: true, data: await autopilotBookmark(item) }
      }
      case 'xa/feedback': {
        const kind = msg.kind === 'dislike' ? 'dislike' : 'like'
        const settings = await readAssistantSettings()
        const ok = await applyFeedback({ tweetId: String(msg.tweetId ?? ''), text: String(msg.text ?? '') }, kind, settings.model)
        return ok ? { ok: true } : { ok: false, error: '还没有兴趣画像：先在「刷推助手 → 设置」里建一次画像' }
      }
      case 'xa/correct': {
        const [item] = asItems([{ tweetId: msg.tweetId, handle: msg.handle, text: '' }])
        if (!item) return { ok: false, error: 'bad item' }
        const entry = await withState((state) => correctMark(state, item.handle, item.tweetId))
        await verdictCache()
        rememberVerdict(item.tweetId, { category: null, confidence: 0, cleared: true })
        return { ok: true, data: { aiExempt: entry.aiExempt } }
      }
      default:
        break
    }
    if (!fromExt) return { ok: false, error: 'forbidden' }
    switch (msg.type) {
      case 'xa/settings/save': {
        const saved = await saveAssistantSettings(msg.settings)
        return { ok: true, data: saved }
      }
      case 'xa/model/check':
        return { ok: true, data: await checkModels((await readAssistantSettings()).model) }
      case 'xa/ledger/list': {
        const [state, settings] = await Promise.all([readState(), readAssistantSettings()])
        const rows = Object.values(state.ledger)
          .filter((e: LedgerEntry) => e.total > 0 || e.xAction)
          .sort((a, b) => b.total - a.total || b.lastAt - a.lastAt)
        return { ok: true, data: { rows, threshold: settings.noise.strikeThreshold } }
      }
      case 'xa/ledger/release': {
        const handles = (Array.isArray(msg.handles) ? msg.handles : []).map(String)
        await withState((state) => {
          for (const h of handles) releaseAccount(state, h)
          return true
        })
        return { ok: true }
      }
      case 'xa/profile/build': {
        const settings = await readAssistantSettings()
        await startProfileBuild(settings.model, invalidateProfile)
        return { ok: true }
      }
      case 'xa/profile/cancel':
        return { ok: true, data: cancelProfileBuild() }
      case 'xa/profile/status': {
        const [p, got] = await Promise.all([readProfile(), chrome.storage.local.get(PROFILE_PROGRESS_KEY)])
        return {
          ok: true,
          data: {
            building: profileBuilding(),
            ready: await hasProfile(),
            progress: got[PROFILE_PROGRESS_KEY] ?? null,
            profile: p
              ? { builtAt: p.builtAt, sampleSize: p.sampleSize, dim: p.dim, model: p.model, domains: Object.keys(p.tagCentroids || {}), likes: p.likeCount ?? 0, dislikes: p.negCount ?? 0 }
              : null,
          },
        }
      }
      case 'xa/brief/run':
        await startBrief()
        return { ok: true }
      case 'xa/brief/list': {
        const got = await chrome.storage.local.get(BRIEF_PROGRESS_KEY)
        return { ok: true, data: { briefs: pruneBriefs(await readBriefs()), progress: got[BRIEF_PROGRESS_KEY] ?? null, running: briefRunning } }
      }
      case 'xa/brief/act': {
        const action = msg.action === 'dismiss' ? 'dismiss' : 'bookmark'
        return { ok: true, data: await actOnBrief(String(msg.briefId), String(msg.tweetId), action) }
      }
      case 'xa/community/refresh':
        return { ok: true, data: await refreshCommunity() }
      case 'xa/ledger/xaction': {
        if (!deps) return { ok: false, error: 'not ready' }
        const action = msg.action === 'block' ? 'block' : 'mute'
        const handles = (Array.isArray(msg.handles) ? msg.handles : []).map(String).slice(0, 200)
        if (!handles.length) return { ok: false, error: '没有选中账号' }
        void deps
          .runXActions(handles, action, (handle) =>
            withState((state) => {
              const e = state.ledger[ledgerKey(handle)]
              if (!e) return false
              e.xAction = action === 'block' ? 'blocked' : 'muted'
              e.xActionAt = Date.now()
              return true
            }, (c) => c).then(() => undefined),
          )
          .catch(() => {})
        return { ok: true, data: { queued: handles.length } }
      }
      default:
        return { ok: false, error: `unknown message ${msg.type}` }
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message || String(e) }
  }
}
