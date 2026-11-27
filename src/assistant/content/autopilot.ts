/**
 * 挂机模式：For You 页面右下角按钮手动开启。
 * 自动滚屏 + 极高分帖子自动收藏到 X；单次最多 maxItems 条或 maxMinutes 分钟；
 * 用户一碰鼠标 / 键盘 / 触屏立即停止；后台遇每日上限或 2 次 429 也会叫停。
 */
import type { TimelineItem, Verdict } from '../types'

export interface AutopilotHost {
  send: (message: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; error?: string }>
  toast: (message: string) => void
  isActive: () => boolean
}

interface AutopilotConfig {
  bookmarkThreshold: number
  maxItems: number
  maxMinutes: number
}

let host: AutopilotHost | null = null
let button: HTMLButtonElement | null = null
let running = false
let startedAt = 0
let scanned = 0
let bookmarked = 0
let config: AutopilotConfig = { bookmarkThreshold: 0.85, maxItems: 150, maxMinutes: 15 }
let timer: ReturnType<typeof setTimeout> | undefined
const sent = new Set<string>()
const queue: TimelineItem[] = []
let pumping = false

/** 纯函数：是否该停（便于单测） */
export function autopilotStopReason(s: { scanned: number; startedAt: number; now: number; hidden: boolean }, cfg: AutopilotConfig): string | null {
  if (s.scanned >= cfg.maxItems) return `已扫完 ${cfg.maxItems} 条`
  if (s.now - s.startedAt >= cfg.maxMinutes * 60_000) return `已满 ${cfg.maxMinutes} 分钟`
  if (s.hidden) return '页面切到后台'
  return null
}

/** 纯函数：拟人化停留（短帖 1.5–3 秒，长帖 4–8 秒，偶发额外停顿） */
export function dwellMs(items: { text: string }[], random: () => number = Math.random): number {
  const avg = items.length ? items.reduce((n, it) => n + (it.text?.length || 0), 0) / items.length : 80
  let ms = avg >= 300 ? 4000 + random() * 4000 : 1500 + random() * 1500
  if (random() < 0.12) ms += 3000 + random() * 3000
  return Math.round(ms)
}

export function autopilotRunning(): boolean {
  return running
}

function render() {
  if (!button) return
  const active = host?.isActive() ?? false
  button.style.display = active || running ? '' : 'none'
  button.dataset.running = String(running)
  button.textContent = running ? `挂机中 · ${scanned} 条 · 收藏 ${bookmarked} · 点击停止` : '▶ 挂机刷'
}

const onUserActivity = (e: Event) => {
  if (!running || Date.now() - startedAt < 800) return
  if (button && e.target instanceof Node && button.contains(e.target)) return
  stopAutopilot('你动了鼠标或键盘')
}

function attach(on: boolean) {
  for (const ev of ['wheel', 'keydown', 'pointerdown', 'touchstart']) {
    if (on) window.addEventListener(ev, onUserActivity, { capture: true, passive: true })
    else window.removeEventListener(ev, onUserActivity, { capture: true })
  }
}

export function stopAutopilot(reason: string) {
  if (!running) return
  running = false
  clearTimeout(timer)
  attach(false)
  queue.length = 0
  host?.toast(`挂机已停止：${reason}（收藏 ${bookmarked} 条）`)
  render()
}

let lastBatch: { text: string }[] = []

function tick() {
  if (!running) return
  const reason = autopilotStopReason({ scanned, startedAt, now: Date.now(), hidden: document.hidden }, config)
  if (reason) {
    stopAutopilot(reason)
    return
  }
  window.scrollBy({ top: Math.floor(window.innerHeight * (0.65 + Math.random() * 0.25)), behavior: 'smooth' })
  timer = setTimeout(tick, dwellMs(lastBatch))
}

async function startAutopilot() {
  if (running || !host) return
  const res = await host.send({ type: 'xa/settings/get' })
  const ap = (res.data as { autopilot?: AutopilotConfig } | undefined)?.autopilot
  if (ap) config = { bookmarkThreshold: ap.bookmarkThreshold, maxItems: ap.maxItems, maxMinutes: ap.maxMinutes }
  running = true
  startedAt = Date.now()
  scanned = 0
  bookmarked = 0
  attach(true)
  host.toast(`挂机开始：最多 ${config.maxItems} 条 / ${config.maxMinutes} 分钟，动一下鼠标就停`)
  render()
  timer = setTimeout(tick, 1500)
}

async function pump() {
  if (pumping || !host) return
  pumping = true
  try {
    while (running && queue.length) {
      const item = queue.shift()!
      const res = await host.send({ type: 'xa/autopilot/bookmark', item })
      const data = res.data as { bookmarked?: boolean; stop?: string } | undefined
      if (data?.bookmarked) bookmarked++
      if (data?.stop) {
        stopAutopilot(data.stop)
        break
      }
      render()
    }
  } finally {
    pumping = false
  }
}

/** 主流程每批判定后调用：计数，并把超高分帖子交给后台收藏 */
export function noteAutopilotVerdicts(verdicts: Verdict[], items: TimelineItem[]) {
  if (!running) return
  const forYou = items.filter((it) => it.surface === 'foryou')
  scanned += forYou.length
  if (forYou.length) lastBatch = forYou
  for (const v of verdicts) {
    if (v.action !== 'good' || (v.score ?? 0) < config.bookmarkThreshold || sent.has(v.tweetId)) continue
    const item = forYou.find((it) => it.tweetId === v.tweetId)
    if (!item) continue
    sent.add(v.tweetId)
    queue.push(item)
  }
  render()
  void pump()
}

export function mountAutopilotButton(h: AutopilotHost) {
  host = h
  button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('data-xa-autopilot', '')
  button.title = '挂机刷：自动滚屏，极高分帖子自动收藏到 X'
  button.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (running) stopAutopilot('手动停止')
    else void startAutopilot()
  })
  document.body.appendChild(button)
  render()
  setInterval(() => {
    if (running && !h.isActive()) stopAutopilot('离开了 For You')
    render()
  }, 1000)
}
