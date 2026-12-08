import { describe, expect, it, vi } from 'vitest'
import { XApiError } from '@/api/errors'
import { BRIEF_MAX_PAGES, parseHomeTimeline, pruneBriefs, runBrief, summarize, type BriefDeps } from '@/assistant/brief'
import { emptyState, recordMark } from '@/assistant/ledger'
import { defaultAssistantSettings } from '@/assistant/settings'
import type { Brief } from '@/assistant/types'
import { cursorEntry, tweet, tweetEntry } from './fixtures/builders'

function homePage(entries: any[]) {
  return { data: { home: { home_timeline_urt: { instructions: [{ type: 'TimelineAddEntries', entries }] } } } }
}

function moduleEntry(tweets: any[]) {
  return {
    entryId: `home-conversation-${tweets[0].rest_id}`,
    sortIndex: '5',
    content: {
      entryType: 'TimelineTimelineModule',
      items: tweets.map((t) => ({ item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: t } } } })),
    },
  }
}

function page(ids: string[], cursor?: string, screen = 'alice_demo') {
  return homePage([
    ...ids.map((id) => tweetEntry(tweet({ id, text: `post ${id}`, screen_name: screen }), id)),
    ...(cursor ? [cursorEntry(cursor)] : []),
  ])
}

function deps(over: Partial<BriefDeps> = {}): BriefDeps {
  return {
    settings: defaultAssistantSettings(),
    state: emptyState(),
    community: new Set(),
    bookmarked: async () => new Set(),
    fetchPage: async () => page(['1', '2']),
    score: async (items) => new Map(items.map((it) => [it.tweetId, { score: Number(it.tweetId) / 100, detail: '接近你收藏的「AI」', domain: 'AI工具与工作流' }])),
    summarize: async (_m, items) => new Map(items.map((it) => [it.id, { reason: `理由 ${it.id}`, summary: `摘要 ${it.id}` }])),
    sleep: async () => {},
    ...over,
  }
}

describe('parseHomeTimeline', () => {
  it('reads plain entries, conversation modules and the bottom cursor; skips promoted', () => {
    const json = homePage([
      tweetEntry(tweet({ id: '1' }), '9'),
      moduleEntry([tweet({ id: '2' }), tweet({ id: '3' })]),
      { ...tweetEntry(tweet({ id: '4' }), '8'), entryId: 'promoted-tweet-4' },
      cursorEntry('next'),
    ])
    const out = parseHomeTimeline(json)
    expect(out.posts.map((p) => p.tweet_id)).toEqual(['1', '2', '3'])
    expect(out.cursor).toBe('next')
  })
})

describe('runBrief', () => {
  it('pages at most 4 times, ranks by score and keeps the LLM reasons', async () => {
    let calls = 0
    const fetchPage = vi.fn(async (cursor?: string) => {
      calls++
      return page([`${calls}0`, `${calls}1`], `c${calls}`)
    })
    const sleep = vi.fn(async () => {})
    const brief = await runBrief(deps({ fetchPage, sleep }))
    expect(fetchPage).toHaveBeenCalledTimes(BRIEF_MAX_PAGES)
    expect(sleep).toHaveBeenCalledTimes(BRIEF_MAX_PAGES - 1)
    expect((sleep.mock.calls[0] as unknown as number[])[0]).toBeGreaterThanOrEqual(3000)
    expect(brief.scanned).toBe(8)
    expect(brief.items[0]).toMatchObject({ tweetId: '41', reason: '理由 41', summary: '摘要 41', domain: 'AI工具与工作流', status: 'new' })
    expect(brief.items[0].post?.tweet_id).toBe('41')
  })

  it('stops immediately on 429 but keeps what it already fetched', async () => {
    let n = 0
    const brief = await runBrief(
      deps({
        fetchPage: async () => {
          n++
          if (n === 2) throw new XApiError('rate_limit', '429')
          return page(['1', '2'], 'c')
        },
      }),
    )
    expect(n).toBe(2)
    expect(brief.items).toHaveLength(2)
    expect(brief.error).toContain('限流')
  })

  it('drops already-bookmarked posts, block words and folded accounts', async () => {
    const settings = defaultAssistantSettings()
    settings.blockWords = ['post 2']
    const state = emptyState()
    for (const id of ['a', 'b', 'c']) recordMark(state, { handle: 'spam_demo', tweetId: id, category: 'marketing', sample: '', source: 'ai' })
    const brief = await runBrief(
      deps({
        settings,
        state,
        fetchPage: async () =>
          homePage([
            tweetEntry(tweet({ id: '1', text: 'post 1' }), '1'),
            tweetEntry(tweet({ id: '2', text: 'post 2' }), '2'),
            tweetEntry(tweet({ id: '3', text: 'post 3', screen_name: 'spam_demo' }), '3'),
            tweetEntry(tweet({ id: '4', text: 'post 4' }), '4'),
          ]),
        bookmarked: async () => new Set(['4']),
      }),
    )
    expect(brief.items.map((i) => i.tweetId)).toEqual(['1'])
  })

  it('errors clearly when nothing could be fetched or scored', async () => {
    await expect(runBrief(deps({ fetchPage: async () => homePage([]) }))).rejects.toThrow('打开一次 x.com 首页')
    await expect(runBrief(deps({ score: async () => new Map() }))).rejects.toThrow('兴趣画像')
  })
})

describe('summarize', () => {
  it('falls back silently when the LLM is down', async () => {
    const f = vi.fn(async () => {
      throw new Error('down')
    })
    const out = await summarize(defaultAssistantSettings().model, [{ id: '1', handle: 'a', text: 't', hint: 'h' }], f as unknown as typeof fetch)
    expect(out.size).toBe(0)
  })
})

describe('pruneBriefs', () => {
  it('keeps 7 days, newest first', () => {
    const now = 10 * 86_400_000
    const mk = (at: number) => ({ id: String(at), at, scanned: 0, items: [] }) as Brief
    expect(pruneBriefs([mk(now - 8 * 86_400_000), mk(now - 1000), mk(now - 2000)], now).map((b) => b.at)).toEqual([now - 1000, now - 2000])
  })
})
