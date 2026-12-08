/**
 * Long-form Bookmark TLDR domain helpers:
 * - Deterministic effective text extraction & FNV-1a 64-bit source_hash (matches Python data-pipeline/05_batch_tldr.py)
 * - Eligibility classification (Long-form Bookmark >= 600 chars or repaired X Article >= 400 chars; >= 2000 chars -> flash tier)
 * - Pending TLDR Queue export (lightweight incremental payload for offline Antigravity batch runners)
 * - TLDR Patch parsing (JSON envelope or JSONL) & non-destructive IndexedDB merge respecting Locked TLDRs
 */
import type { Post, PostTldr } from '@/shared/types'
import { postSource } from '@/shared/types'
import { bumpDbVersion } from '@/shared/storage'
import { enqueueCloudUpserts } from '@/cloud/sync-queue'
import { db } from './db'
import { invalidateStubCache } from './query'

async function safeBumpDbVersion(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await bumpDbVersion()
  }
}

export const TLDR_QUEUE_FORMAT = 'x-toolkit-tldr-queue' as const
export const TLDR_PATCH_FORMAT = 'x-toolkit-tldr-patch' as const
export const TLDR_SCHEMA_VERSION = 1 as const

export const LONG_FORM_MIN_CHARS = 600
export const X_ARTICLE_UNREPAIRED_MIN_CHARS = 400
export const FLASH_TIER_MIN_CHARS = 2000

export type TldrModelTier = 'flash_lite' | 'flash'

export interface TldrEligibility {
  eligible: boolean
  reason?: 'not_bookmark' | 'inactive' | 'unrepaired_x_article' | 'too_short'
  tier?: TldrModelTier
  isXArticle: boolean
  charCount: number
  effectiveText: string
}

export interface PendingTldrQueueItem {
  tweet_id: string
  screen_name: string
  name: string
  url: string
  lang: string
  folder: string
  article_title: string
  is_x_article: boolean
  char_count: number
  recommended_tier: TldrModelTier
  source_hash: string
  effective_text: string
}

export interface UnrepairedXArticleItem {
  tweet_id: string
  screen_name: string
  url: string
  article_title: string
  char_count: number
}

export interface PendingTldrQueueFile {
  format: typeof TLDR_QUEUE_FORMAT
  version: typeof TLDR_SCHEMA_VERSION
  exported_at: string
  stats: {
    total_scanned: number
    queued: number
    queued_flash_lite: number
    queued_flash: number
    skipped_unrepaired_xarticles: number
    skipped_already_covered: number
    skipped_locked: number
  }
  items: PendingTldrQueueItem[]
  unrepaired_x_articles: UnrepairedXArticleItem[]
}

export interface TldrPatchItem {
  tweet_id: string
  summary: string
  points: string[]
  model: string
  generated_at: number
  source_hash: string
}

export interface TldrPatchFile {
  format: typeof TLDR_PATCH_FORMAT
  version: typeof TLDR_SCHEMA_VERSION
  generated_at: string
  runner?: string
  items: TldrPatchItem[]
}

export interface TldrMergeOptions {
  /** Overwrite non-locked posts that already have a fresh TLDR (e.g. model upgrade). Default false. */
  overwriteExisting?: boolean
  /** Overwrite user-edited Locked TLDRs. Default false. */
  overwriteLocked?: boolean
}

export interface TldrMergeReport {
  totalInPatch: number
  applied: number
  updatedStale: number
  skippedExisting: number
  skippedLocked: number
  notFound: number
  invalid: number
}

/** True when a post carries a valid non-empty TLDR. */
export function hasTldr(post: Pick<Post, 'tldr'>): boolean {
  return !!(post.tldr && typeof post.tldr.summary === 'string' && post.tldr.summary.trim().length > 0)
}

/** True when a post is an X Article (direct or quoted). */
export function isXArticlePost(post: Pick<Post, 'has_article' | 'article_title' | 'quoted' | 'tags'>): boolean {
  return (
    post.has_article === 1 ||
    !!post.article_title?.trim() ||
    !!(post.quoted?.article_title?.trim() || post.quoted?.article_id?.trim()) ||
    (post.tags ?? []).includes('X文章')
  )
}

/**
 * Extract the canonical combined text used for TLDR eligibility, hashing, and summarization.
 * Must stay identical to `extract_effective_text()` in `data-pipeline/05_batch_tldr.py`.
 */
export function extractEffectiveText(
  post: Pick<Post, 'article_title' | 'text' | 'thread' | 'quoted'>,
): string {
  const parts: string[] = []
  const title = (post.article_title ?? '').trim()
  if (title) parts.push(`标题：${title}`)
  const body = (post.text ?? '').trim()
  if (body) parts.push(body)
  for (const item of post.thread ?? []) {
    const t = (item?.text ?? '').trim()
    if (t) parts.push(t)
  }
  const quotedArticleText = (post.quoted?.article_text ?? '').trim()
  if (quotedArticleText) {
    const qTitle = (post.quoted?.article_title ?? '').trim()
    parts.push(qTitle ? `引用文章《${qTitle}》：\n${quotedArticleText}` : `引用文章：\n${quotedArticleText}`)
  }
  return parts.join('\n\n').trim()
}

/**
 * Deterministic synchronous 64-bit FNV-1a hex hash over UTF-8 bytes.
 * Produces the exact same 16-char lowercase hex string as Python `compute_source_hash()`.
 */
export function computeSourceHash(effectiveText: string): string {
  const bytes = new TextEncoder().encode(effectiveText)
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i])
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, '0')
}

export function classifyTldrEligibility(post: Post): TldrEligibility {
  const isXArticle = isXArticlePost(post)
  const effectiveText = extractEffectiveText(post)
  const charCount = effectiveText.length
  if (postSource(post) !== 'bookmark') {
    return { eligible: false, reason: 'not_bookmark', isXArticle, charCount, effectiveText }
  }
  if (post.status !== 'active') {
    return { eligible: false, reason: 'inactive', isXArticle, charCount, effectiveText }
  }
  if (isXArticle) {
    if (charCount < X_ARTICLE_UNREPAIRED_MIN_CHARS) {
      return { eligible: false, reason: 'unrepaired_x_article', isXArticle: true, charCount, effectiveText }
    }
    return {
      eligible: true,
      tier: charCount >= FLASH_TIER_MIN_CHARS ? 'flash' : 'flash_lite',
      isXArticle: true,
      charCount,
      effectiveText,
    }
  }
  if (charCount >= LONG_FORM_MIN_CHARS) {
    return {
      eligible: true,
      tier: charCount >= FLASH_TIER_MIN_CHARS ? 'flash' : 'flash_lite',
      isXArticle: false,
      charCount,
      effectiveText,
    }
  }
  return { eligible: false, reason: 'too_short', isXArticle: false, charCount, effectiveText }
}

/** Build a lightweight Pending TLDR Queue containing only eligible posts lacking a fresh TLDR. */
export function buildPendingTldrQueue(
  posts: Post[],
  opts: { includeExisting?: boolean; now?: number } = {},
): PendingTldrQueueFile {
  const items: PendingTldrQueueItem[] = []
  const unrepaired: UnrepairedXArticleItem[] = []
  let skippedAlreadyCovered = 0
  let skippedLocked = 0
  let queuedFlashLite = 0
  let queuedFlash = 0

  for (const post of posts) {
    const elig = classifyTldrEligibility(post)
    if (!elig.eligible) {
      if (elig.reason === 'unrepaired_x_article') {
        unrepaired.push({
          tweet_id: post.tweet_id,
          screen_name: post.screen_name,
          url: post.url,
          article_title: post.article_title || post.quoted?.article_title || '',
          char_count: elig.charCount,
        })
      }
      continue
    }

    const sourceHash = computeSourceHash(elig.effectiveText)
    if (hasTldr(post)) {
      if (post.tldr!.edited_by_user) {
        skippedLocked++
        continue
      }
      const isFresh = !post.tldr!.source_hash || post.tldr!.source_hash === sourceHash
      if (isFresh && !opts.includeExisting) {
        skippedAlreadyCovered++
        continue
      }
    }

    const tier = elig.tier ?? 'flash_lite'
    if (tier === 'flash') queuedFlash++
    else queuedFlashLite++

    items.push({
      tweet_id: post.tweet_id,
      screen_name: post.screen_name,
      name: post.name,
      url: post.url,
      lang: post.lang || '',
      folder: post.folder || '',
      article_title: post.article_title || post.quoted?.article_title || '',
      is_x_article: elig.isXArticle,
      char_count: elig.charCount,
      recommended_tier: tier,
      source_hash: sourceHash,
      effective_text: elig.effectiveText,
    })
  }

  return {
    format: TLDR_QUEUE_FORMAT,
    version: TLDR_SCHEMA_VERSION,
    exported_at: new Date(opts.now ?? Date.now()).toISOString(),
    stats: {
      total_scanned: posts.length,
      queued: items.length,
      queued_flash_lite: queuedFlashLite,
      queued_flash: queuedFlash,
      skipped_unrepaired_xarticles: unrepaired.length,
      skipped_already_covered: skippedAlreadyCovered,
      skipped_locked: skippedLocked,
    },
    items,
    unrepaired_x_articles: unrepaired,
  }
}

export function pendingQueueFileName(now = Date.now()): string {
  return `x-toolkit-tldr-queue-${new Date(now).toISOString().slice(0, 10)}.json`
}

function normalizePatchItem(raw: unknown): TldrPatchItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const tweet_id = typeof r.tweet_id === 'string' ? r.tweet_id.trim() : typeof r.id === 'string' ? r.id.trim() : ''
  const summary = typeof r.summary === 'string' ? r.summary.trim() : ''
  if (!tweet_id || !summary) return null
  const rawPoints = Array.isArray(r.points) ? r.points : Array.isArray(r.bullets) ? r.bullets : []
  const points = rawPoints
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean)
    .slice(0, 6)
  const model = typeof r.model === 'string' && r.model.trim() ? r.model.trim() : 'antigravity'
  const generated_at =
    typeof r.generated_at === 'number' && Number.isFinite(r.generated_at) ? r.generated_at : Date.now()
  const source_hash = typeof r.source_hash === 'string' ? r.source_hash.trim() : ''
  return { tweet_id, summary, points, model, generated_at, source_hash }
}

/**
 * Parse a TLDR Patch from either:
 * - Standard `x-toolkit-tldr-patch` JSON envelope (`{ format, version, items: [...] }`)
 * - Raw JSON array of patch items
 * - JSONL checkpoint file (one JSON object per line)
 */
export function parseTldrPatchText(text: string): { ok: true; items: TldrPatchItem[]; invalidCount: number } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: '文件为空' }

  const byId = new Map<string, TldrPatchItem>()
  let invalidCount = 0

  const ingest = (raw: unknown) => {
    const item = normalizePatchItem(raw)
    if (item) byId.set(item.tweet_id, item)
    else invalidCount++
  }

  // Try standard JSON first
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      for (const el of parsed) ingest(el)
      return { ok: true, items: [...byId.values()], invalidCount }
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (obj.format && obj.format !== TLDR_PATCH_FORMAT) {
        return { ok: false, error: `文件格式不匹配（期望 ${TLDR_PATCH_FORMAT}，实际 ${String(obj.format)}）` }
      }
      if (Array.isArray(obj.items)) {
        for (const el of obj.items) ingest(el)
        return { ok: true, items: [...byId.values()], invalidCount }
      }
      if (typeof obj.tweet_id === 'string' && typeof obj.summary === 'string') {
        ingest(obj)
        return { ok: true, items: [...byId.values()], invalidCount }
      }
      return { ok: false, error: 'JSON 中缺少 items 数组' }
    }
  } catch {
    // Fallback: try JSONL (checkpoint file)
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    let parsedLines = 0
    for (const line of lines) {
      try {
        ingest(JSON.parse(line))
        parsedLines++
      } catch {
        invalidCount++
      }
    }
    if (parsedLines > 0) {
      return { ok: true, items: [...byId.values()], invalidCount }
    }
    return { ok: false, error: '无法解析为 JSON 或 JSONL 补丁文件' }
  }

  return { ok: false, error: '无效的 TLDR 补丁格式' }
}

/** Export pending TLDR queue directly from IndexedDB. */
export async function exportPendingTldrQueueFromDb(opts: { includeExisting?: boolean } = {}): Promise<PendingTldrQueueFile> {
  const posts = await db.posts.toArray()
  return buildPendingTldrQueue(posts, opts)
}

/** Non-destructively merge a TLDR Patch into IndexedDB, preserving bookmarks, Notes, and Locked TLDRs. */
export async function applyTldrPatch(
  items: TldrPatchItem[],
  opts: TldrMergeOptions = {},
): Promise<TldrMergeReport> {
  const report: TldrMergeReport = {
    totalInPatch: items.length,
    applied: 0,
    updatedStale: 0,
    skippedExisting: 0,
    skippedLocked: 0,
    notFound: 0,
    invalid: 0,
  }
  if (!items.length) return report

  const overwriteExisting = !!opts.overwriteExisting
  const overwriteLocked = !!opts.overwriteLocked
  const toPut: Post[] = []

  const CHUNK = 500
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK)
    const existingList = await db.posts.bulkGet(slice.map((x) => x.tweet_id))
    for (let j = 0; j < slice.length; j++) {
      const incoming = slice[j]
      const existing = existingList[j]
      if (!existing) {
        report.notFound++
        continue
      }
      const curTldr = existing.tldr
      if (hasTldr(existing) && curTldr?.edited_by_user && !overwriteLocked) {
        report.skippedLocked++
        continue
      }

      const currentHash = computeSourceHash(extractEffectiveText(existing))
      const nextTldr: PostTldr = {
        summary: incoming.summary.trim(),
        points: incoming.points.map((p) => p.trim()).filter(Boolean),
        model: incoming.model,
        generated_at: incoming.generated_at,
        source_hash: incoming.source_hash || currentHash,
        edited_by_user: false,
      }

      if (hasTldr(existing) && !overwriteExisting) {
        const isStale = !!curTldr?.source_hash && curTldr.source_hash !== currentHash
        if (!isStale) {
          report.skippedExisting++
          continue
        }
        toPut.push({ ...existing, tldr: nextTldr })
        report.updatedStale++
        continue
      }

      toPut.push({ ...existing, tldr: nextTldr })
      report.applied++
    }
  }

  for (let i = 0; i < toPut.length; i += CHUNK) {
    await db.posts.bulkPut(toPut.slice(i, i + CHUNK))
  }
  if (toPut.length > 0) {
    invalidateStubCache()
    await safeBumpDbVersion()
    await enqueueCloudUpserts(toPut.map((p) => p.tweet_id))
  }
  return report
}

/** Save a user-edited TLDR in ReaderDrawer, automatically locking it against future patch overwrites. */
export async function saveUserTldr(
  tweetId: string,
  summary: string,
  points: string[],
): Promise<Post | undefined> {
  const existing = await db.posts.get(tweetId)
  if (!existing) return undefined
  const cleanSummary = summary.trim()
  const cleanPoints = points.map((p) => p.trim()).filter(Boolean)
  if (!cleanSummary) {
    return clearPostTldr(tweetId)
  }
  const nextTldr: PostTldr = {
    summary: cleanSummary,
    points: cleanPoints,
    model: existing.tldr?.model || 'manual',
    generated_at: Date.now(),
    source_hash: computeSourceHash(extractEffectiveText(existing)),
    edited_by_user: true,
  }
  const updated: Post = { ...existing, tldr: nextTldr }
  await db.posts.put(updated)
  invalidateStubCache()
  await safeBumpDbVersion()
  await enqueueCloudUpserts([tweetId])
  return updated
}

/** Toggle manual lock state on an existing TLDR. */
export async function setTldrLocked(tweetId: string, locked: boolean): Promise<Post | undefined> {
  const existing = await db.posts.get(tweetId)
  if (!existing?.tldr) return existing
  const updated: Post = {
    ...existing,
    tldr: { ...existing.tldr, edited_by_user: locked },
  }
  await db.posts.put(updated)
  invalidateStubCache()
  await safeBumpDbVersion()
  await enqueueCloudUpserts([tweetId])
  return updated
}

/** Clear TLDR from a post so it can be re-queued if eligible. */
export async function clearPostTldr(tweetId: string): Promise<Post | undefined> {
  const existing = await db.posts.get(tweetId)
  if (!existing) return undefined
  const updated: Post = { ...existing }
  delete updated.tldr
  await db.posts.put(updated)
  invalidateStubCache()
  await safeBumpDbVersion()
  await enqueueCloudUpserts([tweetId])
  return updated
}
