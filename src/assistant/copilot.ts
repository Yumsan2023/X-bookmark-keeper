/**
 * 刷推副驾打分：bge-m3 向量与书签画像比对（毫秒级，不调 LLM）。
 * - 画像缺失或 LM Studio 不可用时返回空结果，副驾静默不工作，不影响降噪
 * - 向量按推文 id 缓存，滚动回看不会重复请求
 */
import { cosine, scoreVector } from '@/foryou/score'
import { updateCentroidWithFeedback } from '@/foryou/feedback'
import type { ForYouProfileRow } from '@/foryou/types'
import { embedTexts } from './model'
import { readProfile, saveProfile } from './profile'
import type { ModelSettings, TimelineItem } from './types'

const EMBED_CACHE_CAP = 2000

let profile: ForYouProfileRow | null | undefined
const embeddings = new Map<string, number[]>()
let embedDownUntil = 0

export function invalidateProfile() {
  profile = undefined
}

async function currentProfile(): Promise<ForYouProfileRow | null> {
  if (profile === undefined) profile = (await readProfile().catch(() => undefined)) ?? null
  return profile
}

function itemText(it: { text: string; quotedText?: string }): string {
  return [it.text, it.quotedText].filter(Boolean).join('\n').slice(0, 500)
}

async function embedMissing(items: { tweetId: string; text: string; quotedText?: string }[], model: ModelSettings): Promise<void> {
  const missing = items.filter((it) => !embeddings.has(it.tweetId) && itemText(it).trim())
  if (!missing.length || Date.now() < embedDownUntil) return
  try {
    const vecs = await embedTexts(model, missing.map(itemText), undefined, AbortSignal.timeout(15000))
    missing.forEach((it, i) => {
      embeddings.set(it.tweetId, vecs[i])
      if (embeddings.size > EMBED_CACHE_CAP) embeddings.delete(embeddings.keys().next().value as string)
    })
  } catch {
    embedDownUntil = Date.now() + 60_000
  }
}

/** 与哪个领域质心最接近（用于好帖的悬停原因） */
export function nearestDomain(vec: readonly number[], p: ForYouProfileRow): { name: string; sim: number } | null {
  let best: { name: string; sim: number } | null = null
  for (const [name, centroid] of Object.entries(p.tagCentroids || {})) {
    const sim = cosine(vec, centroid)
    if (!best || sim > best.sim) best = { name, sim }
  }
  return best
}

export function describeGood(vec: readonly number[], p: ForYouProfileRow, author: string): string {
  const dom = nearestDomain(vec, p)
  const fromTop = p.topAuthors?.some((a) => a.toLowerCase() === author.toLowerCase())
  const parts = [dom ? `接近你收藏的「${dom.name}」` : '和你的收藏口味接近']
  if (fromTop) parts.push('你常收藏的作者')
  return parts.join(' · ')
}

export async function hasProfile(): Promise<boolean> {
  return !!(await currentProfile())?.globalCentroid?.length
}

/** 对一批推文打分；返回 0–1 分数和一句原因。没有画像或模型不可用时返回空 Map。 */
export async function copilotScores(
  items: { tweetId: string; handle: string; text: string; quotedText?: string }[],
  model: ModelSettings,
): Promise<Map<string, { score: number; detail: string; domain?: string }>> {
  const out = new Map<string, { score: number; detail: string; domain?: string }>()
  const p = await currentProfile()
  if (!p?.globalCentroid?.length) return out
  await embedMissing(items, model)
  for (const it of items) {
    const vec = embeddings.get(it.tweetId)
    if (!vec) continue
    const s = scoreVector(vec, p)
    if (!s) continue
    out.set(it.tweetId, { score: s.score, detail: describeGood(vec, p, it.handle), domain: nearestDomain(vec, p)?.name })
  }
  return out
}

/** 「喜欢 / 不感兴趣」：把这条推文的向量并入画像（喜欢→正质心，不感兴趣→负质心） */
export async function applyFeedback(input: { tweetId: string; text: string }, kind: 'like' | 'dislike', model: ModelSettings): Promise<boolean> {
  const p = await currentProfile()
  if (!p?.globalCentroid?.length) return false
  let vec = embeddings.get(input.tweetId)
  if (!vec) [vec] = await embedTexts(model, [input.text.slice(0, 500)])
  if (!vec) return false
  const next = updateCentroidWithFeedback(p, vec, kind)
  await saveProfile(next)
  profile = next
  return true
}

export type { TimelineItem }
