import { describe, expect, it, vi } from 'vitest'
import { defaultAssistantSettings, sanitizeAssistantSettings } from '@/assistant/settings'
import { chatJson, checkModels, extractJson } from '@/assistant/model'

const CFG = defaultAssistantSettings().model

function res(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

describe('sanitizeAssistantSettings', () => {
  it('fills defaults and drops unknown fields', () => {
    const s = sanitizeAssistantSettings({ foo: 1, noise: { strikeThreshold: 5, bogus: true } })
    expect(s.noise.strikeThreshold).toBe(5)
    expect((s as any).foo).toBeUndefined()
    expect((s.noise as any).bogus).toBeUndefined()
    expect(s.model.llmModel).toBe('qwen3-4b-instruct')
  })

  it('rejects remote endpoints and clamps thresholds', () => {
    const s = sanitizeAssistantSettings({
      model: { endpoint: 'https://api.example.com/v1' },
      copilot: { highlightThreshold: 0.5, foldThreshold: 0.6 },
      autopilot: { dailyCap: 999, minGapMs: 10, maxMinutes: 60, folder: 'timeline:@x' },
    })
    expect(s.model.endpoint).toBe('http://127.0.0.1:1234/v1')
    expect(s.copilot.foldThreshold).toBeLessThan(s.copilot.highlightThreshold)
    expect(s.autopilot.dailyCap).toBe(50)
    expect(s.autopilot.minGapMs).toBe(3000)
    expect(s.autopilot.maxMinutes).toBe(15)
    expect(s.autopilot.folder).toBe('auto-foryou')
  })

  it('normalizes block lists and community urls', () => {
    const s = sanitizeAssistantSettings({
      blockWords: [' 币圈 ', '币圈', ''],
      blockAuthors: ['@Alice_Demo', 'bad handle!', 'alice_demo'],
      community: { urls: ['http://insecure.example', 'https://ok.example/list.txt'] },
    })
    expect(s.blockWords).toEqual(['币圈'])
    expect(s.blockAuthors).toEqual(['alice_demo'])
    expect(s.community.urls).toEqual(['https://ok.example/list.txt'])
  })
})

describe('extractJson', () => {
  it('strips think blocks and code fences', () => {
    expect(extractJson('<think>hmm</think>```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('结果如下：[{"id":"1"}] 完')).toEqual([{ id: '1' }])
  })
})

describe('checkModels', () => {
  it('reports which models are loaded', async () => {
    const f = vi.fn(async () => res(200, { data: [{ id: 'text-embedding-bge-m3' }, { id: 'qwen3-4b-instruct-2507' }] }))
    const h = await checkModels(CFG, f as unknown as typeof fetch)
    expect(h).toMatchObject({ ok: true, embedReady: true, llmReady: true })
  })

  it('fails soft when LM Studio is down', async () => {
    const f = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const h = await checkModels(CFG, f as unknown as typeof fetch)
    expect(h.ok).toBe(false)
    expect(h.error).toContain('ECONNREFUSED')
  })
})

describe('chatJson', () => {
  it('sends json_schema and falls back without it on HTTP 400', async () => {
    const bodies: any[] = []
    const f = vi.fn(async (_url: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body))
      bodies.push(b)
      if (b.response_format) return res(400, { error: 'unsupported' })
      return res(200, { choices: [{ message: { content: '{"ok":true}' } }] })
    })
    const out = await chatJson(CFG, {
      system: 's',
      user: 'u',
      schemaName: 't',
      schema: { type: 'object' },
      fetchImpl: f as unknown as typeof fetch,
    })
    expect(out).toEqual({ ok: true })
    expect(bodies[0].response_format.type).toBe('json_schema')
    expect(bodies[0].temperature).toBe(0)
    expect(bodies[1].response_format).toBeUndefined()
  })
})
