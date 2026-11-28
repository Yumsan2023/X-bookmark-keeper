import { useEffect, useState } from 'react'
import { Sparkles, RefreshCw, CheckCircle2 } from 'lucide-react'
import type { BookmarkCardItem } from '../../worker/types'
import { fetchDailyReview } from '../api'
import { loadLocalDailyState, saveLocalDailyState } from '../offline-cache'
import { BookmarkCard } from './BookmarkCard'

function todayKey(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function DailyReviewTab({
  cachedIds,
  onOpenPost,
  onSelectFolder,
  onSelectTag,
}: {
  cachedIds: Set<string>
  onOpenPost: (id: string) => void
  onSelectFolder: (folder: string) => void
  onSelectTag: (tag: string) => void
}) {
  const today = todayKey()
  const [items, setItems] = useState<BookmarkCardItem[]>([])
  const [seed, setSeed] = useState(0)
  const [reviewedIds, setReviewedIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async (nextSeed: number, forceFetch = false) => {
    setError('')
    if (!forceFetch) {
      const local = loadLocalDailyState(today)
      if (local && local.items.length > 0) {
        setItems(local.items)
        setSeed(local.seed)
        setReviewedIds(local.reviewedIds)
        setLoading(false)
        return
      }
    }
    setLoading(true)
    try {
      const res = await fetchDailyReview(today, nextSeed, 8)
      setItems(res.items)
      setSeed(nextSeed)
      const nextReviewed = forceFetch ? [] : reviewedIds
      setReviewedIds(nextReviewed)
      saveLocalDailyState({ date: today, seed: nextSeed, reviewedIds: nextReviewed, items: res.items })
    } catch (err) {
      const local = loadLocalDailyState(today)
      if (local) {
        setItems(local.items)
        setSeed(local.seed)
        setReviewedIds(local.reviewedIds)
      } else {
        setError(err instanceof Error ? err.message : '加载每日唤醒失败')
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(0, false)
  }, [])

  const toggleReviewed = (id: string) => {
    const next = reviewedIds.includes(id) ? reviewedIds.filter((x) => x !== id) : [...reviewedIds, id]
    setReviewedIds(next)
    saveLocalDailyState({ date: today, seed, reviewedIds: next, items })
  }

  const reviewedSet = new Set(reviewedIds)
  const doneCount = items.filter((i) => reviewedSet.has(i.tweet_id)).length

  return (
    <div className="mx-auto max-w-2xl space-y-3 px-3 pb-24 pt-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-base font-bold">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <span>每日唤醒 · {today}</span>
          </h2>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
            优先抽取含 TLDR 与长文精华 · 今日进度 {doneCount} / {items.length}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load(seed + 1, true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium active:opacity-75 disabled:opacity-50"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>换一批</span>
        </button>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
        <div
          className="h-full rounded-full bg-emerald-500 transition-all duration-300"
          style={{ width: `${items.length ? (doneCount / items.length) * 100 : 0}%` }}
        />
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-36 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center text-sm" style={{ color: 'var(--muted)' }}>
          云端热库尚无书签，请先从桌面端或灌库脚本同步。
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const done = reviewedSet.has(item.tweet_id)
            return (
              <div key={item.tweet_id} className={done ? 'opacity-65 transition-opacity' : ''}>
                <BookmarkCard
                  item={item}
                  offlineReady={cachedIds.has(item.tweet_id)}
                  onOpen={(id) => {
                    if (!done) toggleReviewed(id)
                    onOpenPost(id)
                  }}
                  onSelectFolder={onSelectFolder}
                  onSelectTag={onSelectTag}
                />
                <div className="mt-1 flex justify-end px-1">
                  <button
                    type="button"
                    onClick={() => toggleReviewed(item.tweet_id)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium"
                    style={{ color: done ? '#10b981' : 'var(--muted)' }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{done ? '今日已回顾' : '标记已回顾'}</span>
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
