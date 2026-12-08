/**
 * Identical CJK + Latin tokenizer to `src/search/tokenizer.ts` (ADR-0003).
 * Uses Intl.Segmenter('zh', { granularity: 'word' }) with NFKC + lowercase normalization.
 */
let segmenter: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (segmenter !== undefined) return segmenter
  try {
    segmenter =
      typeof Intl !== 'undefined' && 'Segmenter' in Intl
        ? new Intl.Segmenter('zh', { granularity: 'word' })
        : null
  } catch {
    segmenter = null
  }
  return segmenter
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/

export function tokenize(text: string): string[] {
  if (!text) return []
  const norm = text.normalize('NFKC').toLowerCase()
  const seg = getSegmenter()
  const out: string[] = []
  if (seg) {
    for (const s of seg.segment(norm)) {
      if (s.isWordLike) out.push(s.segment)
    }
    return out
  }
  for (const part of norm.split(/[^\p{L}\p{N}_]+/u)) {
    if (!part) continue
    if (CJK.test(part)) for (const ch of part) out.push(ch)
    else out.push(part)
  }
  return out
}

/** Build safe FTS5 MATCH expression from user query tokens (prefix match on last token). */
export function buildFtsMatchQuery(rawQuery: string): { matchExpr: string; tokens: string[] } {
  const tokens = tokenize(rawQuery)
    .map((t) => t.replace(/["'*^:()]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12)
  if (!tokens.length) return { matchExpr: '', tokens: [] }
  const parts = tokens.map((tok, idx) => {
    const escaped = tok.replace(/"/g, '""')
    // Prefix match on Latin/number tokens >= 2 chars (or last token) for fluid type-ahead
    const isAsciiWord = /^[a-z0-9_]+$/.test(escaped)
    if (isAsciiWord && (escaped.length >= 2 || idx === tokens.length - 1)) {
      return `"${escaped}"*`
    }
    return `"${escaped}"`
  })
  return { matchExpr: parts.join(' AND '), tokens }
}
