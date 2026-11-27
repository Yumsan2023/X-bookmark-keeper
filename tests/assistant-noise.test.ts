import { describe, expect, it, vi } from 'vitest'
import { correctMark, emptyState, isAccountFolded, recordMark, releaseAccount } from '@/assistant/ledger'
import { fastVerdict, matchBlockWord, type CachedJudge } from '@/assistant/filter'
import { buildJudgePrompt, judgeBatch, parseJudge } from '@/assistant/judge'
import { defaultAssistantSettings } from '@/assistant/settings'
import { changedLedgerHandles, pageKind } from '@/assistant/content/surface'
import { parseCommunityDocument } from '@/assistant/background'
import type { TimelineItem } from '@/assistant/types'

const item = (over: Partial<TimelineItem> = {}): TimelineItem => ({
  tweetId: '100',
  handle: 'alice_demo',
  text: '今天分享一个很有用的工作流',
  surface: 'foryou',
  ...over,
})

function ctx(over: { cache?: Map<string, CachedJudge>; community?: string[] } = {}) {
  return {
    settings: defaultAssistantSettings(),
    state: emptyState(),
    community: new Set(over.community ?? []),
    cache: over.cache ?? new Map<string, CachedJudge>(),
  }
}

describe('ledger', () => {
  it('counts each tweet once and folds the account at N', () => {
    const s = emptyState()
    const mark = (id: string) => recordMark(s, { handle: 'Bob_Demo', tweetId: id, category: 'marketing', sample: 'x', source: 'ai' })
    expect(mark('1')).toBe(true)
    expect(mark('1')).toBe(false)
    mark('2')
    expect(isAccountFolded(s.ledger.bob_demo, 3)).toBe(false)
    mark('3')
    expect(isAccountFolded(s.ledger.bob_demo, 3)).toBe(true)
    expect(s.ledger.bob_demo.counts.marketing).toBe(3)
  })

  it('manual mark overrides the AI category without double counting', () => {
    const s = emptyState()
    recordMark(s, { handle: 'bob_demo', tweetId: '1', category: 'vague', sample: '', source: 'ai' })
    expect(recordMark(s, { handle: 'bob_demo', tweetId: '1', category: 'marketing', sample: '', source: 'manual' })).toBe(true)
    expect(s.ledger.bob_demo.total).toBe(1)
    expect(s.ledger.bob_demo.counts).toEqual({ vague: 0, marketing: 1 })
  })

  it('two corrections make the account AI-exempt; AI marks are then ignored', () => {
    const s = emptyState()
    recordMark(s, { handle: 'bob_demo', tweetId: '1', category: 'clickbait', sample: '', source: 'ai' })
    correctMark(s, 'bob_demo', '1')
    expect(s.ledger.bob_demo.total).toBe(0)
    expect(s.ledger.bob_demo.aiExempt).toBe(false)
    correctMark(s, 'bob_demo', '999')
    expect(s.ledger.bob_demo.aiExempt).toBe(true)
    expect(recordMark(s, { handle: 'bob_demo', tweetId: '2', category: 'clickbait', sample: '', source: 'ai' })).toBe(false)
    expect(recordMark(s, { handle: 'bob_demo', tweetId: '2', category: 'clickbait', sample: '', source: 'manual' })).toBe(true)
  })

  it('release clears counts and keeps the account AI-exempt', () => {
    const s = emptyState()
    for (const id of ['1', '2', '3']) recordMark(s, { handle: 'bob_demo', tweetId: id, category: 'marketing', sample: '', source: 'ai' })
    releaseAccount(s, '@bob_demo')
    expect(s.ledger.bob_demo.total).toBe(0)
    expect(s.ledger.bob_demo.aiExempt).toBe(true)
  })
})

describe('fastVerdict', () => {
  it('hides ads, folds block words and block authors', () => {
    const c = ctx()
    c.settings.blockWords = ['空投']
    c.settings.blockAuthors = ['carol_demo']
    expect(fastVerdict(item({ isAd: true }), c)).toMatchObject({ action: 'hide', reason: 'ad' })
    expect(fastVerdict(item({ text: '免费空投领取' }), c)).toMatchObject({ action: 'fold', reason: 'blocked' })
    expect(fastVerdict(item({ handle: 'Carol_Demo' }), c)).toMatchObject({ action: 'fold', reason: 'blocked' })
  })

  it('folds an account that reached N, and community-listed accounts', () => {
    const c = ctx({ community: ['dave_demo'] })
    c.settings.community.enabled = true
    for (const id of ['1', '2', '3']) recordMark(c.state, { handle: 'bob_demo', tweetId: id, category: 'marketing', sample: '', source: 'ai' })
    expect(fastVerdict(item({ handle: 'bob_demo', tweetId: '50' }), c)).toMatchObject({ action: 'fold', reason: 'account' })
    expect(fastVerdict(item({ handle: 'dave_demo' }), c)).toMatchObject({ action: 'fold', reason: 'community' })
  })

  it('uses cached LLM verdicts only above the confidence floor', () => {
    const cache = new Map<string, CachedJudge>([
      ['1', { category: 'vague', confidence: 0.9 }],
      ['2', { category: 'vague', confidence: 0.5 }],
      ['3', { category: 'vague', confidence: 0.95, cleared: true }],
    ])
    const c = ctx({ cache })
    expect(fastVerdict(item({ tweetId: '1' }), c)).toMatchObject({ action: 'fold', reason: 'vague' })
    expect(fastVerdict(item({ tweetId: '2' }), c)).toMatchObject({ action: 'none', needsJudge: false })
    expect(fastVerdict(item({ tweetId: '3' }), c)).toMatchObject({ action: 'none' })
  })

  it('asks the LLM for For You and replies, never for Following', () => {
    const c = ctx()
    expect(fastVerdict(item(), c).needsJudge).toBe(true)
    expect(fastVerdict(item({ surface: 'reply' }), c).needsJudge).toBe(true)
    expect(fastVerdict(item({ surface: 'following' }), c).needsJudge).toBe(false)
    c.settings.noise.llmEnabled = false
    expect(fastVerdict(item(), c).needsJudge).toBe(false)
  })

  it('leaves replies alone when reply filtering is off', () => {
    const c = ctx()
    c.settings.noise.replies = false
    expect(fastVerdict(item({ surface: 'reply', isAd: true }), c).action).toBe('none')
  })

  it('matches block words case- and width-insensitively', () => {
    expect(matchBlockWord('ＡＩＲＤＲＯＰ now', ['airdrop'])).toBe('airdrop')
  })
})

describe('judge', () => {
  it('maps results by id and drops reply_spam outside replies', () => {
    const items = [item({ tweetId: 'a' }), item({ tweetId: 'b', surface: 'reply' }), item({ tweetId: 'c' })]
    const out = parseJudge(
      { results: [{ id: '1', category: 'reply_spam', confidence: 0.9 }, { id: '2', category: 'reply_spam', confidence: 0.8 }, { id: '3', category: 'none', confidence: 0.99 }] },
      items,
    )
    expect(out).toEqual([
      { tweetId: 'a', category: null, confidence: 0 },
      { tweetId: 'b', category: 'reply_spam', confidence: 0.8 },
      { tweetId: 'c', category: null, confidence: 0 },
    ])
  })

  it('prompt includes surface, author and truncated text', () => {
    const p = buildJudgePrompt([item({ surface: 'reply', text: 'x'.repeat(900) })])
    expect(p).toContain('评论区回复')
    expect(p).toContain('@alice_demo')
    expect(p).not.toContain('x'.repeat(600))
  })

  it('calls the local LLM with a strict schema', async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      expect(body.response_format.json_schema.schema.required).toEqual(['results'])
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"results":[{"id":"1","category":"marketing","confidence":0.92}]}' } }] }),
      } as unknown as Response
    })
    const out = await judgeBatch(defaultAssistantSettings().model, [item()], f as unknown as typeof fetch)
    expect(out[0]).toEqual({ tweetId: '100', category: 'marketing', confidence: 0.92 })
  })
})

describe('content helpers', () => {
  it('pageKind detects home tabs, threads and other pages', () => {
    expect(pageKind('/home', 'For you')).toBe('foryou')
    expect(pageKind('/home', '正在关注')).toBe('following')
    expect(pageKind('/home', null)).toBe('foryou')
    expect(pageKind('/alice_demo/status/123', null)).toBe('thread')
    expect(pageKind('/search', null)).toBe('other')
    expect(pageKind('/alice_demo', null)).toBe('other')
  })

  it('changedLedgerHandles lists accounts whose totals changed', () => {
    expect(
      changedLedgerHandles({ ledger: { a: { total: 1 }, b: { total: 2 } } }, { ledger: { a: { total: 1 }, b: { total: 3 }, c: { total: 1 } } }),
    ).toEqual(['b', 'c'])
  })

  it('parseCommunityDocument accepts JSON and line lists', () => {
    expect(parseCommunityDocument('["@Spam_One","bad handle!"]')).toEqual(['spam_one'])
    expect(parseCommunityDocument('{"accounts":[{"handle":"spam_two"}]}')).toEqual(['spam_two'])
    expect(parseCommunityDocument('# list\n@spam_three, reason\nspam_four')).toEqual(['spam_three', 'spam_four'])
  })
})
