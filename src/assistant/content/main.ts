/**
 * 刷推助手 · x.com 内容脚本。
 * - 副驾：好帖左侧 2px 色条（悬停看原因，点开可反馈），For You 低相关噪音折叠成一行
 * - 降噪：五类垃圾（Alt+T 手动 / 本地 LLM / 屏蔽词），单条折叠，账号累计 N 次整号折叠，广告隐藏
 * - 误判：折叠条上的「误判」撤销记账并展开
 * 不调用任何 X 写接口；静音/拉黑只在工作台批量执行。
 */
import './content.css'
import { articleSurface, isNestedTweetArticle, parseArticle, TWEET_ARTICLE_SELECTOR } from '../../strike/lib/domparse.js'
import { screenNameFromAccountLabel, screenNameFromProfileHref } from '../../shared/accounts'
import { changedLedgerHandles, pageKind, readSelectedTabLabel, type PageKind } from './surface'
import { stopAutopilot, mountAutopilotButton, autopilotRunning, noteAutopilotVerdicts } from './autopilot'
import type { JunkCategory, TimelineItem, Verdict } from '../types'

const CATEGORY_KEYS: { key: string; category: JunkCategory; label: string }[] = [
  { key: '1', category: 'marketing', label: '营销引流' },
  { key: '2', category: 'clickbait', label: '标题党 / 引战' },
  { key: '3', category: 'vague', label: '故弄玄虚' },
  { key: '4', category: 'reply_spam', label: '垃圾回复' },
]

interface Row extends TimelineItem {
  article: HTMLElement
}

/** 本页会话内的判定结果（按推文 id） */
const verdicts = new Map<string, Verdict>()
/** 正在等待 analyze 的推文 */
const inflight = new Set<string>()
/** 用户手动展开过的推文：本页不再折叠 */
const expanded = new Set<string>()
/** 等待本地 LLM 判别的推文 */
const judgeQueue = new Map<string, TimelineItem>()
let judging = false
let hovered: HTMLElement | null = null

export function send<T = unknown>(message: Record<string, unknown>): Promise<{ ok: boolean; data?: T; error?: string }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (result) => {
        const err = chrome.runtime.lastError
        if (err) resolve({ ok: false, error: err.message })
        else resolve(result || { ok: false, error: 'empty' })
      })
    } catch (error) {
      resolve({ ok: false, error: String(error) })
    }
  })
}

// ---------------- 读取推文 ----------------

function isAd(article: Element): boolean {
  if (article.querySelector('[data-testid="promotedIndicator"]')) return true
  for (const node of article.querySelectorAll('span')) {
    const text = (node.textContent || '').trim()
    if (text === 'Ad' || text === '推广' || text === 'Promoted') return true
  }
  return false
}

function quotedText(article: Element): string {
  const quote = article.querySelector('[data-testid="quoteTweet"]')
  if (!quote) return ''
  return [...quote.querySelectorAll('[data-testid="tweetText"]')].map((n) => (n as HTMLElement).innerText || '').join('\n').slice(0, 800)
}

function readRow(article: HTMLElement, kind: PageKind): Row | null {
  if (isNestedTweetArticle(article)) return null
  const parsed = parseArticle(article, { pathname: location.pathname }) as
    | { handle: string; tweetId: string; text: string; likes?: number | null }
    | null
  if (!parsed?.tweetId) return null
  let surface: TimelineItem['surface']
  if (kind === 'thread') {
    if (articleSurface(location.pathname, parsed.tweetId) !== 'reply') return null
    surface = 'reply'
  } else if (kind === 'foryou' || kind === 'following') {
    surface = kind
  } else {
    return null
  }
  return {
    article,
    tweetId: parsed.tweetId,
    handle: parsed.handle,
    text: parsed.text || '',
    quotedText: quotedText(article) || undefined,
    likes: parsed.likes ?? null,
    surface,
    isAd: isAd(article),
  }
}

// ---------------- 装饰 ----------------

function ours(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement
  return !!el?.closest?.('[data-xa-fold],[data-xa-strip],[data-xa-pop],[data-xa-autopilot],[data-xa-toast]')
}

function clearDecorations(article: HTMLElement) {
  article.querySelectorAll(':scope > [data-xa-fold], [data-xa-strip]').forEach((n) => n.remove())
  delete article.dataset.xaState
  delete article.dataset.xaApplied
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  if (text) node.textContent = text
  return node
}

function toast(message: string) {
  document.querySelectorAll('[data-xa-toast]').forEach((n) => n.remove())
  const node = el('div', { 'data-xa-toast': '' }, message)
  document.body.appendChild(node)
  setTimeout(() => node.remove(), 2600)
}

function closePop() {
  document.querySelectorAll('[data-xa-pop]').forEach((n) => n.remove())
}

function openPop(anchor: DOMRect, title: string, actions: { label: string; hint?: string; run: () => void }[]) {
  closePop()
  const pop = el('div', { 'data-xa-pop': '', role: 'menu' })
  pop.appendChild(el('div', { 'data-xa-pop-title': '' }, title))
  for (const action of actions) {
    const btn = el('button', { type: 'button', role: 'menuitem' })
    btn.appendChild(el('span', {}, action.label))
    if (action.hint) btn.appendChild(el('kbd', {}, action.hint))
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      closePop()
      action.run()
    })
    pop.appendChild(btn)
  }
  document.body.appendChild(pop)
  const top = Math.min(window.innerHeight - pop.offsetHeight - 8, Math.max(8, anchor.top))
  const left = Math.min(window.innerWidth - pop.offsetWidth - 8, Math.max(8, anchor.left))
  pop.style.top = `${top}px`
  pop.style.left = `${left}px`
  ;(pop.querySelector('button') as HTMLButtonElement | null)?.focus()
  return pop
}

function feedback(row: Row, kind: 'like' | 'dislike') {
  void send({ type: 'xa/feedback', kind, tweetId: row.tweetId, handle: row.handle, text: [row.text, row.quotedText].filter(Boolean).join('\n') })
  toast(kind === 'like' ? '已记下：以后多推这类内容' : '已记下：以后少推这类内容')
}

function applyGood(row: Row, v: Verdict) {
  const article = row.article
  if (getComputedStyle(article).position === 'static') article.style.position = 'relative'
  const strip = el('div', { 'data-xa-strip': '', title: v.detail || '可能值得一看' })
  strip.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    openPop(strip.getBoundingClientRect(), v.detail || '可能值得一看', [
      { label: '喜欢，多推这类', run: () => feedback(row, 'like') },
      { label: '不感兴趣', run: () => feedback(row, 'dislike') },
    ])
  })
  article.appendChild(strip)
}

function applyFold(row: Row, v: Verdict) {
  const article = row.article
  const bar = el('div', { 'data-xa-fold': '', role: 'button', tabindex: '0' })
  bar.appendChild(el('span', { 'data-xa-fold-text': '' }, `已折叠 · ${v.detail || '低质内容'} · 点击展开`))
  const expand = () => {
    expanded.add(row.tweetId)
    clearDecorations(article)
  }
  if (v.reason === 'noise') {
    const btn = el('button', { type: 'button' }, '其实感兴趣')
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      feedback(row, 'like')
      expand()
    })
    bar.appendChild(btn)
  } else if (v.reason && v.reason !== 'blocked' && v.reason !== 'ad') {
    const btn = el('button', { type: 'button' }, '误判')
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      expand()
      void send<{ aiExempt: boolean }>({ type: 'xa/correct', tweetId: row.tweetId, handle: row.handle }).then((r) => {
        toast(r.data?.aiExempt ? `已纠正，AI 以后不再自动标记 @${row.handle}` : '已纠正，这条不再折叠')
        refreshHandle(row.handle)
      })
    })
    bar.appendChild(btn)
  }
  bar.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    expand()
  })
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      expand()
    }
  })
  article.prepend(bar)
  article.dataset.xaState = 'folded'
}

function apply(row: Row) {
  const v = verdicts.get(row.tweetId)
  const key = v ? `${row.tweetId}|${v.action}|${v.reason ?? ''}|${expanded.has(row.tweetId) ? 'x' : ''}` : ''
  if (row.article.dataset.xaApplied === key) return
  clearDecorations(row.article)
  if (!v) return
  row.article.dataset.xaApplied = key
  if (v.action === 'hide') row.article.dataset.xaState = 'hidden'
  else if (v.action === 'fold' && !expanded.has(row.tweetId)) applyFold(row, v)
  else if (v.action === 'good') applyGood(row, v)
}

// ---------------- 扫描与判定 ----------------

let settingsCache: { copilotEnabled: boolean; noiseEnabled: boolean } = { copilotEnabled: true, noiseEnabled: true }
const rowsByArticle = new WeakMap<HTMLElement, Row>()

function currentRows(): Row[] {
  const kind = pageKind(location.pathname, readSelectedTabLabel())
  if (kind === 'other') return []
  const out: Row[] = []
  for (const node of document.querySelectorAll(TWEET_ARTICLE_SELECTOR)) {
    const article = node as HTMLElement
    const prev = rowsByArticle.get(article)
    const row = readRow(article, kind)
    if (!row) {
      if (prev) clearDecorations(article)
      continue
    }
    if (prev && prev.tweetId !== row.tweetId) clearDecorations(article)
    rowsByArticle.set(article, row)
    out.push(row)
  }
  return out
}

async function analyze(rows: Row[]) {
  const items: TimelineItem[] = rows.map(({ article: _a, ...item }) => item)
  items.forEach((it) => inflight.add(it.tweetId))
  const res = await send<Verdict[]>({ type: 'xa/analyze', items })
  items.forEach((it) => inflight.delete(it.tweetId))
  if (!res.ok || !Array.isArray(res.data)) return
  for (const v of res.data) {
    verdicts.set(v.tweetId, v)
    if (v.needsJudge) {
      const item = items.find((it) => it.tweetId === v.tweetId)
      if (item) judgeQueue.set(v.tweetId, item)
    }
  }
  noteAutopilotVerdicts(res.data, items)
  for (const row of currentRows()) apply(row)
  void pumpJudge()
}

async function pumpJudge() {
  if (judging || !judgeQueue.size) return
  judging = true
  try {
    while (judgeQueue.size) {
      const batch = [...judgeQueue.values()].slice(0, 10)
      batch.forEach((it) => judgeQueue.delete(it.tweetId))
      const res = await send<{ verdicts: Verdict[]; accountFolded: string[] }>({ type: 'xa/judge', items: batch })
      if (!res.ok || !res.data) break
      for (const v of res.data.verdicts) {
        // judge 之后不再重复排队，副驾打分结果一并更新
        verdicts.set(v.tweetId, { ...v, needsJudge: false })
      }
      for (const handle of res.data.accountFolded) refreshHandle(handle)
      for (const row of currentRows()) apply(row)
    }
  } finally {
    judging = false
  }
}

/** 某账号账本有变化（整号折叠 / 误判）：丢掉它在本页的判定，重新问后台 */
function refreshHandle(handle: string) {
  const want = handle.toLowerCase()
  const rows = currentRows().filter((r) => r.handle.toLowerCase() === want)
  for (const r of rows) verdicts.delete(r.tweetId)
  if (rows.length) void analyze(rows)
}

function scan() {
  if (!settingsCache.copilotEnabled && !settingsCache.noiseEnabled) return
  const rows = currentRows()
  const pending: Row[] = []
  for (const row of rows) {
    if (verdicts.has(row.tweetId)) apply(row)
    else if (!inflight.has(row.tweetId)) pending.push(row)
  }
  for (let i = 0; i < pending.length; i += 20) void analyze(pending.slice(i, i + 20))
}

let scanTimer: ReturnType<typeof setTimeout> | undefined
function schedule() {
  clearTimeout(scanTimer)
  scanTimer = setTimeout(scan, 200)
}

// ---------------- Alt+T 手动标记 ----------------

function activeRow(): Row | null {
  const candidates: HTMLElement[] = []
  if (hovered?.isConnected) candidates.push(hovered)
  const focused = document.activeElement?.closest?.(TWEET_ARTICLE_SELECTOR) as HTMLElement | null
  if (focused) candidates.push(focused)
  for (const article of candidates) {
    const row = currentRows().find((r) => r.article === article)
    if (row) return row
  }
  // 兜底：视口中间那条
  const mid = window.innerHeight / 2
  return currentRows().find((r) => {
    const rect = r.article.getBoundingClientRect()
    return rect.top <= mid && rect.bottom >= mid
  }) ?? null
}

function openMarkPicker(row: Row) {
  const choices = CATEGORY_KEYS.filter((c) => c.category !== 'reply_spam' || row.surface === 'reply')
  const mark = (category: JunkCategory) => {
    void send({ type: 'xa/mark', tweetId: row.tweetId, handle: row.handle, text: row.text, category }).then((r) => {
      if (!r.ok) {
        toast(`标记失败：${r.error ?? ''}`)
        return
      }
      expanded.delete(row.tweetId)
      verdicts.set(row.tweetId, { tweetId: row.tweetId, action: 'fold', reason: category, detail: CATEGORY_KEYS.find((c) => c.category === category)?.label })
      apply(row)
      toast(`已标记 @${row.handle}`)
      refreshHandle(row.handle)
    })
  }
  const pop = openPop(row.article.getBoundingClientRect(), `标记 @${row.handle} 为`, choices.map((c) => ({ label: c.label, hint: c.key, run: () => mark(c.category) })))
  const onKey = (e: KeyboardEvent) => {
    if (!pop.isConnected) {
      document.removeEventListener('keydown', onKey, true)
      return
    }
    const hit = choices.find((c) => c.key === e.key)
    if (hit || e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      document.removeEventListener('keydown', onKey, true)
      closePop()
      if (hit) mark(hit.category)
    }
  }
  document.addEventListener('keydown', onKey, true)
}

function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
}

function onKey(e: KeyboardEvent) {
  if (typing(e)) return
  if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyT') {
    const row = activeRow()
    if (!row) return
    e.preventDefault()
    e.stopPropagation()
    openMarkPicker(row)
  }
}

// ---------------- 当前登录账号 & 打开 x.com 自动增量同步 ----------------

function readLoggedInScreenName(): string {
  const link = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')
  const fromHref = screenNameFromProfileHref(link?.getAttribute('href'))
  if (fromHref) return fromHref
  const btn = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]') as HTMLElement | null
  const fromLabel = screenNameFromAccountLabel(btn?.innerText || btn?.textContent)
  if (fromLabel) return fromLabel
  return screenNameFromProfileHref(btn?.querySelector('a[href]')?.getAttribute('href'))
}

let lastAutoSyncHandle = ''
let lastAutoSyncAt = 0
function notifyAutoIncrementalSync() {
  const handle = readLoggedInScreenName()
  if (!handle) return
  const now = Date.now()
  if (handle === lastAutoSyncHandle && now - lastAutoSyncAt < 60_000) return
  lastAutoSyncHandle = handle
  lastAutoSyncAt = now
  void send({ type: 'sync/autoTrigger', screenName: handle })
}

// ---------------- 启动 ----------------



async function loadSettings() {
  const res = await send<{ copilot: { enabled: boolean }; noise: { enabled: boolean } }>({ type: 'xa/settings/get' })
  if (res.ok && res.data) settingsCache = { copilotEnabled: res.data.copilot.enabled, noiseEnabled: res.data.noise.enabled }
}

export function start() {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'BOOKMARK_ACCOUNT') {
      sendResponse({ ok: true, screen_name: readLoggedInScreenName() })
    }
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.xa_settings) {
      // 设置在工作台被改动：清空本页判定，全部重判
      verdicts.clear()
      void loadSettings().then(scan)
    } else if (changes.xa_state) {
      // 账本变化：只重判变动过的账号
      for (const handle of changedLedgerHandles(changes.xa_state.oldValue, changes.xa_state.newValue)) refreshHandle(handle)
    }
  })
  void loadSettings().then(scan)
  new MutationObserver((records) => {
    if (records.every((r) => ours(r.target) || [...r.addedNodes].every(ours))) return
    schedule()
  }).observe(document.body, { childList: true, subtree: true })
  document.addEventListener(
    'mouseover',
    (e) => {
      const article = (e.target as Element | null)?.closest?.(TWEET_ARTICLE_SELECTOR) as HTMLElement | null
      if (article && !isNestedTweetArticle(article)) hovered = article
    },
    true,
  )
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('click', (e) => {
    if (!(e.target as Element | null)?.closest?.('[data-xa-pop]')) closePop()
  })
  window.addEventListener('popstate', schedule)
  mountAutopilotButton({ send, toast, isActive: () => pageKind(location.pathname, readSelectedTabLabel()) === 'foryou' })
  setInterval(() => {
    scan()
    notifyAutoIncrementalSync()
  }, 2500)
  window.addEventListener('beforeunload', () => {
    if (autopilotRunning()) stopAutopilot('页面关闭')
  })
}
