/**
 * 兴趣画像：优先采样 tier:S / tier:A 精华书签（冷库流水线的成果），
 * 用书签所在领域文件夹作为「标签质心」，这样副驾能说出「接近你收藏的『AI工具与工作流』」。
 * 画像沿用 Dexie foryouProfile 表（schema 不变）。
 */
import { db } from '@/db/db'
import { sampleTextOf, type SampledBookmark } from '@/db/posts'
import { postSource } from '@/shared/types'
import { buildProfileJob, type ForYouProfileProgress } from '@/foryou/runner'
import type { ForYouProfileRow } from '@/foryou/types'
import type { ModelSettings } from './types'

export const PROFILE_PROGRESS_KEY = 'xa_profile_progress'
const PREMIUM_MIN = 300
const SAMPLE_MAX = 3000

export function isPremium(tags: readonly string[] | undefined): boolean {
  return (tags ?? []).some((t) => t.startsWith('tier:S') || t.startsWith('tier:A'))
}

function shuffle<T>(list: T[], random: () => number): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

/** 采样：精华 ≥300 条时只用精华（最新一半 + 随机一半），否则用全部活跃书签。标签换成领域文件夹。 */
export async function sampleForProfile(random: () => number = Math.random): Promise<SampledBookmark[]> {
  const all = await db.posts
    .where('status')
    .equals('active')
    .filter((p) => postSource(p) === 'bookmark' && !!(p.text || p.quoted?.text))
    .toArray()
  const premium = all.filter((p) => isPremium(p.tags))
  const pool = premium.length >= PREMIUM_MIN ? premium : all
  pool.sort((a, b) => (b.saved_at ?? 0) - (a.saved_at ?? 0))
  const half = SAMPLE_MAX / 2
  const picked = [...pool.slice(0, half), ...shuffle(pool.slice(half), random).slice(0, half)]
  return picked.map((p) => ({
    tweet_id: p.tweet_id,
    text: sampleTextOf(p),
    screen_name: p.screen_name,
    tags: p.folder && !p.folder.startsWith('timeline:@') ? [p.folder] : [],
    likes: typeof p.metrics?.likes === 'number' ? p.metrics.likes : null,
    views: typeof p.metrics?.views === 'number' ? p.metrics.views : null,
    saved_at: p.saved_at ?? 0,
  }))
}

let controller: AbortController | null = null

export function profileBuilding(): boolean {
  return !!controller
}

export async function startProfileBuild(model: ModelSettings, onDone: () => void): Promise<void> {
  if (controller) return
  const ctl = new AbortController()
  controller = ctl
  const progressFn = (p: ForYouProfileProgress) => {
    void chrome.storage.local.set({ [PROFILE_PROGRESS_KEY]: p }).catch(() => {})
  }
  void buildProfileJob({
    embed: { endpoint: model.endpoint, model: model.embedModel },
    signal: ctl.signal,
    sampleFn: () => sampleForProfile(),
    progressFn,
  })
    .catch((e) => {
      progressFn({
        job: 'profile',
        status: ctl.signal.aborted ? 'cancelled' : 'error',
        done: 0,
        total: 0,
        message: (e as Error).message,
        updated_at: Date.now(),
      })
    })
    .finally(() => {
      controller = null
      onDone()
    })
}

export function cancelProfileBuild(): boolean {
  if (!controller) return false
  controller.abort()
  return true
}

export async function readProfile(): Promise<ForYouProfileRow | undefined> {
  return db.foryouProfile.get('profile')
}

export async function saveProfile(row: ForYouProfileRow): Promise<void> {
  await db.foryouProfile.put(row)
}
