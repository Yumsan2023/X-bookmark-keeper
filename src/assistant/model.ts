/**
 * 本地模型客户端（LM Studio，OpenAI 兼容）。
 * - 向量：复用 src/ai/embeddings.ts 的 embedBatch（bge-m3）
 * - LLM：/chat/completions + JSON Schema 结构化输出（Qwen3-4B-Instruct）
 * 只接受本机地址，推文文本不出本机。
 */
import { isLoopbackEndpoint } from '@/ai/classify'
import { embedBatch } from '@/ai/embeddings'
import type { ModelSettings } from './types'

const LLM_TIMEOUT_MS = 45_000

function base(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, '')
}

function assertLocal(endpoint: string) {
  if (!isLoopbackEndpoint(endpoint)) throw new Error('本地模型端点只接受 127.0.0.1 / localhost')
}

export interface ModelHealth {
  ok: boolean
  models: string[]
  embedReady: boolean
  llmReady: boolean
  error?: string
}

/** GET /models：检查 LM Studio 是否在跑、两个模型是否已加载。 */
export async function checkModels(cfg: ModelSettings, fetchImpl: typeof fetch = fetch): Promise<ModelHealth> {
  try {
    assertLocal(cfg.endpoint)
    const res = await fetchImpl(`${base(cfg.endpoint)}/models`, { signal: AbortSignal.timeout(4000) })
    if (!res.ok) return { ok: false, models: [], embedReady: false, llmReady: false, error: `HTTP ${res.status}` }
    const json = (await res.json()) as { data?: { id?: string }[] }
    const models = (json.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean)
    const has = (want: string) => models.some((id) => id.toLowerCase().includes(want.toLowerCase()))
    return { ok: true, models, embedReady: has(cfg.embedModel), llmReady: has(cfg.llmModel) }
  } catch (e) {
    return { ok: false, models: [], embedReady: false, llmReady: false, error: (e as Error).message || '无法连接本地模型' }
  }
}

export function embedTexts(cfg: ModelSettings, texts: string[], fetchImpl?: typeof fetch, signal?: AbortSignal) {
  return embedBatch({ endpoint: cfg.endpoint, model: cfg.embedModel }, texts, fetchImpl, signal)
}

/** 去掉推理模型可能输出的 <think> 块与 ```json 围栏，取出第一个 JSON 值。 */
export function extractJson(content: string): unknown {
  let s = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s)
  if (fence) s = fence[1].trim()
  try {
    return JSON.parse(s)
  } catch {
    const start = s.search(/[[{]/)
    if (start < 0) throw new Error('LLM 未返回 JSON')
    const open = s[start]
    const close = open === '[' ? ']' : '}'
    const end = s.lastIndexOf(close)
    if (end <= start) throw new Error('LLM 返回的 JSON 不完整')
    return JSON.parse(s.slice(start, end + 1))
  }
}

export interface ChatJsonOptions {
  system: string
  user: string
  schemaName: string
  schema: Record<string, unknown>
  maxTokens?: number
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

/**
 * 调本地 LLM 并返回解析后的 JSON。
 * 先用 response_format=json_schema；服务端不支持（HTTP 400）时退回普通对话再解析。
 */
export async function chatJson(cfg: ModelSettings, opts: ChatJsonOptions): Promise<unknown> {
  assertLocal(cfg.endpoint)
  if (!cfg.llmModel.trim()) throw new Error('未配置本地 LLM 模型')
  const fetchImpl = opts.fetchImpl ?? fetch
  const signal = opts.signal ?? AbortSignal.timeout(LLM_TIMEOUT_MS)
  const body = (structured: boolean) =>
    JSON.stringify({
      model: cfg.llmModel,
      temperature: 0,
      max_tokens: opts.maxTokens ?? 800,
      messages: [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.user },
      ],
      ...(structured
        ? { response_format: { type: 'json_schema', json_schema: { name: opts.schemaName, strict: true, schema: opts.schema } } }
        : {}),
    })
  const call = (structured: boolean) =>
    fetchImpl(`${base(cfg.endpoint)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body(structured),
      signal,
    })
  let res = await call(true)
  if (res.status === 400) res = await call(false)
  if (!res.ok) throw new Error(`本地 LLM HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`)
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] }
  const content = json.choices?.[0]?.message?.content ?? ''
  return extractJson(content)
}
