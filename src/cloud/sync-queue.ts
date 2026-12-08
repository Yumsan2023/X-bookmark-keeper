/**
 * Desktop-to-Cloud Mirror incremental sync engine (ADR-0002).
 *
 * - Persists pending upsert/delete IDs in chrome.storage.local so nothing is lost if MV3 SW sleeps.
 * - Uses chrome.alarms debounce (8s) for coalescing rapid edits/syncs into compact batches.
 * - Retains failed IDs in the queue for automatic retry on next mutation or manual "立即同步".
 * - Strictly pushes only active `source === 'bookmark'` Hot Library posts.
 */
import { db } from '@/db/db'
import { getSettings } from '@/shared/storage'
import { STORAGE_KEYS, type CloudMirrorConfig, type CloudMirrorState, type Post } from '@/shared/types'
import {
  isMirrorEligiblePost,
  MIRROR_DELETE_BATCH_SIZE,
  MIRROR_UPSERT_BATCH_SIZE,
  toMirrorPayload,
  type MirrorStatsResponse,
} from './mirror-contract'

export const CLOUD_MIRROR_ALARM = 'bk-cloud-mirror-flush'
const DEBOUNCE_MS = 8_000

export interface CloudMirrorQueue {
  upserts: string[]
  deletes: string[]
}

let activeSyncPromise: Promise<CloudMirrorState> | null = null

export function normalizeEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && !!chrome.storage?.local
}

export async function readCloudQueue(): Promise<CloudMirrorQueue> {
  if (!hasChromeStorage()) return { upserts: [], deletes: [] }
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.cloudMirrorQueue)
    const raw = res[STORAGE_KEYS.cloudMirrorQueue] as Partial<CloudMirrorQueue> | undefined
    return {
      upserts: Array.isArray(raw?.upserts) ? raw.upserts.filter((x): x is string => typeof x === 'string' && !!x) : [],
      deletes: Array.isArray(raw?.deletes) ? raw.deletes.filter((x): x is string => typeof x === 'string' && !!x) : [],
    }
  } catch {
    return { upserts: [], deletes: [] }
  }
}

export async function writeCloudQueue(queue: CloudMirrorQueue): Promise<void> {
  if (!hasChromeStorage()) return
  await chrome.storage.local.set({ [STORAGE_KEYS.cloudMirrorQueue]: queue })
}

export async function readCloudMirrorState(): Promise<CloudMirrorState> {
  const queue = await readCloudQueue()
  if (!hasChromeStorage()) {
    return { status: 'idle', pendingUpserts: queue.upserts.length, pendingDeletes: queue.deletes.length }
  }
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.cloudMirrorState)
    const saved = (res[STORAGE_KEYS.cloudMirrorState] ?? {}) as Partial<CloudMirrorState>
    return {
      status: saved.status === 'syncing' || saved.status === 'error' ? saved.status : 'idle',
      lastSyncedAt: saved.lastSyncedAt,
      remoteCount: saved.remoteCount,
      pendingUpserts: queue.upserts.length,
      pendingDeletes: queue.deletes.length,
      progressDone: saved.progressDone,
      progressTotal: saved.progressTotal,
      lastError: saved.lastError,
    }
  } catch {
    return { status: 'idle', pendingUpserts: queue.upserts.length, pendingDeletes: queue.deletes.length }
  }
}

async function saveCloudMirrorState(patch: Partial<CloudMirrorState>): Promise<CloudMirrorState> {
  const prev = await readCloudMirrorState()
  const next: CloudMirrorState = { ...prev, ...patch }
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STORAGE_KEYS.cloudMirrorState]: next })
  }
  return next
}

async function scheduleDebouncedFlush(): Promise<void> {
  if (!hasChromeStorage()) return
  try {
    const settings = await getSettings()
    if (!isCloudMirrorConfigured(settings.cloudMirror) || !settings.cloudMirror.autoSync) return
    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      await chrome.alarms.create(CLOUD_MIRROR_ALARM, { when: Date.now() + DEBOUNCE_MS })
    }
  } catch {
    /* ignore in non-extension test environments */
  }
}

export function isCloudMirrorConfigured(cfg: CloudMirrorConfig | undefined): boolean {
  return !!(cfg?.enabled && normalizeEndpoint(cfg.endpoint || '') && (cfg.syncApiKey || '').trim())
}

/** Queue active bookmark IDs to be incrementally upserted to Cloud Mirror. */
export async function enqueueCloudUpserts(ids: string[]): Promise<void> {
  const clean = [...new Set(ids.map((x) => x.trim()).filter(Boolean))]
  if (!clean.length || !hasChromeStorage()) return
  try {
    const settings = await getSettings()
    if (!settings.cloudMirror.enabled) return
    const q = await readCloudQueue()
    const upsertSet = new Set([...q.upserts, ...clean])
    const deleteSet = new Set(q.deletes)
    for (const id of clean) deleteSet.delete(id)
    await writeCloudQueue({ upserts: [...upsertSet], deletes: [...deleteSet] })
    await scheduleDebouncedFlush()
  } catch {
    /* never break local DB writes due to cloud queue errors */
  }
}

/** Queue removed/unbookmarked IDs to be deleted from Cloud Mirror. */
export async function enqueueCloudDeletes(ids: string[]): Promise<void> {
  const clean = [...new Set(ids.map((x) => x.trim()).filter(Boolean))]
  if (!clean.length || !hasChromeStorage()) return
  try {
    const settings = await getSettings()
    if (!settings.cloudMirror.enabled) return
    const q = await readCloudQueue()
    const deleteSet = new Set([...q.deletes, ...clean])
    const upsertSet = new Set(q.upserts)
    for (const id of clean) upsertSet.delete(id)
    await writeCloudQueue({ upserts: [...upsertSet], deletes: [...deleteSet] })
    await scheduleDebouncedFlush()
  } catch {
    /* never break local DB writes due to cloud queue errors */
  }
}

async function mirrorFetch<T>(
  endpoint: string,
  syncApiKey: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const base = normalizeEndpoint(endpoint)
  if (!base) throw new Error('请先填写云端 Worker 地址')
  if (!syncApiKey.trim()) throw new Error('请先填写 Sync API Key')

  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${syncApiKey.trim()}`,
      ...(init?.headers ?? {}),
    },
  })
  const body = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string }
  if (!res.ok) {
    throw new Error(body.error || `云端接口返回 ${res.status}`)
  }
  return body
}

export async function testCloudMirrorConnection(
  endpoint: string,
  syncApiKey: string,
): Promise<MirrorStatsResponse> {
  const stats = await mirrorFetch<MirrorStatsResponse>(endpoint, syncApiKey, '/api/sync/stats', {
    method: 'GET',
  })
  await saveCloudMirrorState({
    status: 'idle',
    remoteCount: stats.count,
    lastSyncedAt: stats.last_synced_at ?? undefined,
    lastError: undefined,
  })
  return stats
}

/** Flush pending incremental upsert/delete queue to Cloud Mirror. */
export async function flushCloudMirrorQueue(opts: { force?: boolean } = {}): Promise<CloudMirrorState> {
  if (activeSyncPromise) return activeSyncPromise
  activeSyncPromise = (async () => {
    const settings = await getSettings()
    const cfg = settings.cloudMirror
    if (!isCloudMirrorConfigured(cfg)) {
      if (opts.force) throw new Error('请先启用并填写云端 Worker 地址与 Sync API Key')
      return readCloudMirrorState()
    }

    const q = await readCloudQueue()
    if (!q.upserts.length && !q.deletes.length) {
      if (opts.force) {
        const stats = await testCloudMirrorConnection(cfg.endpoint, cfg.syncApiKey)
        return saveCloudMirrorState({
          status: 'idle',
          remoteCount: stats.count,
          lastSyncedAt: stats.last_synced_at ?? Date.now(),
          lastError: undefined,
        })
      }
      return readCloudMirrorState()
    }

    const totalWork = q.upserts.length + q.deletes.length
    let done = 0
    await saveCloudMirrorState({
      status: 'syncing',
      progressDone: 0,
      progressTotal: totalWork,
      lastError: undefined,
    })

    let remainingUpserts = [...q.upserts]
    let remainingDeletes = [...q.deletes]

    try {
      // 1. Process upserts in batches; posts that became ineligible/missing are automatically converted to deletes.
      while (remainingUpserts.length > 0) {
        const batchIds = remainingUpserts.slice(0, MIRROR_UPSERT_BATCH_SIZE)
        const rows = await db.posts.bulkGet(batchIds)
        const eligible: Post[] = []
        const demotedDeletes: string[] = []
        rows.forEach((row, idx) => {
          const id = batchIds[idx]
          if (row && isMirrorEligiblePost(row)) eligible.push(row)
          else demotedDeletes.push(id)
        })

        if (eligible.length > 0) {
          const payloads = eligible.map((p) => toMirrorPayload(p))
          await mirrorFetch(cfg.endpoint, cfg.syncApiKey, '/api/sync/upsert', {
            method: 'POST',
            body: JSON.stringify({ posts: payloads }),
          })
        }
        if (demotedDeletes.length > 0) {
          remainingDeletes = [...new Set([...remainingDeletes, ...demotedDeletes])]
        }

        remainingUpserts = remainingUpserts.slice(batchIds.length)
        done += batchIds.length
        await writeCloudQueue({ upserts: remainingUpserts, deletes: remainingDeletes })
        await saveCloudMirrorState({
          status: 'syncing',
          pendingUpserts: remainingUpserts.length,
          pendingDeletes: remainingDeletes.length,
          progressDone: done,
          progressTotal: totalWork,
        })
      }

      // 2. Process deletes in batches
      while (remainingDeletes.length > 0) {
        const batchIds = remainingDeletes.slice(0, MIRROR_DELETE_BATCH_SIZE)
        await mirrorFetch(cfg.endpoint, cfg.syncApiKey, '/api/sync/delete', {
          method: 'POST',
          body: JSON.stringify({ tweet_ids: batchIds }),
        })
        remainingDeletes = remainingDeletes.slice(batchIds.length)
        done += batchIds.length
        await writeCloudQueue({ upserts: remainingUpserts, deletes: remainingDeletes })
        await saveCloudMirrorState({
          status: 'syncing',
          pendingUpserts: remainingUpserts.length,
          pendingDeletes: remainingDeletes.length,
          progressDone: done,
          progressTotal: totalWork,
        })
      }

      const stats = await mirrorFetch<MirrorStatsResponse>(cfg.endpoint, cfg.syncApiKey, '/api/sync/stats', {
        method: 'GET',
      })
      return saveCloudMirrorState({
        status: 'idle',
        remoteCount: stats.count,
        lastSyncedAt: Date.now(),
        pendingUpserts: 0,
        pendingDeletes: 0,
        progressDone: undefined,
        progressTotal: undefined,
        lastError: undefined,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await writeCloudQueue({ upserts: remainingUpserts, deletes: remainingDeletes })
      return saveCloudMirrorState({
        status: 'error',
        pendingUpserts: remainingUpserts.length,
        pendingDeletes: remainingDeletes.length,
        progressDone: undefined,
        progressTotal: undefined,
        lastError: msg,
      })
    }
  })()

  try {
    return await activeSyncPromise
  } finally {
    activeSyncPromise = null
  }
}

/** Stream the entire local Hot Library to Cloud Mirror in safe batches. */
export async function pushFullHotLibraryToCloud(): Promise<CloudMirrorState> {
  if (activeSyncPromise) return activeSyncPromise
  activeSyncPromise = (async () => {
    const settings = await getSettings()
    const cfg = settings.cloudMirror
    if (!isCloudMirrorConfigured(cfg)) {
      throw new Error('请先启用并填写云端 Worker 地址与 Sync API Key')
    }

    const all = await db.posts.toArray()
    const eligible = all.filter(isMirrorEligiblePost)
    const total = eligible.length

    await saveCloudMirrorState({
      status: 'syncing',
      progressDone: 0,
      progressTotal: total,
      lastError: undefined,
    })

    try {
      for (let i = 0; i < eligible.length; i += MIRROR_UPSERT_BATCH_SIZE) {
        const chunk = eligible.slice(i, i + MIRROR_UPSERT_BATCH_SIZE)
        const payloads = chunk.map((p) => toMirrorPayload(p))
        await mirrorFetch(cfg.endpoint, cfg.syncApiKey, '/api/sync/upsert', {
          method: 'POST',
          body: JSON.stringify({ posts: payloads }),
        })
        await saveCloudMirrorState({
          status: 'syncing',
          progressDone: Math.min(total, i + chunk.length),
          progressTotal: total,
        })
      }

      // Also flush any pending deletes after full upsert
      const q = await readCloudQueue()
      if (q.deletes.length > 0) {
        for (let i = 0; i < q.deletes.length; i += MIRROR_DELETE_BATCH_SIZE) {
          await mirrorFetch(cfg.endpoint, cfg.syncApiKey, '/api/sync/delete', {
            method: 'POST',
            body: JSON.stringify({ tweet_ids: q.deletes.slice(i, i + MIRROR_DELETE_BATCH_SIZE) }),
          })
        }
      }
      await writeCloudQueue({ upserts: [], deletes: [] })

      const stats = await mirrorFetch<MirrorStatsResponse>(cfg.endpoint, cfg.syncApiKey, '/api/sync/stats', {
        method: 'GET',
      })
      return saveCloudMirrorState({
        status: 'idle',
        remoteCount: stats.count,
        lastSyncedAt: Date.now(),
        pendingUpserts: 0,
        pendingDeletes: 0,
        progressDone: undefined,
        progressTotal: undefined,
        lastError: undefined,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return saveCloudMirrorState({
        status: 'error',
        progressDone: undefined,
        progressTotal: undefined,
        lastError: msg,
      })
    }
  })()

  try {
    return await activeSyncPromise
  } finally {
    activeSyncPromise = null
  }
}
