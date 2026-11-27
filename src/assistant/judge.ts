/**
 * 本地 LLM 判别五类垃圾（Qwen3-4B-Instruct，温度 0，JSON Schema 锁定输出）。
 */
import { chatJson } from './model'
import type { JunkCategory, ModelSettings, TimelineItem } from './types'

export const JUDGE_BATCH_SIZE = 10

export interface JudgeResult {
  tweetId: string
  category: JunkCategory | null
  confidence: number
}

const SYSTEM = `你是 X (Twitter) 时间线的垃圾内容过滤器。逐条判断推文属于哪一类，只能选下列之一：
- marketing：营销引流、带货、卖课、推广返佣、"私信/评论区领取"、拉人进群、空投拉新
- clickbait：标题党、情绪勒索、制造焦虑、故意引战、"不转不是…"
- vague：故弄玄虚、没有信息量的谜语人帖，如"懂的都懂""大的要来了""有些事不能说"
- reply_spam：仅用于评论区回复：无意义附和、机器人复读、刷存在感、纯表情刷屏、"Great post!"、借评论推销
- none：正常内容（观点、信息、分享、讨论、玩笑都算正常）
宁可放过，不要误杀：拿不准就选 none 并给低置信度。confidence 为 0 到 1。`

const SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          category: { type: 'string', enum: ['marketing', 'clickbait', 'vague', 'reply_spam', 'none'] },
          confidence: { type: 'number' },
        },
        required: ['id', 'category', 'confidence'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
}

export function buildJudgePrompt(items: TimelineItem[]): string {
  const rows = items.map((it, i) => ({
    id: String(i + 1),
    where: it.surface === 'reply' ? '评论区回复' : '时间线',
    author: `@${it.handle}`,
    text: [it.text, it.quotedText ? `[引用] ${it.quotedText}` : ''].filter(Boolean).join('\n').slice(0, 500),
  }))
  return `判断下面 ${rows.length} 条推文，按 id 返回 results：\n${JSON.stringify(rows, null, 0)}`
}

export function parseJudge(raw: unknown, items: TimelineItem[]): JudgeResult[] {
  const list = Array.isArray(raw) ? raw : ((raw as { results?: unknown[] } | null)?.results ?? [])
  const byId = new Map<string, { category?: string; confidence?: number }>()
  for (const r of list as Record<string, unknown>[]) {
    if (r && typeof r === 'object') byId.set(String(r.id ?? ''), r as { category?: string; confidence?: number })
  }
  return items.map((it, i) => {
    const r = byId.get(String(i + 1))
    const cat = String(r?.category ?? 'none')
    let category: JunkCategory | null = (['marketing', 'clickbait', 'vague', 'reply_spam'] as string[]).includes(cat)
      ? (cat as JunkCategory)
      : null
    // reply_spam 只对评论区有效
    if (category === 'reply_spam' && it.surface !== 'reply') category = null
    const confidence = Math.min(1, Math.max(0, Number(r?.confidence) || 0))
    return { tweetId: it.tweetId, category, confidence: category ? confidence : 0 }
  })
}

export async function judgeBatch(cfg: ModelSettings, items: TimelineItem[], fetchImpl?: typeof fetch): Promise<JudgeResult[]> {
  if (!items.length) return []
  const raw = await chatJson(cfg, {
    system: SYSTEM,
    user: buildJudgePrompt(items),
    schemaName: 'junk_judge',
    schema: SCHEMA,
    maxTokens: 60 * items.length + 80,
    fetchImpl,
  })
  return parseJudge(raw, items)
}
