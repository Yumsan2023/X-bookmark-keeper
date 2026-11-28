/**
 * 搜索语法解析 (纯函数):
 *   关键词 "精确短语" -排除词
 *   from:name   since:2024-01-01   until:2024-12-31
 *   folder:名称 / folder:"My Folder" / folder:none
 *   has:image|video|link|quote|media|tldr   (-has:tldr / missing:tldr 排除已有 TLDR)
 *   tag:xxx     tag:none|untagged|无   (多个 tag: 为 AND)
 *   is:deleted|unbookmarked|active
 *   source:bookmark|timeline
 *   author:marketing|spam|常营销|常垃圾   strike:spam|marketing|any
 *   -author:marketing 排除该芯片
 */
import { authorMarkKind } from '@/strike/lib/author-flags.js'

export type AuthorMarkKind = 'marketing' | 'spam' | 'any'
export type HasKind = 'image' | 'video' | 'link' | 'quote' | 'media' | 'tldr'
export type StatusFilter = 'active' | 'tweet_deleted' | 'unbookmarked'
export type SourceFilter = 'bookmark' | 'timeline'

export interface ParsedQuery {
  terms: string[]
  phrases: string[]
  excludes: string[]
  from: string[]
  since?: number
  until?: number
  folders: string[]
  has: HasKind[]
  excludeHas?: HasKind[]
  tags: string[]
  status?: StatusFilter
  source?: SourceFilter
  /** author: / strike: chips. Multiple tokens are AND. */
  authorMarks: AuthorMarkKind[]
  excludeAuthorMarks: AuthorMarkKind[]
  warnings: string[]
}

export const NO_FOLDER = '__none__'
/** Query token for posts that have no content tags (`tag:none`). */
export const NO_TAG = '__notag__'

/** 按空白切分, 但保留引号内的内容 (含 key:"a b" 形式) */
export function splitTokens(input: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  const flush = () => {
    if (cur) out.push(cur)
    cur = ''
  }
  for (const ch of input) {
    if (quote) {
      if (ch === quote) {
        cur += ch
        quote = null
      } else cur += ch
    } else if (ch === '"' || ch === '“' || ch === '”') {
      quote = ch === '“' ? '”' : ch
      cur += '"'
    } else if (/\s/.test(ch)) flush()
    else cur += ch
  }
  flush()
  return out.map((t) => t.replace(/[“”]/g, '"'))
}

function unquote(s: string): string {
  return s.replace(/^"/, '').replace(/"$/, '').replace(/"/g, '')
}

/** 解析 YYYY-MM-DD / YYYY/MM/DD / YYYY-MM / YYYY, 返回本地时区当天(月/年)的起止毫秒 */
export function parseDateToken(s: string): { start: number; end: number } | null {
  const m = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/.exec(s.trim())
  if (!m) return null
  const y = +m[1]
  const mo = m[2] ? +m[2] : undefined
  const d = m[3] ? +m[3] : undefined
  if (mo !== undefined && (mo < 1 || mo > 12)) return null
  if (d !== undefined && (d < 1 || d > 31)) return null
  let start: Date
  let end: Date
  if (d !== undefined) {
    start = new Date(y, mo! - 1, d)
    end = new Date(y, mo! - 1, d + 1)
  } else if (mo !== undefined) {
    start = new Date(y, mo - 1, 1)
    end = new Date(y, mo, 1)
  } else {
    start = new Date(y, 0, 1)
    end = new Date(y + 1, 0, 1)
  }
  if (Number.isNaN(start.getTime())) return null
  return { start: start.getTime(), end: end.getTime() - 1 }
}

export function parseQuery(input: string): ParsedQuery {
  const q: ParsedQuery = {
    terms: [],
    phrases: [],
    excludes: [],
    from: [],
    folders: [],
    has: [],
    excludeHas: [],
    tags: [],
    authorMarks: [],
    excludeAuthorMarks: [],
    warnings: [],
  }
  for (const raw of splitTokens(input ?? '')) {
    let tok = raw
    let negate = false
    if (tok.startsWith('-') && tok.length > 1) {
      negate = true
      tok = tok.slice(1)
    }
    const m = /^(from|since|until|folder|has|missing|tag|is|source|author|strike):(.*)$/i.exec(tok)
    if (m && (!negate || m[1].toLowerCase() === 'author' || m[1].toLowerCase() === 'strike' || m[1].toLowerCase() === 'has')) {
      const key = m[1].toLowerCase()
      const val = unquote(m[2])
      if (!val) continue
      switch (key) {
        case 'from':
          q.from.push(val.replace(/^@/, '').toLowerCase())
          break
        case 'since': {
          const d = parseDateToken(val)
          if (d) q.since = q.since === undefined ? d.start : Math.max(q.since, d.start)
          else q.warnings.push(`since:${val}`)
          break
        }
        case 'until': {
          const d = parseDateToken(val)
          if (d) q.until = q.until === undefined ? d.end : Math.min(q.until, d.end)
          else q.warnings.push(`until:${val}`)
          break
        }
        case 'folder':
          q.folders.push(/^(none|unfiled|无)$/i.test(val) ? NO_FOLDER : val)
          break
        case 'has':
        case 'missing': {
          const v = val.toLowerCase()
          let kind: HasKind | null = null
          if (v === 'image' || v === 'images' || v === 'photo') kind = 'image'
          else if (v === 'video' || v === 'videos') kind = 'video'
          else if (v === 'link' || v === 'links' || v === 'url') kind = 'link'
          else if (v === 'quote') kind = 'quote'
          else if (v === 'media') kind = 'media'
          else if (v === 'tldr' || v === 'summary' || v === '摘要') kind = 'tldr'
          if (!kind) q.warnings.push(`${key}:${val}`)
          else if (key === 'missing' || negate) (q.excludeHas ??= []).push(kind)
          else q.has.push(kind)
          break
        }
        case 'tag':
          q.tags.push(/^(none|untagged|empty|无|无标签)$/i.test(val) ? NO_TAG : val.replace(/^#/, ''))
          break
        case 'is': {
          const v = val.toLowerCase()
          if (v === 'deleted') q.status = 'tweet_deleted'
          else if (v === 'unbookmarked' || v === 'removed') q.status = 'unbookmarked'
          else if (v === 'active') q.status = 'active'
          else q.warnings.push(`is:${val}`)
          break
        }
        case 'source': {
          const v = val.toLowerCase()
          if (v === 'bookmark' || v === 'bookmarks') q.source = 'bookmark'
          else if (v === 'timeline' || v === 'tweets' || v === 'posts') q.source = 'timeline'
          else q.warnings.push(`source:${val}`)
          break
        }
        case 'author':
        case 'strike': {
          const kind = authorMarkKind(val) as AuthorMarkKind | ''
          if (!kind) q.warnings.push(`${key}:${val}`)
          else if (negate) q.excludeAuthorMarks.push(kind)
          else q.authorMarks.push(kind)
          break
        }
      }
      continue
    }
    // 普通词 / 短语
    const isPhrase = tok.startsWith('"')
    const text = unquote(tok).trim()
    if (!text) continue
    if (negate) q.excludes.push(text.toLowerCase())
    else if (isPhrase) q.phrases.push(text)
    else q.terms.push(text)
  }
  return q
}

export function isEmptyQuery(q: ParsedQuery): boolean {
  return !q.terms.length && !q.phrases.length
}
