/**
 * Time-range presets ("一周前 / 一月前 / 三月前 / 一年前" + "近一周 / 近一月 / 近三月 / 近一年")
 * and customizable quick-search keyword recommendations.
 */
const DAY_MS = 24 * 60 * 60 * 1000
const KEYWORDS_STORAGE_KEY = 'xt_mobile_recommended_keywords_v1'

export type TimePresetId =
  | 'all'
  | 'before_7d'
  | 'before_30d'
  | 'before_90d'
  | 'before_365d'
  | 'within_7d'
  | 'within_30d'
  | 'within_90d'
  | 'within_365d'

export interface TimePresetOption {
  id: TimePresetId
  label: string
  shortLabel: string
  group: 'all' | 'before' | 'within'
  days?: number
}

export const TIME_PRESETS: TimePresetOption[] = [
  { id: 'all', label: '全部时间', shortLabel: '时间', group: 'all' },
  { id: 'before_7d', label: '一周前（7天以前）', shortLabel: '一周前', group: 'before', days: 7 },
  { id: 'before_30d', label: '一月前（30天以前）', shortLabel: '一月前', group: 'before', days: 30 },
  { id: 'before_90d', label: '三月前（90天以前）', shortLabel: '三月前', group: 'before', days: 90 },
  { id: 'before_365d', label: '一年前（365天以前）', shortLabel: '一年前', group: 'before', days: 365 },
  { id: 'within_7d', label: '近一周（7天内）', shortLabel: '近一周', group: 'within', days: 7 },
  { id: 'within_30d', label: '近一月（30天内）', shortLabel: '近一月', group: 'within', days: 30 },
  { id: 'within_90d', label: '近三月（90天内）', shortLabel: '近三月', group: 'within', days: 90 },
  { id: 'within_365d', label: '近一年（365天内）', shortLabel: '近一年', group: 'within', days: 365 },
]

export function resolveTimePresetBounds(
  presetId: TimePresetId,
  nowMs = Date.now(),
): { since?: number; until?: number } {
  const opt = TIME_PRESETS.find((p) => p.id === presetId)
  if (!opt || !opt.days) return {}
  const cutoff = nowMs - opt.days * DAY_MS
  if (opt.group === 'before') return { until: cutoff }
  if (opt.group === 'within') return { since: cutoff }
  return {}
}

export function getTimePresetLabel(presetId: TimePresetId): string {
  return TIME_PRESETS.find((p) => p.id === presetId)?.shortLabel ?? '时间'
}

export const DEFAULT_RECOMMENDED_KEYWORDS: string[] = [
  'Codex',
  'Claude',
  'Grok bot',
  'Muse',
  '提示词',
  'Agent',
  'Skill',
  'MCP',
  'Gemini',
  '量化',
  '副业',
]

export function normalizeKeyword(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 32)
}

export function mergeKeyword(list: string[], candidate: string): string[] {
  const clean = normalizeKeyword(candidate)
  if (!clean) return list
  const lower = clean.toLowerCase()
  if (list.some((k) => k.toLowerCase() === lower)) return list
  return [clean, ...list].slice(0, 30)
}

export function loadRecommendedKeywords(): string[] {
  try {
    const raw = localStorage.getItem(KEYWORDS_STORAGE_KEY)
    if (!raw) return DEFAULT_RECOMMENDED_KEYWORDS
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return DEFAULT_RECOMMENDED_KEYWORDS
    const clean = parsed
      .map((x) => (typeof x === 'string' ? normalizeKeyword(x) : ''))
      .filter(Boolean)
    return clean.length ? clean : DEFAULT_RECOMMENDED_KEYWORDS
  } catch {
    return DEFAULT_RECOMMENDED_KEYWORDS
  }
}

export function saveRecommendedKeywords(list: string[]): void {
  try {
    localStorage.setItem(KEYWORDS_STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}
