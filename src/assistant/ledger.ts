/**
 * 降噪账本（纯函数 + 单写者存储）。
 * 三级阶梯：单条折叠 → 同一账号累计 N 次整号折叠 → X 端静音/拉黑只在工作台批量执行。
 * 误判：撤销该条记账；同一账号被纠正 2 次后 AI 不再自动标记它。
 */
import type { AssistantState, JunkCategory, LedgerEntry } from './types'

export const XA_STATE_KEY = 'xa_state'
const MAX_MARKS = 30
export const AI_EXEMPT_AFTER = 2

export function emptyState(): AssistantState {
  return { version: 1, ledger: {}, autopilot: { day: '', bookmarked: 0 } }
}

export function normalizeState(raw: unknown): AssistantState {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<AssistantState>
  const base = emptyState()
  const ledger: Record<string, LedgerEntry> = {}
  for (const [key, e] of Object.entries(src.ledger ?? {})) {
    if (!e || typeof e !== 'object' || !e.handle) continue
    ledger[key.toLowerCase()] = {
      handle: String(e.handle),
      counts: { ...(e.counts ?? {}) },
      total: Math.max(0, Number(e.total) || 0),
      marks: Array.isArray(e.marks) ? e.marks.slice(-MAX_MARKS) : [],
      lastAt: Number(e.lastAt) || 0,
      lastSample: String(e.lastSample ?? ''),
      lastCategory: (e.lastCategory ?? 'marketing') as JunkCategory,
      corrections: Math.max(0, Number(e.corrections) || 0),
      aiExempt: !!e.aiExempt,
      ...(e.xAction ? { xAction: e.xAction, xActionAt: e.xActionAt } : {}),
    }
  }
  const ap = src.autopilot ?? base.autopilot
  return { version: 1, ledger, autopilot: { day: String(ap.day ?? ''), bookmarked: Number(ap.bookmarked) || 0 } }
}

export function ledgerKey(handle: string): string {
  return handle.trim().replace(/^@/, '').toLowerCase()
}

export function isAccountFolded(entry: LedgerEntry | undefined, threshold: number): boolean {
  return !!entry && entry.total >= threshold
}

export interface MarkInput {
  handle: string
  tweetId: string
  category: JunkCategory
  sample: string
  source: 'manual' | 'ai'
}

/** 记一次账；同一条推文只记一次。AI 来源遇到 aiExempt 账号直接忽略。返回是否有变化。 */
export function recordMark(state: AssistantState, input: MarkInput, now = Date.now()): boolean {
  const key = ledgerKey(input.handle)
  if (!key || !input.tweetId) return false
  const prev = state.ledger[key]
  if (input.source === 'ai' && prev?.aiExempt) return false
  if (prev?.marks.some((m) => m.tweetId === input.tweetId)) {
    // 手动标记可以覆盖 AI 的类别
    if (input.source !== 'manual') return false
    const mark = prev.marks.find((m) => m.tweetId === input.tweetId)!
    if (mark.source === 'manual' && mark.category === input.category) return false
    prev.counts[mark.category] = Math.max(0, (prev.counts[mark.category] ?? 0) - 1)
    prev.counts[input.category] = (prev.counts[input.category] ?? 0) + 1
    mark.category = input.category
    mark.source = 'manual'
    prev.lastCategory = input.category
    return true
  }
  const entry: LedgerEntry = prev ?? {
    handle: input.handle.replace(/^@/, ''),
    counts: {},
    total: 0,
    marks: [],
    lastAt: 0,
    lastSample: '',
    lastCategory: input.category,
    corrections: 0,
    aiExempt: false,
  }
  entry.counts[input.category] = (entry.counts[input.category] ?? 0) + 1
  entry.total += 1
  entry.marks = [...entry.marks, { tweetId: input.tweetId, category: input.category, source: input.source, at: now }].slice(-MAX_MARKS)
  entry.lastAt = now
  entry.lastSample = input.sample.replace(/\s+/g, ' ').slice(0, 160)
  entry.lastCategory = input.category
  state.ledger[key] = entry
  return true
}

/**
 * 「误判」：撤销这条推文的记账（找不到则撤销该账号最近一条，用于整号折叠的误判），
 * corrections+1，达到 2 次后 aiExempt。账号不在账本里时也建一条只带 corrections 的记录。
 */
export function correctMark(state: AssistantState, handle: string, tweetId: string): LedgerEntry {
  const key = ledgerKey(handle)
  const entry: LedgerEntry = state.ledger[key] ?? {
    handle: handle.replace(/^@/, ''),
    counts: {},
    total: 0,
    marks: [],
    lastAt: Date.now(),
    lastSample: '',
    lastCategory: 'marketing',
    corrections: 0,
    aiExempt: false,
  }
  let idx = entry.marks.findIndex((m) => m.tweetId === tweetId)
  if (idx < 0 && entry.marks.length) idx = entry.marks.length - 1
  if (idx >= 0) {
    const [mark] = entry.marks.splice(idx, 1)
    entry.counts[mark.category] = Math.max(0, (entry.counts[mark.category] ?? 0) - 1)
    entry.total = Math.max(0, entry.total - 1)
  }
  entry.corrections += 1
  if (entry.corrections >= AI_EXEMPT_AFTER) entry.aiExempt = true
  state.ledger[key] = entry
  return entry
}

/** 工作台「撤销」：把账号移出账本（保留 aiExempt 信息，避免 AI 立刻又标回来）。 */
export function releaseAccount(state: AssistantState, handle: string): void {
  const key = ledgerKey(handle)
  const entry = state.ledger[key]
  if (!entry) return
  state.ledger[key] = { ...entry, counts: {}, total: 0, marks: [], corrections: Math.max(entry.corrections, AI_EXEMPT_AFTER), aiExempt: true }
}

export function topCategory(entry: LedgerEntry): JunkCategory {
  let best: JunkCategory = entry.lastCategory
  let n = -1
  for (const [cat, c] of Object.entries(entry.counts) as [JunkCategory, number][]) {
    if (c > n) {
      best = cat
      n = c
    }
  }
  return best
}

// ---------------- 存储（只在后台 service worker 里调用，串行化写入） ----------------

let chain: Promise<unknown> = Promise.resolve()

export async function readState(): Promise<AssistantState> {
  try {
    const got = await chrome.storage.local.get(XA_STATE_KEY)
    return normalizeState(got[XA_STATE_KEY])
  } catch {
    return emptyState()
  }
}

/** 单写者：所有改账本的操作排队执行，fn 返回 true 才落盘。 */
export function withState<T>(fn: (state: AssistantState) => T | Promise<T>, shouldSave: (r: T) => boolean = () => true): Promise<T> {
  const run = chain.then(async () => {
    const state = await readState()
    const result = await fn(state)
    if (shouldSave(result)) await chrome.storage.local.set({ [XA_STATE_KEY]: state })
    return result
  })
  chain = run.catch(() => undefined)
  return run
}
