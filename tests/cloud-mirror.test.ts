import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import { buildFullBackup } from '@/backup/full'
import { isMirrorEligiblePost, toMirrorPayload } from '@/cloud/mirror-contract'
import {
  enqueueCloudDeletes,
  enqueueCloudUpserts,
  flushCloudMirrorQueue,
  readCloudQueue,
} from '@/cloud/sync-queue'
import { DEFAULT_SETTINGS, STORAGE_KEYS, type Post } from '@/shared/types'

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    tweet_id: '1001',
    sort_index: '00000000000000001001',
    user_id: 'u1',
    screen_name: 'alice',
    name: 'Alice',
    avatar: 'https://pbs.twimg.com/a.jpg',
    created_at: 1730000000000,
    text: '分享一套 AI 工作流与量化副业实践笔记',
    lang: 'zh',
    urls: [],
    media: [],
    metrics: { replies: 1, retweets: 2, likes: 42, quotes: 0, bookmarks: 15, views: 1200 },
    has_image: 0,
    has_video: 0,
    has_link: 0,
    has_quote: 0,
    folder: 'AI工具与工作流',
    tags: ['AI', '量化'],
    status: 'active',
    saved_at: 1730000100000,
    sync_run: 'run1',
    url: 'https://x.com/alice/status/1001',
    source: 'bookmark',
    ...overrides,
  }
}

describe('Cloud Mirror contract & sync queue', () => {
  const store: Record<string, unknown> = {}
  const alarmsCreated: string[] = []

  beforeEach(async () => {
    for (const k of Object.keys(store)) delete store[k]
    alarmsCreated.length = 0
    await db.posts.clear()

    store[STORAGE_KEYS.settings] = {
      ...DEFAULT_SETTINGS,
      cloudMirror: {
        enabled: true,
        endpoint: 'https://mirror.example.workers.dev/',
        syncApiKey: 'sync-secret-123',
        autoSync: true,
      },
    }

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(store, obj)
          }),
        },
      },
      alarms: {
        create: vi.fn(async (name: string) => {
          alarmsCreated.push(name)
        }),
      },
    })
  })

  it('filters strictly to active bookmark Hot Library posts', () => {
    expect(isMirrorEligiblePost(makePost({ source: 'bookmark', status: 'active' }))).toBe(true)
    expect(isMirrorEligiblePost(makePost({ source: 'bookmark', status: 'tweet_deleted' }))).toBe(true)
    expect(isMirrorEligiblePost(makePost({ source: 'bookmark', status: 'unbookmarked' }))).toBe(false)
    expect(isMirrorEligiblePost(makePost({ source: 'timeline', status: 'active' }))).toBe(false)
  })

  it('builds pre-tokenized CJK + Latin payload with TLDR & note flags', () => {
    const post = makePost({
      note: '回头复盘',
      tldr: {
        summary: '用轻量工作流提效',
        points: ['自动化抓取', '离线摘要'],
        model: 'flash',
        generated_at: 1730000200000,
        source_hash: 'abcd',
      },
    })
    const payload = toMirrorPayload(post, 1730000300000)
    expect(payload.has_tldr).toBe(1)
    expect(payload.has_note).toBe(1)
    expect(payload.search_tokens).toContain('量化')
    expect(payload.search_tokens).toContain('副业')
    expect(payload.search_tokens).toContain('ai')
    expect(payload.search_tokens).toContain('回头')
    expect(payload.search_tokens).toContain('摘要')
  })

  it('coalesces upsert and delete queues cleanly and schedules debounced alarm', async () => {
    await enqueueCloudUpserts(['1', '2', '2'])
    await enqueueCloudDeletes(['2', '3'])
    let q = await readCloudQueue()
    expect(q.upserts).toEqual(['1'])
    expect(q.deletes).toEqual(['2', '3'])

    await enqueueCloudUpserts(['3'])
    q = await readCloudQueue()
    expect(q.upserts).toEqual(['1', '3'])
    expect(q.deletes).toEqual(['2'])
    expect(alarmsCreated.length).toBeGreaterThan(0)
  })

  it('flushes upserts, demotes unbookmarked/missing IDs to deletes, and retries on failure', async () => {
    await db.posts.bulkPut([
      makePost({ tweet_id: '101', status: 'active' }),
      makePost({ tweet_id: '102', status: 'unbookmarked' }),
    ])
    await enqueueCloudUpserts(['101', '102', '999'])

    const calls: { url: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
        if (url.endsWith('/api/sync/stats')) {
          return new Response(JSON.stringify({ ok: true, count: 1, tldr_count: 0, note_count: 0, long_form_count: 0, x_article_count: 0, last_synced_at: Date.now() }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    const st = await flushCloudMirrorQueue()
    expect(st.status).toBe('idle')
    expect(st.pendingUpserts).toBe(0)
    expect(st.pendingDeletes).toBe(0)
    expect(calls.some((c) => c.url.endsWith('/api/sync/upsert'))).toBe(true)
    const delCall = calls.find((c) => c.url.endsWith('/api/sync/delete'))
    expect(delCall?.body).toEqual({ tweet_ids: ['102', '999'] })

    // Simulate network failure -> queue must be preserved for retry
    await enqueueCloudUpserts(['101'])
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'offline' }), { status: 503 })),
    )
    const failed = await flushCloudMirrorQueue()
    expect(failed.status).toBe('error')
    expect(failed.pendingUpserts).toBe(1)
    expect((await readCloudQueue()).upserts).toEqual(['101'])
  })

  it('strips cloudMirror.syncApiKey from full backups unless includeSecrets is true', () => {
    const backupNoSecrets = buildFullBackup({
      includeSecrets: false,
      strike: {},
      posts: [],
      folders: [],
      storage: {
        settings: {
          cloudMirror: {
            enabled: true,
            endpoint: 'https://mirror.example.workers.dev',
            syncApiKey: 'super-secret-sync-key',
            autoSync: true,
          },
        },
      },
    })
    expect(backupNoSecrets.storage.settings.cloudMirror.syncApiKey).toBe('')
    expect(backupNoSecrets.omittedSecrets).toContain('cloudMirrorKey')

    const backupWithSecrets = buildFullBackup({
      includeSecrets: true,
      strike: {},
      posts: [],
      folders: [],
      storage: {
        settings: {
          cloudMirror: {
            enabled: true,
            endpoint: 'https://mirror.example.workers.dev',
            syncApiKey: 'super-secret-sync-key',
            autoSync: true,
          },
        },
      },
    })
    expect(backupWithSecrets.storage.settings.cloudMirror.syncApiKey).toBe('super-secret-sync-key')
  })
})
