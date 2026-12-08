import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import { clearAll } from '@/db/posts'
import { applyFeedback, copilotScores, describeGood, invalidateProfile, nearestDomain } from '@/assistant/copilot'
import { isPremium, sampleForProfile } from '@/assistant/profile'
import { defaultAssistantSettings } from '@/assistant/settings'
import type { ForYouProfileRow } from '@/foryou/types'
import type { Post } from '@/shared/types'

const MODEL = defaultAssistantSettings().model

function profileRow(over: Partial<ForYouProfileRow> = {}): ForYouProfileRow {
  return {
    key: 'profile',
    dim: 2,
    model: 'bge-m3',
    endpoint: MODEL.endpoint,
    globalCentroid: [1, 0],
    tagCentroids: { AI工具与工作流: [1, 0], 投资理财与宏观: [0, 1] },
    negCentroid: null,
    negCount: 0,
    topAuthors: ['alice_demo'],
    medianLikes: null,
    medianViews: null,
    sampleSize: 100,
    holdoutIds: [],
    builtAt: 1,
    msTaken: 1,
    ...over,
  }
}

function post(id: string, over: Partial<Post> = {}): Post {
  return {
    tweet_id: id,
    sort_index: id.padStart(19, '0'),
    user_id: '1',
    screen_name: 'alice_demo',
    name: 'Alice',
    avatar: '',
    created_at: 0,
    saved_at: Number(id),
    sync_run: 'r',
    url: '',
    text: `post ${id}`,
    lang: '',
    urls: [],
    media: [],
    metrics: { replies: 0, retweets: 0, likes: 0, quotes: 0, bookmarks: 0, views: 0 },
    has_image: 0,
    has_video: 0,
    has_link: 0,
    has_quote: 0,
    folder: 'AI工具与工作流',
    tags: [],
    status: 'active',
    source: 'bookmark',
    accounts: [],
    ...over,
  } as Post
}

function stubEmbeddings(vectors: (text: string) => number[]) {
  const calls: string[][] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)).input as string[]
      calls.push(input)
      return { ok: true, status: 200, json: async () => ({ data: input.map((t) => ({ embedding: vectors(t) })) }) } as unknown as Response
    }),
  )
  return calls
}

beforeEach(async () => {
  await clearAll()
  await db.foryouProfile.clear()
  invalidateProfile()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('copilot', () => {
  it('returns nothing without a profile (copilot silently off)', async () => {
    stubEmbeddings(() => [1, 0])
    const out = await copilotScores([{ tweetId: '1', handle: 'x', text: 'hello' }], MODEL)
    expect(out.size).toBe(0)
  })

  it('scores against the profile, explains the nearest domain, and caches embeddings', async () => {
    await db.foryouProfile.put(profileRow())
    const calls = stubEmbeddings((t) => (t.includes('AI') ? [1, 0] : [0, 1]))
    const items = [
      { tweetId: '1', handle: 'alice_demo', text: 'AI agent 工作流' },
      { tweetId: '2', handle: 'bob_demo', text: '今天的晚饭' },
    ]
    const out = await copilotScores(items, MODEL)
    expect(out.get('1')!.score).toBeGreaterThan(out.get('2')!.score)
    expect(out.get('1')!.detail).toBe('接近你收藏的「AI工具与工作流」 · 你常收藏的作者')
    await copilotScores(items, MODEL)
    expect(calls).toHaveLength(1)
  })

  it('dislike feedback moves the negative centroid', async () => {
    await db.foryouProfile.put(profileRow())
    stubEmbeddings(() => [0, 1])
    expect(await applyFeedback({ tweetId: '9', text: 'meh' }, 'dislike', MODEL)).toBe(true)
    const saved = await db.foryouProfile.get('profile')
    expect(saved!.negCount).toBe(1)
    expect(saved!.negCentroid).toEqual([0, 1])
  })

  it('nearestDomain / describeGood helpers', () => {
    const p = profileRow()
    expect(nearestDomain([0, 1], p)!.name).toBe('投资理财与宏观')
    expect(describeGood([0, 1], p, 'nobody')).toBe('接近你收藏的「投资理财与宏观」')
  })
})

describe('profile sampling', () => {
  it('recognizes tier tags by prefix', () => {
    expect(isPremium(['tier:S-核心精华'])).toBe(true)
    expect(isPremium(['tier:A-有用参考'])).toBe(true)
    expect(isPremium(['tier:B-冷库归档'])).toBe(false)
    expect(isPremium(undefined)).toBe(false)
  })

  it('uses only premium bookmarks when there are enough, and folders as tags', async () => {
    const posts: Post[] = []
    for (let i = 1; i <= 320; i++) posts.push(post(String(i), { tags: ['tier:S-核心精华'] }))
    for (let i = 1000; i < 1100; i++) posts.push(post(String(i), { tags: ['tier:B-冷库归档'], folder: '冷库备查' }))
    posts.push(post('5000', { source: 'timeline', folder: 'timeline:@x' }))
    await db.posts.bulkPut(posts)
    const sample = await sampleForProfile(() => 0.5)
    expect(sample).toHaveLength(320)
    expect(sample.every((s) => Number(s.tweet_id) <= 320)).toBe(true)
    expect(sample[0].tags).toEqual(['AI工具与工作流'])
  })

  it('falls back to all active bookmarks when premium is scarce', async () => {
    await db.posts.bulkPut([post('1', { tags: ['tier:S-核心精华'] }), post('2'), post('3', { status: 'unbookmarked' })])
    const sample = await sampleForProfile()
    expect(sample.map((s) => s.tweet_id).sort()).toEqual(['1', '2'])
  })
})
