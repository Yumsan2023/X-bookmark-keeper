import type { AssistantSettings } from './types'
import { isLoopbackEndpoint } from '@/ai/classify'

export const XA_SETTINGS_KEY = 'xa_settings'

export function defaultAssistantSettings(): AssistantSettings {
  return {
    model: { endpoint: 'http://127.0.0.1:1234/v1', embedModel: 'bge-m3', llmModel: 'qwen3-4b-instruct' },
    copilot: { enabled: true, highlightThreshold: 0.7, foldThreshold: 0.15 },
    noise: { enabled: true, llmEnabled: true, minConfidence: 0.7, strikeThreshold: 3, hideAds: true, replies: true },
    blockWords: [],
    blockAuthors: [],
    autopilot: { bookmarkThreshold: 0.85, dailyCap: 5, minGapMs: 5000, maxItems: 150, maxMinutes: 15, folder: 'auto-foryou' },
    community: { enabled: false, urls: [] },
  }
}

function num(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function int(v: unknown, min: number, max: number, fallback: number): number {
  return Math.round(num(v, min, max, fallback))
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function str(v: unknown, fallback: string, max = 200): string {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback
}

export function normalizeWordList(v: unknown, max = 300): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const raw of v) {
    const w = String(raw ?? '').normalize('NFKC').trim().toLowerCase()
    if (w && w.length <= 60 && !out.includes(w)) out.push(w)
    if (out.length >= max) break
  }
  return out
}

export function normalizeHandleList(v: unknown, max = 1000): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const raw of v) {
    const h = String(raw ?? '').trim().replace(/^@/, '').toLowerCase()
    if (/^[a-z0-9_]{1,15}$/.test(h) && !out.includes(h)) out.push(h)
    if (out.length >= max) break
  }
  return out
}

/** 白名单式清洗：未知字段丢弃，缺失字段补默认值。 */
export function sanitizeAssistantSettings(raw: unknown): AssistantSettings {
  const d = defaultAssistantSettings()
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const m = src.model ?? {}
  const endpoint = str(m.endpoint, d.model.endpoint, 300)
  const c = src.copilot ?? {}
  const n = src.noise ?? {}
  const a = src.autopilot ?? {}
  const cm = src.community ?? {}
  const highlight = num(c.highlightThreshold, 0.4, 0.95, d.copilot.highlightThreshold)
  let fold = num(c.foldThreshold, 0, 0.5, d.copilot.foldThreshold)
  if (fold >= highlight) fold = Math.max(0, highlight - 0.1)
  const folder = str(a.folder, d.autopilot.folder, 80)
  return {
    model: {
      endpoint: isLoopbackEndpoint(endpoint) ? endpoint : d.model.endpoint,
      embedModel: str(m.embedModel, d.model.embedModel, 120),
      llmModel: str(m.llmModel, d.model.llmModel, 120),
    },
    copilot: { enabled: bool(c.enabled, d.copilot.enabled), highlightThreshold: highlight, foldThreshold: fold },
    noise: {
      enabled: bool(n.enabled, d.noise.enabled),
      llmEnabled: bool(n.llmEnabled, d.noise.llmEnabled),
      minConfidence: num(n.minConfidence, 0.5, 0.99, d.noise.minConfidence),
      strikeThreshold: int(n.strikeThreshold, 1, 20, d.noise.strikeThreshold),
      hideAds: bool(n.hideAds, d.noise.hideAds),
      replies: bool(n.replies, d.noise.replies),
    },
    blockWords: normalizeWordList(src.blockWords),
    blockAuthors: normalizeHandleList(src.blockAuthors),
    autopilot: {
      bookmarkThreshold: num(a.bookmarkThreshold, 0.6, 0.99, d.autopilot.bookmarkThreshold),
      dailyCap: int(a.dailyCap, 1, 50, d.autopilot.dailyCap),
      minGapMs: int(a.minGapMs, 3000, 30000, d.autopilot.minGapMs),
      maxItems: int(a.maxItems, 20, 150, d.autopilot.maxItems),
      maxMinutes: int(a.maxMinutes, 1, 15, d.autopilot.maxMinutes),
      folder: folder.startsWith('timeline:@') ? d.autopilot.folder : folder,
    },
    community: {
      enabled: bool(cm.enabled, d.community.enabled),
      urls: Array.isArray(cm.urls)
        ? [...new Set(cm.urls.map((u: unknown) => String(u ?? '').trim()).filter((u: string) => /^https:\/\//.test(u)))].slice(0, 10) as string[]
        : [],
    },
  }
}

export async function readAssistantSettings(): Promise<AssistantSettings> {
  try {
    const got = await chrome.storage.local.get(XA_SETTINGS_KEY)
    return sanitizeAssistantSettings(got[XA_SETTINGS_KEY])
  } catch {
    return defaultAssistantSettings()
  }
}

export async function saveAssistantSettings(next: unknown): Promise<AssistantSettings> {
  const clean = sanitizeAssistantSettings(next)
  await chrome.storage.local.set({ [XA_SETTINGS_KEY]: clean })
  return clean
}
