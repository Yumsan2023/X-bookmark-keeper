#!/usr/bin/env node
/**
 * One-time (or re-seed) fast importer from desktop backup JSON (e.g. hot_library_backup.json)
 * + optional TLDR Patch JSON/JSONL directly into the Cloudflare Workers + D1 Cloud Mirror.
 *
 * Usage:
 *   node scripts/seed-from-backup.mjs \
 *     --backup ../data_sandbox/out/hot_library_backup.json \
 *     --tldr ../data_sandbox/out/tldr_patch.json \
 *     --endpoint https://x-toolkit-mobile.<your-subdomain>.workers.dev \
 *     --key "$SYNC_API_KEY"
 *
 * Options:
 *   --backup <path>     Required. Path to hot_library_backup.json or full_classified_backup.json.
 *   --tldr <path>       Optional. Path to tldr_patch.json or tldr_checkpoint.jsonl to merge in-memory before upload.
 *   --endpoint <url>    Required (or env CLOUD_MIRROR_ENDPOINT). Worker base URL, e.g. http://127.0.0.1:8787
 *   --key <secret>      Required (or env SYNC_API_KEY). Sync API Key.
 *   --layer <mode>      Layer assignment: auto (default: tier:S/A->hot, tier:B->cold, tier:D excluded) | hot | cold.
 *   --only-cold         Only upload posts classified as library_layer='cold' (useful if Hot Library is already seeded).
 *   --include-d         Include tier:D cleanup candidates (excluded by default per ADR-0004).
 *   --state-file <path> Resumable checkpoint JSON file storing uploaded tweet_ids across daily runs.
 *   --max-posts <n>     Cap posts uploaded in a single run (e.g. 7000 for D1 free-tier 100k writes/day; 0 = unlimited).
 *   --batch <n>         Batch size (default 40, max 250).
 *   --concurrency <n>   Concurrent batch uploads (default 1).
 *   --dry-run           Parse and count eligible posts without sending network requests.
 */
import fs from 'node:fs'
import path from 'node:path'

function parseArgs(argv) {
  const out = {
    backup: '',
    tldr: '',
    endpoint: process.env.CLOUD_MIRROR_ENDPOINT || '',
    key: process.env.SYNC_API_KEY || '',
    layer: 'auto',
    onlyCold: false,
    includeD: false,
    stateFile: '',
    maxPosts: 0,
    batch: 40,
    concurrency: 1,
    delayMs: 350,
    offset: 0,
    limit: 0,
    dryRun: false,
  }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') out.dryRun = true
    else if (a === '--only-cold') out.onlyCold = true
    else if (a === '--include-d') out.includeD = true
    else if (a === '--backup') out.backup = argv[++i] || ''
    else if (a === '--tldr') out.tldr = argv[++i] || ''
    else if (a === '--endpoint') out.endpoint = argv[++i] || ''
    else if (a === '--key') out.key = argv[++i] || ''
    else if (a === '--layer') out.layer = argv[++i] || 'auto'
    else if (a === '--state-file') out.stateFile = argv[++i] || ''
    else if (a === '--max-posts') out.maxPosts = Math.max(0, Number(argv[++i]) || 0)
    else if (a === '--batch') out.batch = Math.min(250, Math.max(5, Number(argv[++i]) || 40))
    else if (a === '--concurrency') out.concurrency = Math.min(8, Math.max(1, Number(argv[++i]) || 1))
    else if (a === '--delay') out.delayMs = Math.max(0, Number(argv[++i]) || 0)
    else if (a === '--offset') out.offset = Math.max(0, Number(argv[++i]) || 0)
    else if (a === '--limit') out.limit = Math.max(0, Number(argv[++i]) || 0)
  }
  return out
}

function classifyLayer(post, layerMode, includeD) {
  const tags = Array.isArray(post.tags) ? post.tags.map(String) : []
  const isTierD = tags.some((t) => t.startsWith('tier:D'))
  if (isTierD && !includeD) return null
  if (layerMode === 'hot' || layerMode === 'cold') return layerMode
  const isTierB = tags.some((t) => t.startsWith('tier:B'))
  return isTierB ? 'cold' : 'hot'
}

function loadStateIds(stateFile) {
  if (!stateFile) return new Set()
  const resolved = path.resolve(stateFile)
  if (!fs.existsSync(resolved)) return new Set()
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'))
    if (Array.isArray(parsed?.uploaded_ids)) {
      return new Set(parsed.uploaded_ids.map(String))
    }
  } catch {
    console.warn(`Warning: failed to parse state file ${resolved}, starting fresh.`)
  }
  return new Set()
}

function saveStateIds(stateFile, uploadedSet) {
  if (!stateFile) return
  const resolved = path.resolve(stateFile)
  fs.mkdirSync(path.dirname(resolved), { recursive: true })
  fs.writeFileSync(
    resolved,
    JSON.stringify({ updated_at: new Date().toISOString(), count: uploadedSet.size, uploaded_ids: [...uploadedSet] }),
    'utf8',
  )
}

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null
const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/

function tokenize(text) {
  if (!text) return []
  const norm = text.normalize('NFKC').toLowerCase()
  const out = []
  if (segmenter) {
    for (const s of segmenter.segment(norm)) {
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

function isXArticlePost(post) {
  return (
    post.has_article === 1 ||
    !!post.article_title?.trim() ||
    !!(post.quoted?.article_title?.trim() || post.quoted?.article_id?.trim()) ||
    (post.tags ?? []).includes('X文章')
  )
}

function extractEffectiveText(post) {
  const parts = []
  if (post.article_title?.trim()) parts.push(`标题：${post.article_title.trim()}`)
  if (post.text?.trim()) parts.push(post.text.trim())
  for (const item of post.thread ?? []) {
    if (item?.text?.trim()) parts.push(item.text.trim())
  }
  if (post.quoted?.article_text?.trim()) {
    const qt = post.quoted?.article_title?.trim()
    parts.push(qt ? `引用文章《${qt}》：\n${post.quoted.article_text.trim()}` : `引用文章：\n${post.quoted.article_text.trim()}`)
  }
  return parts.join('\n\n').trim()
}

function loadTldrMap(tldrPath) {
  const map = new Map()
  if (!tldrPath) return map
  const resolved = path.resolve(tldrPath)
  const raw = fs.readFileSync(resolved, 'utf8').trim()
  if (!raw) return map
  const ingest = (item) => {
    if (!item || typeof item !== 'object') return
    const id = String(item.tweet_id || item.id || '').trim()
    const summary = String(item.summary || '').trim()
    if (!id || !summary) return
    const points = Array.isArray(item.points)
      ? item.points.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    map.set(id, {
      summary,
      points,
      model: String(item.model || 'antigravity'),
      generated_at: Number(item.generated_at) || Date.now(),
      source_hash: String(item.source_hash || ''),
      edited_by_user: false,
    })
  }
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) parsed.forEach(ingest)
    else if (Array.isArray(parsed.items)) parsed.items.forEach(ingest)
  } catch {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        ingest(JSON.parse(trimmed))
      } catch {
        /* ignore malformed checkpoint line */
      }
    }
  }
  return map
}

function toMirrorPayload(post, tldrOverlay, libraryLayer = 'hot') {
  const tldr = post.tldr?.summary?.trim() ? post.tldr : tldrOverlay
  const isXArticle = isXArticlePost(post)
  const effectiveLen = extractEffectiveText(post).length
  const isLongForm = isXArticle || effectiveLen >= 600 || (post.tags ?? []).includes('长文章')
  const note = typeof post.note === 'string' ? post.note.trim() : ''

  const rawSearch = [
    post.article_title,
    post.text,
    post.name,
    post.screen_name,
    post.folder,
    ...(post.tags ?? []),
    post.quoted?.name,
    post.quoted?.screen_name,
    post.quoted?.article_title,
    post.quoted?.text,
    post.quoted?.article_text,
    note,
    tldr?.summary,
    ...(tldr?.points ?? []),
    ...(post.thread ?? []).map((t) => t.text),
    ...(post.urls ?? []),
  ]
    .filter(Boolean)
    .join('\n')

  return {
    tweet_id: String(post.tweet_id),
    sort_index: String(post.sort_index || ''),
    library_layer: libraryLayer === 'cold' ? 'cold' : 'hot',
    user_id: String(post.user_id || ''),
    screen_name: String(post.screen_name || ''),
    name: String(post.name || ''),
    avatar: String(post.avatar || ''),
    created_at: Number(post.created_at) || 0,
    saved_at: Number(post.saved_at) || 0,
    text: String(post.text || ''),
    lang: String(post.lang || ''),
    urls: Array.isArray(post.urls) ? post.urls : [],
    media: Array.isArray(post.media) ? post.media : [],
    quoted: post.quoted,
    metrics: post.metrics ?? { replies: 0, retweets: 0, likes: 0, quotes: 0, bookmarks: 0, views: 0 },
    has_image: post.has_image ? 1 : 0,
    has_video: post.has_video ? 1 : 0,
    has_link: post.has_link ? 1 : 0,
    has_quote: post.has_quote ? 1 : 0,
    has_article: isXArticle ? 1 : 0,
    article_title: post.article_title,
    folder: String(post.folder || ''),
    tags: Array.isArray(post.tags) ? post.tags : [],
    status: post.status || 'active',
    thread: post.thread,
    note: note || undefined,
    tldr,
    url: post.url || `https://x.com/${post.screen_name || 'i'}/status/${post.tweet_id}`,
    has_tldr: tldr?.summary?.trim() ? 1 : 0,
    has_note: note ? 1 : 0,
    is_long_form: isLongForm ? 1 : 0,
    is_x_article: isXArticle ? 1 : 0,
    search_tokens: tokenize(rawSearch).slice(0, 4000).join(' '),
    updated_at: Date.now(),
  }
}

async function postBatchWithRetry(endpoint, key, batch, attempt = 1) {
  let res
  try {
    res = await fetch(`${endpoint}/api/sync/upsert`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ posts: batch }),
    })
  } catch (err) {
    if (attempt < 8) {
      const waitMs = Math.min(15000, attempt * 1500)
      console.warn(`  [retry ${attempt}] network error (${err?.message || err}), cooling down ${(waitMs / 1000).toFixed(1)}s...`)
      await new Promise((r) => setTimeout(r, waitMs))
      return postBatchWithRetry(endpoint, key, batch, attempt + 1)
    }
    throw err
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const isOverloaded = text.includes('overloaded') || text.includes('10 second')
    if (attempt < 8 && (res.status >= 500 || res.status === 429)) {
      const waitMs = isOverloaded ? Math.min(18000, attempt * 3500) : attempt * 1500
      console.warn(`  [retry ${attempt}] HTTP ${res.status}, cooling down ${(waitMs / 1000).toFixed(1)}s...`)
      await new Promise((r) => setTimeout(r, waitMs))
      return postBatchWithRetry(endpoint, key, batch, attempt + 1)
    }
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.json()
}

async function main() {
  const args = parseArgs(process.argv)
  if (!args.backup) {
    console.error('Error: --backup <path> is required')
    process.exit(1)
  }
  const endpoint = args.endpoint.trim().replace(/\/+$/, '')
  if (!args.dryRun && (!endpoint || !args.key.trim())) {
    console.error('Error: --endpoint and --key (or env CLOUD_MIRROR_ENDPOINT / SYNC_API_KEY) are required')
    process.exit(1)
  }

  console.log(`Reading backup: ${path.resolve(args.backup)}`)
  const parsed = JSON.parse(fs.readFileSync(path.resolve(args.backup), 'utf8'))
  const rawPosts = Array.isArray(parsed?.bookmarks?.posts)
    ? parsed.bookmarks.posts
    : Array.isArray(parsed?.posts)
      ? parsed.posts
      : []

  const tldrMap = loadTldrMap(args.tldr)
  if (args.tldr) {
    console.log(`Loaded ${tldrMap.size.toLocaleString()} TLDR records from ${args.tldr}`)
  }

  const activeBookmarks = rawPosts.filter(
    (p) => p && (p.source ?? 'bookmark') === 'bookmark' && p.status !== 'unbookmarked',
  )

  let hotCount = 0
  let coldCount = 0
  let excludedDCount = 0
  let withTldr = 0
  const allPayloads = []

  for (const p of activeBookmarks) {
    const layer = classifyLayer(p, args.layer, args.includeD)
    if (!layer) {
      excludedDCount++
      continue
    }
    if (layer === 'hot') hotCount++
    else coldCount++
    if (args.onlyCold && layer !== 'cold') continue

    const item = toMirrorPayload(p, tldrMap.get(String(p.tweet_id)), layer)
    if (item.has_tldr) withTldr++
    allPayloads.push(item)
  }

  // Sort newest first so even partial/resumed uploads deliver the newest bookmarks first
  allPayloads.sort((a, b) => b.sort_index.localeCompare(a.sort_index) || b.saved_at - a.saved_at)

  const uploadedState = loadStateIds(args.stateFile)
  const pendingAfterState = args.stateFile
    ? allPayloads.filter((p) => !uploadedState.has(p.tweet_id))
    : allPayloads

  const sliceEnd = args.limit > 0 ? args.offset + args.limit : pendingAfterState.length
  let payloads = pendingAfterState.slice(args.offset, sliceEnd)
  if (args.maxPosts > 0 && payloads.length > args.maxPosts) {
    payloads = payloads.slice(0, args.maxPosts)
  }

  console.log(
    `Total posts: ${rawPosts.length.toLocaleString()} | Eligible: hot=${hotCount.toLocaleString()}, cold=${coldCount.toLocaleString()}, excluded_tier_d=${excludedDCount.toLocaleString()}`,
  )
  console.log(
    `Queue: target=${allPayloads.length.toLocaleString()}, already_seeded=${(allPayloads.length - pendingAfterState.length).toLocaleString()}, remaining=${pendingAfterState.length.toLocaleString()}, this_run=${payloads.length.toLocaleString()} (with TLDR: ${withTldr.toLocaleString()})`,
  )

  if (args.dryRun || payloads.length === 0) {
    console.log(payloads.length === 0 ? 'Nothing left to upload!' : 'Dry-run complete. No network requests sent.')
    return
  }

  const batches = []
  for (let i = 0; i < payloads.length; i += args.batch) {
    batches.push(payloads.slice(i, i + args.batch))
  }

  const startedAt = Date.now()
  let completedBatches = 0
  let uploadedPosts = 0
  let cursor = 0

  async function worker() {
    while (cursor < batches.length) {
      const idx = cursor++
      const batch = batches[idx]
      await postBatchWithRetry(endpoint, args.key.trim(), batch)
      for (const item of batch) uploadedState.add(item.tweet_id)
      saveStateIds(args.stateFile, uploadedState)
      if (args.delayMs > 0) await new Promise((r) => setTimeout(r, args.delayMs))
      completedBatches++
      uploadedPosts += batch.length
      if (completedBatches % 5 === 0 || completedBatches === batches.length) {
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
        const pct = ((uploadedPosts / payloads.length) * 100).toFixed(1)
        console.log(`[${pct}%] Uploaded ${uploadedPosts.toLocaleString()} / ${payloads.length.toLocaleString()} (${elapsedSec}s)`)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(args.concurrency, batches.length) }, () => worker()))

  const remainingAfterRun = pendingAfterState.length - uploadedPosts
  if (remainingAfterRun > 0) {
    console.log(`Batch cap reached. Remaining to upload in future runs: ${remainingAfterRun.toLocaleString()}`)
  }

  const statsRes = await fetch(`${endpoint}/api/sync/stats`, {
    headers: { Authorization: `Bearer ${args.key.trim()}` },
  })
  const stats = await statsRes.json()
  console.log('Done! Remote Cloud Mirror stats:', stats)
}

main().catch((err) => {
  console.error('Seed failed:', err)
  process.exit(1)
})
