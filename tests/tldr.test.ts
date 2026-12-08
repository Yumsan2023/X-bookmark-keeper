import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db/db'
import { clearAll, mergePost } from '@/db/posts'
import {
  applyTldrPatch,
  buildPendingTldrQueue,
  classifyTldrEligibility,
  clearPostTldr,
  computeSourceHash,
  extractEffectiveText,
  parseTldrPatchText,
  saveUserTldr,
  setTldrLocked,
  TLDR_PATCH_FORMAT,
  TLDR_QUEUE_FORMAT,
} from '@/db/tldr'
import { postToMarkdown } from '@/export/markdown'
import { buildNotionPagePayload, buildNotionQuotePayload } from '@/export/notion'
import { postsToSelfContainedHtml } from '@/export/html'
import { SearchEngine } from '@/search/engine'
import { parseQuery } from '@/search/query-parser'
import type { Post } from '@/shared/types'

function makePost(overrides: Partial<Post> & { tweet_id: string }): Post {
  return {
    sort_index: '00000000000000000100',
    user_id: 'u1',
    screen_name: 'alice',
    name: 'Alice',
    avatar: '',
    created_at: 1700000000000,
    text: 'hello',
    lang: 'en',
    urls: [],
    media: [],
    metrics: { replies: 0, retweets: 0, likes: 10, quotes: 0, bookmarks: 5, views: 100 },
    has_image: 0,
    has_video: 0,
    has_link: 0,
    has_quote: 0,
    folder: '',
    tags: [],
    status: 'active',
    saved_at: 1700000000000,
    sync_run: 'r1',
    url: `https://x.com/alice/status/${overrides.tweet_id}`,
    source: 'bookmark',
    accounts: ['me'],
    ...overrides,
  }
}

describe('Long-form TLDR domain & patch pipeline', () => {
  beforeEach(async () => {
    await clearAll()
  })

  it('computes deterministic FNV-1a 64-bit source_hash matching Python', () => {
    // Known FNV-1a 64-bit test vectors
    expect(computeSourceHash('')).toBe('cbf29ce484222325')
    expect(computeSourceHash('hello')).toBe('a430d84680aabd0b')
    const zh = computeSourceHash('标题：测试\n\n这是一段用于验证前后端一致性的中文文本。')
    expect(zh).toMatch(/^[0-9a-f]{16}$/)
    expect(computeSourceHash('标题：测试\n\n这是一段用于验证前后端一致性的中文文本。')).toBe(zh)
  })

  it('classifies Long-form Bookmark eligibility and skips unrepaired X Articles < 400 chars', () => {
    const shortPost = makePost({ tweet_id: 'short', text: 'a'.repeat(300) })
    expect(classifyTldrEligibility(shortPost).eligible).toBe(false)
    expect(classifyTldrEligibility(shortPost).reason).toBe('too_short')

    const unrepairedArticle = makePost({
      tweet_id: 'unrepaired',
      has_article: 1,
      article_title: 'Deep Dive on Agents',
      text: 'Check out my new X article https://t.co/abc',
    })
    const unrepairedElig = classifyTldrEligibility(unrepairedArticle)
    expect(unrepairedElig.eligible).toBe(false)
    expect(unrepairedElig.reason).toBe('unrepaired_x_article')

    const repairedArticle = makePost({
      tweet_id: 'repaired',
      has_article: 1,
      article_title: 'Deep Dive on Agents',
      text: 'x'.repeat(450),
    })
    const repairedElig = classifyTldrEligibility(repairedArticle)
    expect(repairedElig.eligible).toBe(true)
    expect(repairedElig.tier).toBe('flash_lite')

    const longPostLite = makePost({ tweet_id: 'lite', text: 'w'.repeat(700) })
    expect(classifyTldrEligibility(longPostLite)).toMatchObject({ eligible: true, tier: 'flash_lite' })

    const longPostFlash = makePost({ tweet_id: 'flash', text: 'w'.repeat(2100) })
    expect(classifyTldrEligibility(longPostFlash)).toMatchObject({ eligible: true, tier: 'flash' })
  })

  it('builds Pending TLDR Queue skipping covered/locked items and re-queuing stale source_hash', () => {
    const freshText = 'a'.repeat(700)
    const freshHash = computeSourceHash(freshText)
    const pFresh = makePost({
      tweet_id: 'fresh',
      text: freshText,
      tldr: { summary: '已有摘要', points: ['p1', 'p2'], model: 'flash_lite', generated_at: 1, source_hash: freshHash },
    })
    const pStale = makePost({
      tweet_id: 'stale',
      text: 'b'.repeat(900),
      tldr: { summary: '旧摘要', points: ['old'], model: 'flash_lite', generated_at: 1, source_hash: '0000000000000000' },
    })
    const pLocked = makePost({
      tweet_id: 'locked',
      text: 'c'.repeat(2200),
      tldr: {
        summary: '人工精修摘要',
        points: ['手写要点'],
        model: 'manual',
        generated_at: 1,
        source_hash: '0000000000000000',
        edited_by_user: true,
      },
    })
    const pUnrepaired = makePost({ tweet_id: 'unrep', has_article: 1, text: 'teaser only' })
    const pNew = makePost({ tweet_id: 'new', text: 'd'.repeat(2500) })

    const queue = buildPendingTldrQueue([pFresh, pStale, pLocked, pUnrepaired, pNew])
    expect(queue.format).toBe(TLDR_QUEUE_FORMAT)
    expect(queue.items.map((x) => x.tweet_id)).toEqual(['stale', 'new'])
    expect(queue.stats).toMatchObject({
      queued: 2,
      queued_flash_lite: 1,
      queued_flash: 1,
      skipped_unrepaired_xarticles: 1,
      skipped_already_covered: 1,
      skipped_locked: 1,
    })
    expect(queue.unrepaired_x_articles.map((x) => x.tweet_id)).toEqual(['unrep'])
  })

  it('parses both JSON envelope and JSONL checkpoint TLDR patches', () => {
    const jsonEnvelope = JSON.stringify({
      format: TLDR_PATCH_FORMAT,
      version: 1,
      generated_at: '2026-11-27T00:00:00Z',
      items: [{ tweet_id: '1', summary: '结论1', points: ['a', 'b'], model: 'flash_lite', generated_at: 100, source_hash: 'abc' }],
    })
    const r1 = parseTldrPatchText(jsonEnvelope)
    expect(r1.ok).toBe(true)
    if (r1.ok) expect(r1.items).toHaveLength(1)

    const jsonl = [
      JSON.stringify({ tweet_id: '1', summary: '旧版', points: ['a'], model: 'flash_lite', generated_at: 100, source_hash: 'abc' }),
      JSON.stringify({ tweet_id: '1', summary: '新版去重', points: ['a', 'b'], model: 'flash', generated_at: 200, source_hash: 'abc' }),
      JSON.stringify({ tweet_id: '2', summary: '结论2', points: ['x', 'y'], model: 'flash', generated_at: 200, source_hash: 'def' }),
    ].join('\n')
    const r2 = parseTldrPatchText(jsonl)
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.items).toHaveLength(2)
      expect(r2.items.find((x) => x.tweet_id === '1')?.summary).toBe('新版去重')
    }
  })

  it('applies TLDR patch non-destructively, preserving Note and Locked TLDRs', async () => {
    const p1 = makePost({ tweet_id: 'p1', text: 'a'.repeat(700), note: '我的私人笔记' })
    const p2 = makePost({ tweet_id: 'p2', text: 'b'.repeat(700) })
    await db.posts.bulkPut([p1, p2])

    // First import applies both
    const h1 = computeSourceHash(extractEffectiveText(p1))
    const h2 = computeSourceHash(extractEffectiveText(p2))
    const rep1 = await applyTldrPatch([
      { tweet_id: 'p1', summary: '第一版p1', points: ['要1', '要2'], model: 'flash_lite', generated_at: 10, source_hash: h1 },
      { tweet_id: 'p2', summary: '第一版p2', points: ['要A', '要B'], model: 'flash_lite', generated_at: 10, source_hash: h2 },
      { tweet_id: 'missing', summary: '不存在', points: ['x'], model: 'flash_lite', generated_at: 10, source_hash: '0' },
    ])
    expect(rep1).toMatchObject({ applied: 2, notFound: 1, skippedExisting: 0, skippedLocked: 0 })

    // Note is untouched
    const saved1 = await db.posts.get('p1')
    expect(saved1?.note).toBe('我的私人笔记')
    expect(saved1?.tldr?.summary).toBe('第一版p1')

    // User manually edits p1 -> Locked TLDR
    await saveUserTldr('p1', '人工修改p1', ['人工要点'])

    // Second import with overwriteExisting=true: updates p2, protects locked p1!
    const rep2 = await applyTldrPatch(
      [
        { tweet_id: 'p1', summary: '试图覆盖锁定', points: ['nope'], model: 'flash', generated_at: 20, source_hash: h1 },
        { tweet_id: 'p2', summary: '升级版p2', points: ['新1', '新2'], model: 'flash', generated_at: 20, source_hash: h2 },
      ],
      { overwriteExisting: true },
    )
    expect(rep2).toMatchObject({ applied: 1, skippedLocked: 1 })
    expect((await db.posts.get('p1'))?.tldr?.summary).toBe('人工修改p1')
    expect((await db.posts.get('p2'))?.tldr?.summary).toBe('升级版p2')

    // Unlock and clear helpers
    await setTldrLocked('p1', false)
    expect((await db.posts.get('p1'))?.tldr?.edited_by_user).toBe(false)
    await clearPostTldr('p2')
    expect((await db.posts.get('p2'))?.tldr).toBeUndefined()
  })

  it('preserves tldr during bookmark sync mergePost', () => {
    const existing = makePost({
      tweet_id: 'sync1',
      text: 'long text '.repeat(80),
      tldr: { summary: '保留摘要', points: ['p1'], model: 'flash', generated_at: 1, source_hash: 'h' },
    })
    const merged = mergePost(existing, existing, 'run-2')
    expect(merged.tldr?.summary).toBe('保留摘要')
  })

  it('supports has:tldr, missing:tldr, and Chinese TLDR search over English posts', () => {
    const q1 = parseQuery('has:tldr -has:video')
    expect(q1.has).toEqual(['tldr'])
    expect(q1.excludeHas).toEqual(['video'])

    const q2 = parseQuery('missing:tldr')
    expect(q2.excludeHas).toEqual(['tldr'])

    const pWith = makePost({
      tweet_id: 'en1',
      text: 'Building reliable distributed consensus systems with Raft and Paxos in production environments.',
      tldr: {
        summary: '用 Raft 构建高可用分布式共识系统的实战指南',
        points: ['日志复制与选主机制', '网络分区下的脑裂防护'],
        model: 'flash_lite',
        generated_at: 1,
        source_hash: 'abc',
      },
    })
    const pWithout = makePost({ tweet_id: 'en2', text: 'Another English tweet without summary.' })
    const engine = new SearchEngine([pWith, pWithout])

    expect(engine.search({ query: '分布式共识' }).hits.map((h) => h.post.tweet_id)).toEqual(['en1'])
    expect(engine.search({ query: 'has:tldr' }).hits.map((h) => h.post.tweet_id)).toEqual(['en1'])
    expect(engine.search({ query: 'missing:tldr' }).hits.map((h) => h.post.tweet_id)).toEqual(['en2'])
  })

  it('includes TLDR in Markdown, Notion, and self-contained HTML exports', () => {
    const post = makePost({
      tweet_id: 'exp1',
      text: 'Original long body text.',
      tldr: {
        summary: '核心结论一句话',
        points: ['第一要点', '第二要点'],
        model: 'flash',
        generated_at: 1,
        source_hash: 'abc',
      },
    })

    const md = postToMarkdown(post)
    expect(md).toContain('> **TL;DR**: 核心结论一句话')
    expect(md).toContain('> - 第一要点')

    const notionPage = buildNotionPagePayload(post, 'db-1') as { children: Array<{ type: string; callout?: { rich_text: Array<{ text: { content: string } }> } }> }
    expect(notionPage.children.some((b) => b.type === 'callout' && b.callout?.rich_text[0]?.text.content.includes('TL;DR：核心结论一句话'))).toBe(true)

    const notionQuote = buildNotionQuotePayload({ post, databaseId: 'db-1', quoteText: 'quote', annotation: 'note' }) as {
      children: Array<{ type: string; callout?: { rich_text: Array<{ text: { content: string } }> } }>
    }
    expect(notionQuote.children.some((b) => b.type === 'callout' && b.callout?.rich_text[0]?.text.content.includes('TL;DR：核心结论一句话'))).toBe(true)

    const html = postsToSelfContainedHtml([post])
    expect(html).toContain('核心结论一句话')
    expect(html).toContain('class="tldr"')
  })
})
