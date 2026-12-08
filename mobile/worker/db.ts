import { buildFtsMatchQuery, tokenize } from './tokenizer'
import type { BookmarkCardItem, FacetsResponse, LibraryLayer, MediaItem, MirrorPostPayload } from './types'

const MAX_UPSERT_BATCH = 250
const MAX_DELETE_BATCH = 500

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function truncate(s: string, max: number): string {
  if (!s) return ''
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** Normalize incoming upsert post and ensure search_tokens is populated. */
function normalizeMirrorPost(raw: MirrorPostPayload): MirrorPostPayload | null {
  if (!raw || typeof raw.tweet_id !== 'string' || !raw.tweet_id.trim()) return null
  const tweetId = raw.tweet_id.trim()
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => String(t).trim()).filter(Boolean))]
    : []
  const media = Array.isArray(raw.media) ? raw.media : []
  const text = typeof raw.text === 'string' ? raw.text : ''
  const articleTitle = typeof raw.article_title === 'string' ? raw.article_title : ''
  const folder = typeof raw.folder === 'string' ? raw.folder : ''
  const note = typeof raw.note === 'string' ? raw.note.trim() : ''
  const tldrSummary = raw.tldr?.summary?.trim() || ''

  let searchTokens = typeof raw.search_tokens === 'string' ? raw.search_tokens.trim() : ''
  if (!searchTokens) {
    const rawSearch = [
      articleTitle,
      text,
      raw.name,
      raw.screen_name,
      folder,
      ...tags,
      raw.quoted?.name,
      raw.quoted?.screen_name,
      raw.quoted?.article_title,
      raw.quoted?.text,
      raw.quoted?.article_text,
      note,
      tldrSummary,
      ...(raw.tldr?.points ?? []),
      ...(raw.thread ?? []).map((t) => t.text),
      ...(raw.urls ?? []),
    ]
      .filter(Boolean)
      .join('\n')
    searchTokens = tokenize(rawSearch).slice(0, 4000).join(' ')
  }

  return {
    ...raw,
    tweet_id: tweetId,
    sort_index: String(raw.sort_index || ''),
    library_layer: raw.library_layer === 'cold' ? 'cold' : 'hot',
    screen_name: String(raw.screen_name || ''),
    name: String(raw.name || ''),
    avatar: String(raw.avatar || ''),
    created_at: Number(raw.created_at) || 0,
    saved_at: Number(raw.saved_at) || 0,
    folder,
    article_title: articleTitle || undefined,
    text,
    note: note || undefined,
    tags,
    media,
    url: raw.url || `https://x.com/${raw.screen_name || 'i'}/status/${tweetId}`,
    metrics: raw.metrics ?? { replies: 0, retweets: 0, likes: 0, quotes: 0, bookmarks: 0, views: 0 },
    has_image: raw.has_image ? 1 : 0,
    has_video: raw.has_video ? 1 : 0,
    has_link: raw.has_link ? 1 : 0,
    has_quote: raw.has_quote ? 1 : 0,
    has_article: raw.has_article ? 1 : 0,
    has_tldr: tldrSummary ? 1 : 0,
    has_note: note ? 1 : 0,
    is_long_form: raw.is_long_form ? 1 : 0,
    is_x_article: raw.is_x_article ? 1 : 0,
    search_tokens: searchTokens,
    updated_at: Number(raw.updated_at) || Date.now(),
  }
}

export async function upsertMirrorBatch(
  db: D1Database,
  rawPosts: MirrorPostPayload[],
): Promise<{ upserted: number; skipped: number }> {
  const normalized = rawPosts.slice(0, MAX_UPSERT_BATCH).map(normalizeMirrorPost).filter(Boolean) as MirrorPostPayload[]
  let skipped = Math.min(rawPosts.length, MAX_UPSERT_BATCH) - normalized.length
  if (!normalized.length) return { upserted: 0, skipped }

  // Dual-source protection (ADR-0004) + new-row detection:
  // 1. Incoming 'cold' records must NEVER downgrade/overwrite existing 'hot' records.
  // 2. Brand-new inserts skip DELETE FROM bookmarks_fts / bookmark_tags, avoiding FTS5 full-table scans.
  const allIds = normalized.map((p) => p.tweet_id)
  const existingLayerById = new Map<string, string>()
  const ID_CHUNK = 90
  for (let i = 0; i < allIds.length; i += ID_CHUNK) {
    const chunk = allIds.slice(i, i + ID_CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const res = await db
      .prepare(`SELECT tweet_id, library_layer FROM bookmarks WHERE tweet_id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ tweet_id: string; library_layer?: string }>()
    for (const row of res.results ?? []) {
      if (row.tweet_id) existingLayerById.set(row.tweet_id, row.library_layer || 'hot')
    }
  }

  const posts = normalized.filter((p) => {
    if (p.library_layer === 'cold' && existingLayerById.get(p.tweet_id) === 'hot') {
      skipped++
      return false
    }
    return true
  })
  if (!posts.length) return { upserted: 0, skipped }

  const now = Date.now()
  const stmts: D1PreparedStatement[] = []

  for (const p of posts) {
    const isExisting = existingLayerById.has(p.tweet_id)
    const layer: LibraryLayer = p.library_layer === 'cold' ? 'cold' : 'hot'
    const previewMedia = p.media.slice(0, 4)
    const tldrSummary = p.tldr?.summary?.trim() || ''
    const note = p.note?.trim() || ''
    const authorField = `${p.name} ${p.screen_name} @${p.screen_name}`
    const tagsField = p.tags.join(' ')
    const { search_tokens: _omitTokens, ...payloadWithoutTokens } = p

    stmts.push(
      db
        .prepare(
          `INSERT INTO bookmarks (
            tweet_id, sort_index, library_layer, screen_name, name, avatar,
            created_at, saved_at, folder, article_title, text,
            tldr_summary, note, url, likes, bookmarks_count, views,
            has_image, has_video, has_quote, has_tldr, has_note,
            is_long_form, is_x_article, tags_json, preview_media_json,
            payload_json, search_tokens, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(tweet_id) DO UPDATE SET
            sort_index = excluded.sort_index,
            library_layer = CASE
              WHEN bookmarks.library_layer = 'hot' OR excluded.library_layer = 'hot' THEN 'hot'
              ELSE 'cold'
            END,
            screen_name = excluded.screen_name,
            name = excluded.name,
            avatar = excluded.avatar,
            created_at = excluded.created_at,
            saved_at = excluded.saved_at,
            folder = excluded.folder,
            article_title = excluded.article_title,
            text = excluded.text,
            tldr_summary = excluded.tldr_summary,
            note = excluded.note,
            url = excluded.url,
            likes = excluded.likes,
            bookmarks_count = excluded.bookmarks_count,
            views = excluded.views,
            has_image = excluded.has_image,
            has_video = excluded.has_video,
            has_quote = excluded.has_quote,
            has_tldr = excluded.has_tldr,
            has_note = excluded.has_note,
            is_long_form = excluded.is_long_form,
            is_x_article = excluded.is_x_article,
            tags_json = excluded.tags_json,
            preview_media_json = excluded.preview_media_json,
            payload_json = excluded.payload_json,
            search_tokens = excluded.search_tokens,
            updated_at = excluded.updated_at`,
        )
        .bind(
          p.tweet_id,
          p.sort_index,
          layer,
          p.screen_name,
          p.name,
          p.avatar,
          p.created_at,
          p.saved_at,
          p.folder,
          p.article_title || '',
          p.text,
          tldrSummary,
          note,
          p.url,
          p.metrics.likes || 0,
          p.metrics.bookmarks || 0,
          p.metrics.views || 0,
          p.has_image,
          p.has_video,
          p.has_quote,
          p.has_tldr,
          p.has_note,
          p.is_long_form,
          p.is_x_article,
          JSON.stringify(p.tags),
          JSON.stringify(previewMedia),
          JSON.stringify(payloadWithoutTokens),
          '',
          now,
        ),
    )

    if (isExisting) {
      stmts.push(db.prepare('DELETE FROM bookmark_tags WHERE tweet_id = ?').bind(p.tweet_id))
    }
    for (const tag of p.tags) {
      stmts.push(
        db.prepare('INSERT OR IGNORE INTO bookmark_tags (tweet_id, tag) VALUES (?, ?)').bind(p.tweet_id, tag),
      )
    }

    if (isExisting) {
      stmts.push(db.prepare('DELETE FROM bookmarks_fts WHERE tweet_id = ?').bind(p.tweet_id))
    }
    stmts.push(
      db
        .prepare('INSERT INTO bookmarks_fts (tweet_id, search_tokens, author, folder, tags) VALUES (?, ?, ?, ?, ?)')
        .bind(p.tweet_id, p.search_tokens, authorField, p.folder, tagsField),
    )
  }

  stmts.push(
    db
      .prepare("INSERT INTO sync_meta (key, value) VALUES ('last_synced_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(String(now)),
    db.prepare("DELETE FROM sync_meta WHERE key = 'facets_cache'"),
  )

  // D1 batch executes atomically; chunk into safe statement groups of ~120 statements
  const STMT_CHUNK = 120
  for (let i = 0; i < stmts.length; i += STMT_CHUNK) {
    await db.batch(stmts.slice(i, i + STMT_CHUNK))
  }

  return { upserted: posts.length, skipped }
}

export async function deleteMirrorBatch(db: D1Database, rawIds: string[]): Promise<{ deleted: number }> {
  const ids = [...new Set(rawIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, MAX_DELETE_BATCH)
  if (!ids.length) return { deleted: 0 }

  const now = Date.now()
  const stmts: D1PreparedStatement[] = []
  for (const id of ids) {
    stmts.push(db.prepare('DELETE FROM bookmarks WHERE tweet_id = ?').bind(id))
    stmts.push(db.prepare('DELETE FROM bookmark_tags WHERE tweet_id = ?').bind(id))
    stmts.push(db.prepare('DELETE FROM bookmarks_fts WHERE tweet_id = ?').bind(id))
  }
  stmts.push(
    db
      .prepare("INSERT INTO sync_meta (key, value) VALUES ('last_synced_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(String(now)),
    db.prepare("DELETE FROM sync_meta WHERE key = 'facets_cache'"),
  )

  const STMT_CHUNK = 120
  for (let i = 0; i < stmts.length; i += STMT_CHUNK) {
    await db.batch(stmts.slice(i, i + STMT_CHUNK))
  }
  return { deleted: ids.length }
}

export interface ListBookmarksParams {
  q?: string
  folder?: string
  tag?: string
  layer?: 'all' | LibraryLayer
  filter?: 'all' | 'tldr' | 'long' | 'x_article' | 'note' | 'media'
  sort?: 'saved_desc' | 'created_desc' | 'likes_desc' | 'views_desc' | 'bookmarks_desc'
  /** Inclusive lower bound on created_at (ms epoch) */
  since?: number
  /** Inclusive upper bound on created_at (ms epoch) */
  until?: number
  limit?: number
  offset?: number
}

interface BookmarkRow {
  tweet_id: string
  sort_index: string
  library_layer?: string
  screen_name: string
  name: string
  avatar: string
  created_at: number
  saved_at: number
  folder: string
  article_title: string
  text: string
  tldr_summary: string
  note: string
  url: string
  likes: number
  bookmarks_count: number
  views: number
  has_image: number
  has_video: number
  has_quote: number
  has_tldr: number
  has_note: number
  is_long_form: number
  is_x_article: number
  tags_json: string
  preview_media_json: string
}

function rowToCard(r: BookmarkRow): BookmarkCardItem {
  return {
    tweet_id: r.tweet_id,
    sort_index: r.sort_index,
    library_layer: r.library_layer === 'cold' ? 'cold' : 'hot',
    screen_name: r.screen_name,
    name: r.name,
    avatar: r.avatar,
    created_at: r.created_at,
    saved_at: r.saved_at,
    folder: r.folder,
    article_title: r.article_title,
    text_preview: truncate(r.text, 260),
    tldr_summary: r.tldr_summary,
    note_preview: truncate(r.note, 140),
    url: r.url,
    likes: r.likes,
    bookmarks_count: r.bookmarks_count,
    views: r.views,
    has_image: r.has_image === 1,
    has_video: r.has_video === 1,
    has_quote: r.has_quote === 1,
    has_tldr: r.has_tldr === 1,
    has_note: r.has_note === 1,
    is_long_form: r.is_long_form === 1,
    is_x_article: r.is_x_article === 1,
    tags: safeJsonParse<string[]>(r.tags_json, []),
    preview_media: safeJsonParse<MediaItem[]>(r.preview_media_json, []),
  }
}

function buildOrderBy(sort: ListBookmarksParams['sort']): string {
  switch (sort) {
    case 'created_desc':
      return 'b.created_at DESC, b.sort_index DESC'
    case 'likes_desc':
      return 'b.likes DESC, b.sort_index DESC'
    case 'views_desc':
      return 'b.views DESC, b.sort_index DESC'
    case 'bookmarks_desc':
      return 'b.bookmarks_count DESC, b.sort_index DESC'
    case 'saved_desc':
    default:
      return 'b.sort_index DESC, b.saved_at DESC'
  }
}

export async function listBookmarks(
  db: D1Database,
  params: ListBookmarksParams,
): Promise<{ items: BookmarkCardItem[]; total: number; highlight_terms: string[]; has_more: boolean }> {
  const limit = Math.min(80, Math.max(1, params.limit ?? 25))
  const offset = Math.max(0, params.offset ?? 0)
  const rawQ = (params.q || '').trim()
  const { matchExpr, tokens } = buildFtsMatchQuery(rawQ)

  const where: string[] = []
  const bindings: unknown[] = []
  let joins = ''

  if (params.folder === '__uncategorized__') {
    where.push("b.folder = ''")
  } else if (params.folder) {
    where.push('b.folder = ?')
    bindings.push(params.folder)
  }

  if (params.tag) {
    joins += ' INNER JOIN bookmark_tags bt ON bt.tweet_id = b.tweet_id '
    where.push('bt.tag = ?')
    bindings.push(params.tag)
  }

  if (params.layer === 'hot' || params.layer === 'cold') {
    where.push('b.library_layer = ?')
    bindings.push(params.layer)
  }

  switch (params.filter) {
    case 'tldr':
      where.push('b.has_tldr = 1')
      break
    case 'long':
      where.push('b.is_long_form = 1')
      break
    case 'x_article':
      where.push('b.is_x_article = 1')
      break
    case 'note':
      where.push('b.has_note = 1')
      break
    case 'media':
      where.push('(b.has_image = 1 OR b.has_video = 1)')
      break
  }

  if (typeof params.since === 'number' && Number.isFinite(params.since) && params.since > 0) {
    where.push('b.created_at >= ?')
    bindings.push(Math.floor(params.since))
  }
  if (typeof params.until === 'number' && Number.isFinite(params.until) && params.until > 0) {
    where.push('b.created_at <= ? AND b.created_at > 0')
    bindings.push(Math.floor(params.until))
  }

  const orderBy = buildOrderBy(params.sort)

  // Strategy: Try pre-tokenized FTS5 first; if rawQ has 0 FTS hits (e.g. exact substring inside unsegmented token), fallback to LIKE.
  const runQuery = async (mode: 'none' | 'fts' | 'like') => {
    const qWhere = [...where]
    const qBindings = [...bindings]
    let qJoins = joins

    if (mode === 'fts' && matchExpr) {
      qJoins = ` INNER JOIN bookmarks_fts fts ON fts.tweet_id = b.tweet_id ${qJoins}`
      qWhere.push('bookmarks_fts MATCH ?')
      qBindings.push(matchExpr)
    } else if (mode === 'like' && rawQ) {
      const likePat = `%${rawQ.replace(/[%_\\]/g, '\\$&')}%`
      qWhere.push(
        "(b.text LIKE ? ESCAPE '\\' OR b.article_title LIKE ? ESCAPE '\\' OR b.tldr_summary LIKE ? ESCAPE '\\' OR b.note LIKE ? ESCAPE '\\' OR b.screen_name LIKE ? ESCAPE '\\' OR b.name LIKE ? ESCAPE '\\')",
      )
      qBindings.push(likePat, likePat, likePat, likePat, likePat, likePat)
    }

    const whereSql = qWhere.length ? `WHERE ${qWhere.join(' AND ')}` : ''
    const countSql = `SELECT COUNT(*) AS cnt FROM bookmarks b ${qJoins} ${whereSql}`
    const dataSql = `
      SELECT
        b.tweet_id, b.sort_index, b.library_layer, b.screen_name, b.name, b.avatar,
        b.created_at, b.saved_at, b.folder, b.article_title, b.text,
        b.tldr_summary, b.note, b.url, b.likes, b.bookmarks_count, b.views,
        b.has_image, b.has_video, b.has_quote, b.has_tldr, b.has_note,
        b.is_long_form, b.is_x_article, b.tags_json, b.preview_media_json
      FROM bookmarks b
      ${qJoins}
      ${whereSql}
      ORDER BY ${mode === 'fts' && !params.sort ? 'bm25(bookmarks_fts), b.sort_index DESC' : orderBy}
      LIMIT ? OFFSET ?
    `

    const useCachedLayerCount =
      mode === 'none' &&
      !qJoins &&
      (qWhere.length === 0 || (qWhere.length === 1 && (params.layer === 'hot' || params.layer === 'cold')))

    let total = 0
    let items: BookmarkCardItem[] = []
    if (useCachedLayerCount) {
      const [facets, rowsRes] = await Promise.all([
        getFacets(db),
        db.prepare(dataSql).bind(...qBindings, limit, offset).all<BookmarkRow>(),
      ])
      total = params.layer === 'hot' ? facets.hot_count : params.layer === 'cold' ? facets.cold_count : facets.total
      items = (rowsRes.results ?? []).map(rowToCard)
    } else {
      const [countRes, rowsRes] = await Promise.all([
        db.prepare(countSql).bind(...qBindings).first<{ cnt: number }>(),
        db.prepare(dataSql).bind(...qBindings, limit, offset).all<BookmarkRow>(),
      ])
      total = Number(countRes?.cnt ?? 0)
      items = (rowsRes.results ?? []).map(rowToCard)
    }

    return { total, items }
  }

  let result: { total: number; items: BookmarkCardItem[] }
  if (!rawQ) {
    result = await runQuery('none')
  } else if (matchExpr) {
    result = await runQuery('fts')
    if (result.total === 0) {
      result = await runQuery('like')
    }
  } else {
    result = await runQuery('like')
  }

  const highlightTerms = rawQ ? [...new Set([rawQ, ...tokens].filter(Boolean))] : []
  return {
    items: result.items,
    total: result.total,
    highlight_terms: highlightTerms,
    has_more: offset + result.items.length < result.total,
  }
}

export async function getBookmarkDetail(db: D1Database, tweetId: string): Promise<MirrorPostPayload | null> {
  const row = await db
    .prepare('SELECT payload_json FROM bookmarks WHERE tweet_id = ?')
    .bind(tweetId)
    .first<{ payload_json: string }>()
  if (!row?.payload_json) return null
  return safeJsonParse<MirrorPostPayload | null>(row.payload_json, null)
}

export async function getFacets(db: D1Database): Promise<FacetsResponse> {
  const cachedRow = await db
    .prepare("SELECT value FROM sync_meta WHERE key = 'facets_cache'")
    .first<{ value: string }>()
    .catch(() => null)
  if (cachedRow?.value) {
    const cached = safeJsonParse<FacetsResponse | null>(cachedRow.value, null)
    if (cached && typeof cached.total === 'number' && typeof cached.hot_count === 'number') {
      return cached
    }
  }

  const [statsRow, syncRow, foldersRes, tagsRes] = await Promise.all([
    db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN library_layer = 'hot' THEN 1 ELSE 0 END), 0) AS hot_count,
          COALESCE(SUM(CASE WHEN library_layer = 'cold' THEN 1 ELSE 0 END), 0) AS cold_count,
          COALESCE(SUM(has_tldr), 0) AS tldr_count,
          COALESCE(SUM(has_note), 0) AS note_count,
          COALESCE(SUM(is_long_form), 0) AS long_form_count,
          COALESCE(SUM(is_x_article), 0) AS x_article_count,
          COALESCE(SUM(CASE WHEN has_image = 1 OR has_video = 1 THEN 1 ELSE 0 END), 0) AS media_count
        FROM bookmarks`,
      )
      .first<{
        total: number
        hot_count: number
        cold_count: number
        tldr_count: number
        note_count: number
        long_form_count: number
        x_article_count: number
        media_count: number
      }>(),
    db.prepare("SELECT value FROM sync_meta WHERE key = 'last_synced_at'").first<{ value: string }>(),
    db
      .prepare('SELECT folder AS name, COUNT(*) AS count FROM bookmarks GROUP BY folder ORDER BY count DESC, name ASC')
      .all<{ name: string; count: number }>(),
    db
      .prepare('SELECT tag, COUNT(*) AS count FROM bookmark_tags GROUP BY tag ORDER BY count DESC, tag ASC LIMIT 50')
      .all<{ tag: string; count: number }>(),
  ])

  const lastSynced = syncRow?.value ? Number(syncRow.value) : null
  const result: FacetsResponse = {
    total: Number(statsRow?.total ?? 0),
    hot_count: Number(statsRow?.hot_count ?? 0),
    cold_count: Number(statsRow?.cold_count ?? 0),
    tldr_count: Number(statsRow?.tldr_count ?? 0),
    note_count: Number(statsRow?.note_count ?? 0),
    long_form_count: Number(statsRow?.long_form_count ?? 0),
    x_article_count: Number(statsRow?.x_article_count ?? 0),
    media_count: Number(statsRow?.media_count ?? 0),
    last_synced_at: Number.isFinite(lastSynced) ? lastSynced : null,
    folders: (foldersRes.results ?? []).map((r) => ({
      name: r.name || '__uncategorized__',
      count: Number(r.count),
    })),
    tags: (tagsRes.results ?? []).map((r) => ({
      tag: r.tag,
      count: Number(r.count),
    })),
  }

  await db
    .prepare("INSERT INTO sync_meta (key, value) VALUES ('facets_cache', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(result))
    .first()
    .catch(() => {})

  return result
}

/** Deterministic daily selection prioritizing S-tier/TLDR/long-form bookmarks. */
export async function getDailyReview(
  db: D1Database,
  dateKey: string,
  seed: number,
  limit = 8,
): Promise<BookmarkCardItem[]> {
  const safeLimit = Math.min(20, Math.max(3, limit))
  // Deterministic hash offset from dateKey + seed
  let hash = 2166136261
  const key = `${dateKey}:${seed}`
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const absHash = Math.abs(hash)

  // Prefer Hot Library high-value bookmarks (ADR-0004: keep Cold Archive out of Daily Review unless no Hot items exist)
  const hotPoolCount = Number(
    (
      await db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bookmarks WHERE library_layer = 'hot' AND (has_tldr = 1 OR is_long_form = 1 OR likes >= 200)",
        )
        .first<{ cnt: number }>()
    )?.cnt ?? 0,
  )
  const hotTotalCount = Number(
    (await db.prepare("SELECT COUNT(*) AS cnt FROM bookmarks WHERE library_layer = 'hot'").first<{ cnt: number }>())
      ?.cnt ?? 0,
  )

  let whereClause = ''
  let totalCount = 0
  if (hotPoolCount >= safeLimit) {
    whereClause = "WHERE library_layer = 'hot' AND (has_tldr = 1 OR is_long_form = 1 OR likes >= 200)"
    totalCount = hotPoolCount
  } else if (hotTotalCount > 0) {
    whereClause = "WHERE library_layer = 'hot'"
    totalCount = hotTotalCount
  } else {
    totalCount = Number((await db.prepare('SELECT COUNT(*) AS cnt FROM bookmarks').first<{ cnt: number }>())?.cnt ?? 0)
  }
  if (totalCount === 0) return []

  // Spread picks across the library using deterministic stride offsets
  const picked: BookmarkCardItem[] = []
  const seen = new Set<string>()

  for (let i = 0; i < safeLimit; i++) {
    const step = Math.floor(totalCount / safeLimit) || 1
    const offset = (absHash + i * (step + 37)) % totalCount
    const row = await db
      .prepare(
        `SELECT
          tweet_id, sort_index, library_layer, screen_name, name, avatar,
          created_at, saved_at, folder, article_title, text,
          tldr_summary, note, url, likes, bookmarks_count, views,
          has_image, has_video, has_quote, has_tldr, has_note,
          is_long_form, is_x_article, tags_json, preview_media_json
        FROM bookmarks
        ${whereClause}
        ORDER BY tweet_id ASC
        LIMIT 1 OFFSET ?`,
      )
      .bind(offset)
      .first<BookmarkRow>()
    if (row && !seen.has(row.tweet_id)) {
      seen.add(row.tweet_id)
      picked.push(rowToCard(row))
    }
  }
  return picked
}
