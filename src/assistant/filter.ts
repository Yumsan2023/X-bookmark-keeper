/**
 * 秒级判定（不调 LLM）：广告 → 屏蔽作者 → 屏蔽词 → 已折叠账号 → 社区黑名单 → LLM 缓存结果。
 * 都没命中时，按设置决定是否需要本地 LLM 再判（needsJudge）。
 */
import { isAccountFolded, ledgerKey, topCategory } from './ledger'
import { JUNK_LABELS, type AssistantSettings, type AssistantState, type JunkCategory, type TimelineItem, type Verdict } from './types'

export interface CachedJudge {
  category: JunkCategory | null
  confidence: number
  /** 用户点过「误判」：永不再折叠这条 */
  cleared?: boolean
}

export interface FilterContext {
  settings: AssistantSettings
  state: AssistantState
  community: Set<string>
  cache: Map<string, CachedJudge>
}

export function matchBlockWord(text: string, words: readonly string[]): string | null {
  if (!words.length) return null
  const t = text.normalize('NFKC').toLowerCase()
  return words.find((w) => t.includes(w)) ?? null
}

export function fastVerdict(item: TimelineItem, ctx: FilterContext): Verdict {
  const { settings, state } = ctx
  const handle = ledgerKey(item.handle)
  const base = { tweetId: item.tweetId }
  if (item.surface === 'reply' && !settings.noise.replies) return { ...base, action: 'none' }
  const cached = ctx.cache.get(item.tweetId)
  if (cached?.cleared) return { ...base, action: 'none' }

  if (item.isAd && settings.noise.hideAds) return { ...base, action: 'hide', reason: 'ad', detail: JUNK_LABELS.ad }
  if (settings.blockAuthors.includes(handle)) return { ...base, action: 'fold', reason: 'blocked', detail: `屏蔽作者 @${handle}` }
  const word = matchBlockWord(`${item.text}\n${item.quotedText ?? ''}`, settings.blockWords)
  if (word) return { ...base, action: 'fold', reason: 'blocked', detail: `屏蔽词「${word}」` }

  if (!settings.noise.enabled) return { ...base, action: 'none' }
  const entry = state.ledger[handle]
  if (isAccountFolded(entry, settings.noise.strikeThreshold)) {
    const cat = topCategory(entry!)
    return { ...base, action: 'fold', reason: 'account', detail: `已折叠账号 · ${JUNK_LABELS[cat]} ${entry!.total} 次` }
  }
  if (settings.community.enabled && ctx.community.has(handle)) {
    return { ...base, action: 'fold', reason: 'community', detail: JUNK_LABELS.community }
  }
  if (cached?.category && cached.confidence >= settings.noise.minConfidence && !entry?.aiExempt) {
    return { ...base, action: 'fold', reason: cached.category, detail: JUNK_LABELS[cached.category] }
  }
  const needsJudge =
    settings.noise.llmEnabled &&
    item.surface !== 'following' &&
    !cached &&
    !entry?.aiExempt &&
    item.text.replace(/\s+/g, '').length >= 6
  return { ...base, action: 'none', needsJudge }
}
