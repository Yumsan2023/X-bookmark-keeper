import { mergePostTags } from '@/ai/classify'
import type { Folder, Post, PostSource } from '@/shared/types'
import { postSource } from '@/shared/types'
import type { ParsedPost } from '@/api/parser'
import {
  postMatchesAccountExport,
  resolveAccountExportTarget,
  type AccountExportSelection,
} from '@/backup/account-library'
import { UNKNOWN_ACCOUNT, addAccount, decideDelete, normalizeHandle, postAccounts } from '@/shared/accounts'
import { enqueueCloudDeletes, enqueueCloudUpserts } from '@/cloud/sync-queue'
import { db } from './db'

/** 为新同步的书签自动附加「长文章 / X文章 / 长Quote」形态标签，避免新入库内容漏进智能分类 */
function inferAutoFormTags(p: Pick<ParsedPost, 'has_article' | 'has_quote' | 'text' | 'quoted'>): string[] {
  const tags: string[] = []
  const textLen = (p.text || '').trim().length
  const qTextLen = (p.quoted?.text || '').trim().length
  const hasQuotedArticle = !!(p.quoted?.article_title || p.quoted?.article_id)
  const isXArticle = p.has_article === 1 || hasQuotedArticle
  const isLongArticle = isXArticle || textLen >= 600
  const isLongQuote = p.has_quote === 1 && (textLen >= 260 || qTextLen >= 500 || hasQuotedArticle)
  if (isLongArticle) tags.push('长文章')
  if (isXArticle) tags.push('X文章')
  if (isLongQuote) tags.push('长Quote')
  return tags
}

/** 把解析结果合并进本地记录: 保留本地字段 (标签/文件夹/备注/线程/saved_at/source) */
export function mergePost(
  existing: Post | undefined,
  p: ParsedPost,
  runId: string,
  opts: { folder?: string; keepSortIndex?: boolean; source?: PostSource; account?: string } = {},
): Post {
  const now = Date.now()
  const incomingSource: PostSource = opts.source ?? 'bookmark'
  const account = incomingSource === 'bookmark' ? normalizeHandle(opts.account) : ''
  if (!existing) {
    return {
      ...p,
      folder: opts.folder ?? '',
      tags: inferAutoFormTags(p),
      status: 'active',
      saved_at: now,
      sync_run: runId,
      source: incomingSource,
      accounts: account ? [account] : [],
    }
  }
  // 已是书签的帖: 不被 timeline 降级; 文件夹不被 timeline 覆盖
  // timeline 帖再被书签同步命中: 升级为 bookmark, 并清掉 timeline:@ 文件夹(除非显式指定 folder)
  const wasBookmark = postSource(existing) === 'bookmark'
  const nextSource: PostSource = wasBookmark || incomingSource === 'bookmark' ? 'bookmark' : 'timeline'
  let nextFolder: string
  if (incomingSource === 'timeline' && wasBookmark) {
    nextFolder = existing.folder
  } else if (incomingSource === 'bookmark' && opts.folder !== undefined) {
    nextFolder = opts.folder
  } else if (incomingSource === 'bookmark' && postSource(existing) === 'timeline') {
    nextFolder = existing.folder.startsWith('timeline:@') ? '' : existing.folder
  } else {
    nextFolder = opts.folder ?? existing.folder
  }
  const keepExistingText =
    existing.text.length > p.text.length &&
    (!!existing.article_fetched_at || existing.has_article === 1 || existing.text.length - p.text.length >= 120)
  const mergedQuoted = p.quoted
    ? {
        ...existing.quoted,
        ...p.quoted,
        text:
          existing.quoted && existing.quoted.text.length > p.quoted.text.length
            ? existing.quoted.text
            : p.quoted.text,
        article_text:
          existing.quoted?.article_text &&
          existing.quoted.article_text.length > (p.quoted.article_text?.length ?? 0)
            ? existing.quoted.article_text
            : p.quoted.article_text,
        article_title: p.quoted.article_title || existing.quoted?.article_title,
        article_id: p.quoted.article_id || existing.quoted?.article_id,
      }
    : existing.quoted

  return {
    ...existing,
    ...p,
    text: keepExistingText ? existing.text : p.text,
    quoted: mergedQuoted,
    article_title: p.article_title || existing.article_title,
    article_fetched_at: p.article_fetched_at ?? existing.article_fetched_at,
    // 文件夹时间线里的 sortIndex 与书签总表不同, 不覆盖已有值
    sort_index: opts.keepSortIndex || (incomingSource === 'timeline' && wasBookmark) ? existing.sort_index : p.sort_index,
    folder: nextFolder,
    tags: existing.tags,
    note: existing.note,
    tldr: existing.tldr,
    thread: existing.thread,
    thread_fetched_at: existing.thread_fetched_at,
    saved_at: existing.saved_at,
    status: 'active',
    deleted_at: undefined,
    sync_run: runId,
    source: nextSource,
    accounts: account ? addAccount(existing.accounts, account) : postAccounts(existing),
  }
}

export interface UpsertResult {
  added: number
  updated: number
  /** 页内已存在的 tweet_id (用于增量同步提前结束) */
  existingIds: string[]
}

export async function upsertParsed(
  parsed: ParsedPost[],
  runId: string,
  opts: { folder?: string; keepSortIndex?: boolean; source?: PostSource; account?: string; respectTombstones?: boolean } = {},
): Promise<UpsertResult> {
  if (!parsed.length) return { added: 0, updated: 0, existingIds: [] }
  const ids = parsed.map((p) => p.tweet_id)
  const [existing, tombRows] = await Promise.all([
    db.posts.bulkGet(ids),
    opts.respectTombstones ? db.coldTombstones.bulkGet(ids) : Promise.resolve([]),
  ])
  const tombSet = new Set<string>()
  for (const t of tombRows) if (t?.tweet_id) tombSet.add(t.tweet_id)

  const existingIds: string[] = []
  let added = 0
  let updated = 0
  const merged: Post[] = []
  parsed.forEach((p, i) => {
    const ex = existing[i]
    if (!ex && tombSet.has(p.tweet_id)) {
      // Cold-archived or previously cleaned item: treat as already seen so incremental sync stops cleanly.
      existingIds.push(p.tweet_id)
      return
    }
    if (ex) {
      updated++
      // 之前被标记为 "unbookmarked" 的算作新书签, 不触发增量提前结束
      if (ex.status === 'active') existingIds.push(p.tweet_id)
    } else added++
    merged.push(mergePost(ex, p, runId, opts))
  })
  if (merged.length) {
    await db.posts.bulkPut(merged)
    const mirrorIds = merged.filter((p) => postSource(p) === 'bookmark' && p.status !== 'unbookmarked').map((p) => p.tweet_id)
    if (mirrorIds.length) await enqueueCloudUpserts(mirrorIds)
  }
  return { added, updated, existingIds }
}

export async function markTweetsDeleted(ids: string[], runId: string): Promise<number> {
  if (!ids.length) return 0
  const now = Date.now()
  let n = 0
  await db.transaction('rw', db.posts, async () => {
    for (const id of ids) {
      const p = await db.posts.get(id)
      if (p && p.status !== 'tweet_deleted') {
        await db.posts.update(id, { status: 'tweet_deleted', deleted_at: now, sync_run: runId })
        n++
      } else if (p) {
        await db.posts.update(id, { sync_run: runId })
      }
    }
  })
  return n
}

/**
 * 全量同步结束后: 本次 run 没看到的 active 书签 = X 端已取消书签, 本地标记 unbookmarked (不删除)。
 * safetyMin: 本次 run 看到的书签数低于该值而本地很多时视为异常, 不执行 (防止接口返回空页造成误标)。
 *
 * 有 owner 时只移掉这个账号的标记; 其他账号还在就保持 active, 也不动没有账号的旧数据。
 * 没有 owner 时, 库里已有账号标记, 或调用方说明「本应有账号」(expectAccount), 一律不把空白账号整库标成已取消。
 * 返回 -2 表示因此跳过。
 */
export async function markUnbookmarkedNotSeen(
  runId: string,
  seenCount: number,
  account?: string,
  opts?: { expectAccount?: boolean },
): Promise<number> {
  const isBookmark = (p: Post) => postSource(p) === 'bookmark'
  const owner = normalizeHandle(account)
  if (!owner) {
    if (opts?.expectAccount) return -2
    // No confirmed account, but the library already has account stamps: do not mass-unbookmark other accounts.
    const stamped = await db.posts.orderBy('accounts').limit(1).count()
    if (stamped > 0) return -2
    const bookmarkActive = await db.posts.where('status').equals('active').filter(isBookmark).count()
    if (bookmarkActive > 20 && seenCount < bookmarkActive * 0.3) return -1
    const now = Date.now()
    const unbookmarkedIds: string[] = []
    await db.posts
      .where('status')
      .equals('active')
      .filter((p) => isBookmark(p) && p.sync_run !== runId)
      .modify((p) => {
        p.status = 'unbookmarked'
        p.deleted_at = now
        unbookmarkedIds.push(p.tweet_id)
      })
    if (unbookmarkedIds.length) await enqueueCloudDeletes(unbookmarkedIds)
    return unbookmarkedIds.length
  }
  const owns = (p: Post) => p.status === 'active' && isBookmark(p) && postAccounts(p).includes(owner)
  const ownedActive = await db.posts.where('accounts').equals(owner).filter(owns).count()
  if (ownedActive > 20 && seenCount < ownedActive * 0.3) return -1
  const now = Date.now()
  const unbookmarkedIds: string[] = []
  await db.posts
    .where('accounts')
    .equals(owner)
    .filter((p) => owns(p) && p.sync_run !== runId)
    .modify((p) => {
      const left = postAccounts(p).filter((a) => a !== owner)
      p.accounts = left
      if (!left.length) {
        p.status = 'unbookmarked'
        p.deleted_at = now
        unbookmarkedIds.push(p.tweet_id)
      }
    })
  if (unbookmarkedIds.length) await enqueueCloudDeletes(unbookmarkedIds)
  return unbookmarkedIds.length
}

/** Drop one owning account after X accepted DeleteBookmark. */
export async function releaseBookmark(tweetId: string, account: string, removeLocal: boolean): Promise<'missing' | 'keep' | 'remove' | 'unbookmark'> {
  const post = await db.posts.get(tweetId)
  if (!post) return 'missing'
  const decision = decideDelete(post, account, removeLocal)
  if (decision.kind === 'remove') {
    await db.posts.delete(tweetId)
    await enqueueCloudDeletes([tweetId])
  } else if (decision.kind === 'keep') {
    await db.posts.update(tweetId, { accounts: decision.accounts })
  } else {
    await db.posts.update(tweetId, { accounts: decision.accounts, status: 'unbookmarked', deleted_at: Date.now() })
    await enqueueCloudDeletes([tweetId])
  }
  return decision.kind
}

export async function listBookmarkAccounts(): Promise<{ account: string; count: number }[]> {
  const keys = (await db.posts.orderBy('accounts').uniqueKeys()) as string[]
  const rows = await Promise.all(
    keys.filter((account) => account && account !== UNKNOWN_ACCOUNT).map(async (account) => ({
      account,
      count: await db.posts.where('accounts').equals(account).count(),
    })),
  )
  return rows.sort((a, b) => b.count - a.count || a.account.localeCompare(b.account))
}

/** Bookmarks synced before an account stamp existed. Timeline rows are not included. */
export async function countUnstampedBookmarks(): Promise<number> {
  return db.posts.filter((post) => postMatchesAccountExport(post, { account: UNKNOWN_ACCOUNT })).count()
}

/**
 * Posts for a one-account library export.
 * A named account uses the `accounts` index. Unstamped rows are not in that
 * index, so including them (or exporting only them) reads the table.
 */
async function postsStampedAs(target: string): Promise<Post[]> {
  const keys = ((await db.posts.orderBy('accounts').uniqueKeys()) as string[]).filter((key) => normalizeHandle(key) === target)
  if (!keys.length) return []
  const batches = await Promise.all(keys.map((key) => db.posts.where('accounts').equals(key).toArray()))
  const byId = new Map<string, Post>()
  for (const post of batches.flat()) {
    if (postMatchesAccountExport(post, { account: target })) byId.set(post.tweet_id, post)
  }
  return [...byId.values()]
}

export async function postsForAccountExport(selection: AccountExportSelection): Promise<Post[]> {
  const target = resolveAccountExportTarget(selection.account)
  if (!target) return []
  if (target === UNKNOWN_ACCOUNT) {
    return db.posts.filter((post) => postMatchesAccountExport(post, { account: UNKNOWN_ACCOUNT })).toArray()
  }
  const named = await postsStampedAs(target)
  if (!selection.includeUnknown) return named
  const unknown = await db.posts.filter((post) => postMatchesAccountExport(post, { account: UNKNOWN_ACCOUNT })).toArray()
  const byId = new Map<string, Post>()
  for (const post of [...named, ...unknown]) byId.set(post.tweet_id, post)
  return [...byId.values()]
}

export async function getAllPosts(): Promise<Post[]> {
  return db.posts.toArray()
}

export async function getPosts(ids: string[]): Promise<Post[]> {
  return (await db.posts.bulkGet(ids)).filter(Boolean) as Post[]
}

export async function countPosts(): Promise<number> {
  return db.posts.count()
}

export async function newestActiveSortIndex(): Promise<string | undefined> {
  const last = await db.posts.orderBy('sort_index').filter((p) => p.status === 'active').last()
  return last?.sort_index
}

// ---------------- For You 画像采样（M3，设计 §3.3） ----------------

export interface SampledBookmark {
  tweet_id: string;
  /** text + quoted.text，截断 500 字符（画像与打分同一截断） */
  text: string;
  screen_name: string;
  tags: string[];
  likes: number | null;
  views: number | null;
  saved_at: number;
}

export const FORYOU_SAMPLE_TEXT_MAX = 500;

/** 采样用的文本：正文 + 引用正文，截断 500 字符。 */
export function sampleTextOf(p: Post): string {
  const text = [p.text || "", p.quoted?.text || ""].filter(Boolean).join("\n");
  return text.slice(0, FORYOU_SAMPLE_TEXT_MAX);
}

/**
 * 画像采样：active 书签里按 saved_at 取最新 nRecent 条，再从其余里
 * 随机取 nRandom 条（默认各 1500，上限 3000）。返回已去重、按 saved_at
 * 降序的样本。库为空时返回 []，调用方（runner）再报“先同步书签”。
 * 注意：posts 表没有 saved_at 索引，这里读全表过滤后内存排序——
 * 6 万条规模的一次性 Job 可接受，画像构建不是每 tick 的操作。
 */
export async function sampleBookmarks(
  opts: { nRecent?: number; nRandom?: number; random?: () => number } = {},
): Promise<SampledBookmark[]> {
  const nRecent = Math.max(0, opts.nRecent ?? 1500);
  const nRandom = Math.max(0, opts.nRandom ?? 1500);
  const random = opts.random ?? Math.random;
  const all = await db.posts
    .where("status")
    .equals("active")
    .filter((p) => postSource(p) === "bookmark")
    .toArray();
  all.sort((a, b) => (b.saved_at ?? 0) - (a.saved_at ?? 0));
  const recent = all.slice(0, nRecent);
  const rest = all.slice(nRecent);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const picked = [...recent, ...rest.slice(0, nRandom)];
  const seen = new Set<string>();
  return picked
    .filter((p) => {
      if (seen.has(p.tweet_id)) return false;
      seen.add(p.tweet_id);
      return true;
    })
    .map((p) => ({
      tweet_id: p.tweet_id,
      text: sampleTextOf(p),
      screen_name: p.screen_name,
      tags: p.tags ?? [],
      likes: typeof p.metrics?.likes === "number" ? p.metrics.likes : null,
      views: typeof p.metrics?.views === "number" ? p.metrics.views : null,
      saved_at: p.saved_at ?? 0,
    }));
}

// ---------------- 增量索引脏队列（确保编辑旧帖标签/文件夹/笔记也能毫秒级同步到 MiniSearch） ----------------

const DIRTY_IDS_KEY = 'bk_dirty_post_ids'

export async function recordDirtyPostIds(ids: string[]): Promise<void> {
  if (!ids.length || typeof chrome === 'undefined' || !chrome.storage?.local) return
  try {
    const got = await chrome.storage.local.get(DIRTY_IDS_KEY)
    const prev = Array.isArray(got[DIRTY_IDS_KEY]) ? (got[DIRTY_IDS_KEY] as string[]) : []
    const merged = [...new Set([...prev, ...ids.filter(Boolean)])].slice(-500)
    await chrome.storage.local.set({ [DIRTY_IDS_KEY]: merged })
  } catch {
    /* ignore */
  }
  await enqueueCloudUpserts(ids)
}

export async function drainDirtyPostIds(): Promise<string[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return []
  try {
    const got = await chrome.storage.local.get(DIRTY_IDS_KEY)
    const list = Array.isArray(got[DIRTY_IDS_KEY]) ? (got[DIRTY_IDS_KEY] as string[]) : []
    if (list.length) await chrome.storage.local.set({ [DIRTY_IDS_KEY]: [] })
    return list
  } catch {
    return []
  }
}

// ---------------- 标签 ----------------

export function normalizeTag(t: string): string {
  return t.trim().replace(/^#/, '').replace(/\s+/g, '-')
}

export async function addTags(ids: string[], tags: string[]): Promise<void> {
  const norm = tags.map(normalizeTag).filter(Boolean)
  if (!norm.length) return
  await db.transaction('rw', db.posts, async () => {
    await db.posts
      .where('tweet_id')
      .anyOf(ids)
      .modify((p) => {
        p.tags = [...new Set([...(p.tags ?? []), ...norm])]
      })
  })
  await recordDirtyPostIds(ids)
}

/** One transaction: merge suggested tags onto each post. Does not remove existing tags. */
export async function applyTagsToPosts(assignments: Iterable<[string, string[]]>): Promise<number> {
  const rows = [...assignments].filter(([, tags]) => tags.some((t) => normalizeTag(t)))
  if (!rows.length) return 0
  await db.transaction('rw', db.posts, async () => {
    for (const [id, tags] of rows) {
      await db.posts.where('tweet_id').equals(id).modify((p) => {
        p.tags = mergePostTags(p.tags, tags)
      })
    }
  })
  await enqueueCloudUpserts(rows.map(([id]) => id))
  return rows.length
}

export async function removeTags(ids: string[], tags: string[]): Promise<void> {
  const rm = new Set(tags.map(normalizeTag))
  await db.posts
    .where('tweet_id')
    .anyOf(ids)
    .modify((p) => {
      p.tags = (p.tags ?? []).filter((t) => !rm.has(t))
    })
  await recordDirtyPostIds(ids)
}

export async function renameTag(from: string, to: string): Promise<number> {
  const t = normalizeTag(to)
  if (!t) return 0
  const changedIds: string[] = []
  await db.posts
    .where('tags')
    .equals(from)
    .modify((p) => {
      p.tags = [...new Set(p.tags.map((x) => (x === from ? t : x)))]
      changedIds.push(p.tweet_id)
    })
  if (changedIds.length) await enqueueCloudUpserts(changedIds)
  return changedIds.length
}

export async function deleteTag(tag: string): Promise<number> {
  const changedIds: string[] = []
  await db.posts
    .where('tags')
    .equals(tag)
    .modify((p) => {
      p.tags = p.tags.filter((x) => x !== tag)
      changedIds.push(p.tweet_id)
    })
  if (changedIds.length) await enqueueCloudUpserts(changedIds)
  return changedIds.length
}

/** 用 multiEntry 索引取唯一 tag + where.count(), 避免 each 全表载入阻塞 UI */
export async function listTags(): Promise<{ tag: string; count: number }[]> {
  const keys = (await db.posts.orderBy('tags').uniqueKeys()) as string[]
  const counts = await Promise.all(
    keys.map(async (tag) => ({ tag, count: await db.posts.where('tags').equals(tag).count() })),
  )
  return counts.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

/** 仅标签名, 不计 count (打开 UI 时可先展示) */
export async function listTagNames(): Promise<string[]> {
  return (await db.posts.orderBy('tags').uniqueKeys()) as string[]
}

export async function setNote(id: string, note: string): Promise<void> {
  await db.posts.update(id, { note })
  await recordDirtyPostIds([id])
}

// ---------------- 文件夹 ----------------

/** 文件夹列表: 名称先返回, count 用索引 where.count() 并行补齐, 不 toArray 全表 */
export async function listFolders(): Promise<(Folder & { count: number })[]> {
  const folders = await db.folders.toArray()
  const withCounts = await Promise.all(
    folders.map(async (f) => ({ ...f, count: await db.posts.where('folder').equals(f.name).count() })),
  )
  return withCounts.sort((a, b) => a.name.localeCompare(b.name))
}

export async function listFoldersWithoutCounts(): Promise<Folder[]> {
  return (await db.folders.toArray()).sort((a, b) => a.name.localeCompare(b.name))
}

export async function upsertFolder(f: Folder): Promise<void> {
  const ex = await db.folders.get(f.name)
  await db.folders.put({ ...f, x_id: f.x_id ?? ex?.x_id, created_at: ex?.created_at ?? f.created_at })
}

export async function createLocalFolder(name: string): Promise<void> {
  const n = name.trim()
  if (!n) throw new Error('empty folder name')
  if (await db.folders.get(n)) return
  await db.folders.put({ name: n, source: 'local', created_at: Date.now() })
}

export async function renameFolder(from: string, to: string): Promise<void> {
  const n = to.trim()
  if (!n || n === from) return
  const changedIds: string[] = []
  await db.transaction('rw', db.posts, db.folders, async () => {
    const f = await db.folders.get(from)
    if (!f) return
    if (await db.folders.get(n)) throw new Error('folder exists')
    await db.folders.delete(from)
    await db.folders.put({ ...f, name: n })
    await db.posts
      .where('folder')
      .equals(from)
      .modify((p) => {
        p.folder = n
        changedIds.push(p.tweet_id)
      })
  })
  if (changedIds.length) await enqueueCloudUpserts(changedIds)
}

export async function deleteFolder(name: string): Promise<void> {
  const changedIds: string[] = []
  await db.transaction('rw', db.posts, db.folders, async () => {
    await db.folders.delete(name)
    await db.posts
      .where('folder')
      .equals(name)
      .modify((p) => {
        p.folder = ''
        changedIds.push(p.tweet_id)
      })
  })
  if (changedIds.length) await enqueueCloudUpserts(changedIds)
}

export async function moveToFolder(ids: string[], folder: string): Promise<void> {
  if (folder) await createLocalFolderIfMissing(folder)
  await db.posts.where('tweet_id').anyOf(ids).modify({ folder })
  await recordDirtyPostIds(ids)
}

async function createLocalFolderIfMissing(name: string) {
  if (!(await db.folders.get(name))) await db.folders.put({ name, source: 'local', created_at: Date.now() })
}

// ---------------- 删除 / 清空 / 备份 ----------------

export async function removeLocal(ids: string[]): Promise<void> {
  await db.posts.bulkDelete(ids)
  await enqueueCloudDeletes(ids)
}

export async function markUnbookmarked(ids: string[]): Promise<void> {
  const now = Date.now()
  await db.posts.where('tweet_id').anyOf(ids).modify({ status: 'unbookmarked', deleted_at: now })
  await enqueueCloudDeletes(ids)
}

export async function clearAll(): Promise<void> {
  await db.transaction('rw', db.posts, db.folders, db.searchMeta, async () => {
    await db.posts.clear()
    await db.folders.clear()
    await db.searchMeta.clear()
  })
}

/** Bookmark-only snapshot kept for older files. The options page backup is src/backup. */
export interface Backup {
  app: 'bookmark-keeper'
  version: 1
  exported_at: number
  posts: Post[]
  folders: Folder[]
}

export async function createBackup(): Promise<Backup> {
  return {
    app: 'bookmark-keeper',
    version: 1,
    exported_at: Date.now(),
    posts: await db.posts.toArray(),
    folders: await db.folders.toArray(),
  }
}

export function validateBackup(b: any): b is Backup {
  return !!b && b.app === 'bookmark-keeper' && Array.isArray(b.posts) && Array.isArray(b.folders)
}

/** 导入备份: 同 tweet_id 以备份为准合并 (标签取并集) */
export async function importBackup(b: Backup): Promise<{ posts: number; folders: number }> {
  if (!validateBackup(b)) throw new Error('不是有效的 X Toolkit 备份文件')
  const chunk = 500
  for (let i = 0; i < b.posts.length; i += chunk) {
    const part = b.posts.slice(i, i + chunk)
    const existing = await db.posts.bulkGet(part.map((p) => p.tweet_id))
    await db.posts.bulkPut(
      part.map((p, j) => {
        const ex = existing[j]
        const accounts = [...new Set([...postAccounts(ex), ...postAccounts(p)].map((a) => normalizeHandle(a)).filter(Boolean))]
        return ex ? { ...p, tags: [...new Set([...(ex.tags ?? []), ...(p.tags ?? [])])], accounts } : { ...p, accounts }
      }),
    )
  }
  await db.folders.bulkPut(b.folders)
  return { posts: b.posts.length, folders: b.folders.length }
}
