import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Sparkles,
  StickyNote,
  Lock,
  Link2,
  X,
  Heart,
  Bookmark,
  Eye,
  MessageCircle,
  Repeat2,
  WifiOff,
} from 'lucide-react'
import type { MediaItem, MirrorPostPayload } from '../../worker/types'
import { fetchBookmarkDetail } from '../api'
import { cachePostForOffline, getCachedPost } from '../offline-cache'
import { evaluateSwipeLock, isInLeftEdgeZone, shouldDismissSwipe } from '../swipe-back'
import { Highlight } from './Highlight'

function formatFullDate(ts: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function ReaderSheet({
  tweetId,
  highlightTerms = [],
  onClose,
  onSelectFolder,
  onSelectTag,
}: {
  tweetId: string
  highlightTerms?: string[]
  onClose: () => void
  onSelectFolder: (folder: string) => void
  onSelectTag: (tag: string) => void
}) {
  const [post, setPost] = useState<MirrorPostPayload | null>(() => getCachedPost(tweetId))
  const [loading, setLoading] = useState(!post)
  const [offlineFallback, setOfflineFallback] = useState(false)
  const [error, setError] = useState('')
  const [tldrExpanded, setTldrExpanded] = useState(true)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)

  // Interactive left-edge swipe-right to dismiss (iOS native feel)
  const [dragX, setDragX] = useState(0)
  const [animating, setAnimating] = useState(false)
  const [closing, setClosing] = useState(false)
  const swipeRef = useRef<{
    active: boolean
    locked: 'pending' | 'dragging' | 'aborted'
    startX: number
    startY: number
    startTime: number
    lastX: number
  }>({ active: false, locked: 'aborted', startX: 0, startY: 0, startTime: 0, lastX: 0 })

  const dismissWithAnimation = useCallback(() => {
    if (closing) return
    setClosing(true)
    setAnimating(true)
    setDragX(window.innerWidth || 400)
    window.setTimeout(() => {
      onClose()
    }, 190)
  }, [closing, onClose])

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (closing || lightboxUrl || e.touches.length !== 1) return
    const touch = e.touches[0]
    if (!isInLeftEdgeZone(touch.clientX)) {
      swipeRef.current.active = false
      return
    }
    setAnimating(false)
    swipeRef.current = {
      active: true,
      locked: 'pending',
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: performance.now(),
      lastX: touch.clientX,
    }
  }

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = swipeRef.current
    if (!st.active || st.locked === 'aborted' || e.touches.length !== 1) return
    const touch = e.touches[0]
    const dx = touch.clientX - st.startX
    const dy = touch.clientY - st.startY
    st.lastX = touch.clientX

    if (st.locked === 'pending') {
      const next = evaluateSwipeLock(dx, dy)
      st.locked = next
      if (next === 'aborted') {
        st.active = false
        return
      }
      if (next === 'pending') return
    }

    if (st.locked === 'dragging') {
      setDragX(Math.max(0, dx))
    }
  }

  const handleTouchEnd = () => {
    const st = swipeRef.current
    if (!st.active) return
    st.active = false
    if (st.locked !== 'dragging') {
      setDragX(0)
      return
    }
    const dx = Math.max(0, st.lastX - st.startX)
    const elapsed = performance.now() - st.startTime
    const vw = window.innerWidth || 390
    if (shouldDismissSwipe(dx, elapsed, vw)) {
      dismissWithAnimation()
    } else {
      setAnimating(true)
      setDragX(0)
      window.setTimeout(() => setAnimating(false), 210)
    }
  }

  // Lightbox swipe-right / swipe-down to close lightbox
  const lbSwipeRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    let active = true
    const cached = getCachedPost(tweetId)
    if (cached) {
      setPost(cached)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setError('')
    setOfflineFallback(false)

    fetchBookmarkDetail(tweetId)
      .then((fresh) => {
        if (!active) return
        setPost(fresh)
        cachePostForOffline(fresh)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!active) return
        if (cached) {
          setOfflineFallback(true)
          setLoading(false)
        } else {
          setError(err instanceof Error ? err.message : '加载失败')
          setLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [tweetId])

  const renderMedia = (items: MediaItem[]) => {
    if (!items.length) return null
    return (
      <div className="mt-3 space-y-2.5">
        {items.map((m, idx) =>
          (m.type === 'video' || m.type === 'animated_gif') && m.video_url ? (
            <video
              key={`${m.video_url}-${idx}`}
              src={m.video_url}
              poster={m.url}
              controls
              playsInline
              loop={m.type === 'animated_gif'}
              className="w-full rounded-2xl border bg-black"
              style={{ borderColor: 'var(--border)' }}
            />
          ) : (
            <button
              key={`${m.url}-${idx}`}
              type="button"
              onClick={() => setLightboxUrl(m.url)}
              className="block w-full overflow-hidden rounded-2xl border text-left"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
            >
              <img
                src={m.url}
                alt={m.alt || ''}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="max-h-[480px] w-full object-contain"
              />
            </button>
          ),
        )}
      </div>
    )
  }

  const viewportW = typeof window !== 'undefined' ? window.innerWidth || 390 : 390
  const dragProgress = Math.min(1, Math.max(0, dragX / viewportW))

  return (
    <div className="fixed inset-0 z-40 overflow-hidden">
      {/* Dimmed backdrop revealing previous list underneath while swiping right */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background: '#000',
          opacity: dragX > 0 ? 0.36 * (1 - dragProgress) : 0,
          transition: animating ? 'opacity 190ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
        }}
      />

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className="fixed inset-0 flex flex-col overflow-hidden"
        style={{
          background: 'var(--bg)',
          touchAction: 'pan-y',
          transform: dragX > 0 ? `translate3d(${dragX}px, 0, 0)` : undefined,
          transition: animating ? 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
          boxShadow: dragX > 0 ? '-12px 0 32px rgba(0, 0, 0, 0.35)' : undefined,
          willChange: dragX > 0 ? 'transform' : undefined,
        }}
      >
      {/* Sticky Top Header */}
      <header
        className="glass-bar safe-top sticky top-0 z-10 flex items-center justify-between gap-2 border-b px-3 pb-2.5"
        style={{ borderColor: 'var(--border)' }}
      >
        <button
          type="button"
          onClick={dismissWithAnimation}
          className="inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-sm font-medium active:opacity-70"
          style={{ color: 'var(--accent)' }}
        >
          <ChevronLeft className="h-5 w-5" />
          <span>返回</span>
        </button>

        <div className="flex items-center gap-2">
          {offlineFallback && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
              style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
            >
              <WifiOff className="h-3 w-3" /> 离线缓存
            </span>
          )}
          {post && (
            <a
              href={post.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold no-underline active:opacity-75"
              style={{
                background: 'var(--accent-soft)',
                borderColor: 'var(--tldr-border)',
                color: 'var(--accent)',
              }}
            >
              <span>在 X 中打开</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </header>

      {/* Scrollable Body */}
      <main className={`safe-bottom flex-1 px-4 pb-16 pt-4 ${dragX > 0 ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        {loading ? (
          <div className="mx-auto max-w-2xl space-y-3">
            <div className="h-24 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
            <div className="h-64 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
          </div>
        ) : error || !post ? (
          <div className="mx-auto max-w-md py-16 text-center text-sm" style={{ color: 'var(--muted)' }}>
            {error || '未找到该书签'}
          </div>
        ) : (
          <div className="mx-auto max-w-2xl space-y-4">
            {/* Pinned Collapsible TLDR Card (Q13) */}
            {post.tldr?.summary && (
              <section
                className="rounded-2xl border p-3.5"
                style={{ background: 'var(--tldr-bg)', borderColor: 'var(--tldr-border)' }}
              >
                <button
                  type="button"
                  onClick={() => setTldrExpanded((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>TLDR 长文摘要</span>
                    {post.tldr.edited_by_user && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-500">
                        <Lock className="h-2.5 w-2.5" /> 已锁定
                      </span>
                    )}
                  </div>
                  {tldrExpanded ? (
                    <ChevronUp className="h-4 w-4" style={{ color: 'var(--muted)' }} />
                  ) : (
                    <ChevronDown className="h-4 w-4" style={{ color: 'var(--muted)' }} />
                  )}
                </button>
                <div className="mt-2 text-[15px] font-semibold leading-relaxed">
                  <Highlight text={post.tldr.summary} terms={highlightTerms} />
                </div>
                {tldrExpanded && post.tldr.points?.length > 0 && (
                  <ul className="mt-2.5 space-y-1.5 pl-4 text-[14px] leading-relaxed list-disc">
                    {post.tldr.points.map((pt, i) => (
                      <li key={i}>
                        <Highlight text={pt} terms={highlightTerms} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* Author header */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {post.avatar ? (
                  <img
                    src={post.avatar}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-10 w-10 shrink-0 rounded-full object-cover"
                    style={{ background: 'var(--surface-2)' }}
                  />
                ) : (
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold"
                    style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
                  >
                    {(post.name || post.screen_name || '?').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-[15px] font-bold">{post.name || post.screen_name}</div>
                  <div className="truncate text-xs" style={{ color: 'var(--muted)' }}>
                    @{post.screen_name} · {formatFullDate(post.created_at)}
                  </div>
                </div>
              </div>
              {post.folder && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectFolder(post.folder)
                    onClose()
                  }}
                  className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  {post.folder}
                </button>
              )}
            </div>

            {/* X Article Title */}
            {post.article_title && (
              <h1 className="text-[20px] font-bold leading-snug tracking-tight">
                <Highlight text={post.article_title} terms={highlightTerms} />
              </h1>
            )}

            {/* Main Body */}
            <div className="whitespace-pre-wrap break-words text-[16px] leading-[1.75]">
              <Highlight text={post.text} terms={highlightTerms} />
            </div>

            {/* Main Media */}
            {renderMedia(post.media)}

            {/* Thread items */}
            {post.thread && post.thread.length > 0 && (
              <section className="space-y-4 border-l-2 pl-3.5" style={{ borderColor: 'var(--border)' }}>
                <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
                  同作者串推 ({post.thread.length})
                </div>
                {post.thread.map((t, i) => (
                  <div key={t.tweet_id || i} className="space-y-2">
                    <div className="whitespace-pre-wrap break-words text-[15.5px] leading-[1.72]">
                      <Highlight text={t.text} terms={highlightTerms} />
                    </div>
                    {renderMedia(t.media ?? [])}
                  </div>
                ))}
              </section>
            )}

            {/* Quoted Post */}
            {post.quoted && (
              <section
                className="rounded-2xl border p-3.5"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--muted)' }}>
                  引用 · {post.quoted.name || post.quoted.screen_name} (@{post.quoted.screen_name})
                </div>
                {post.quoted.article_title && (
                  <div className="mb-1.5 text-[15px] font-bold">
                    <Highlight text={post.quoted.article_title} terms={highlightTerms} />
                  </div>
                )}
                <div className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed">
                  <Highlight text={post.quoted.article_text || post.quoted.text} terms={highlightTerms} />
                </div>
                {post.quoted.media && renderMedia(post.quoted.media)}
              </section>
            )}

            {/* Personal Note */}
            {post.note && (
              <section
                className="rounded-2xl border p-3.5"
                style={{ background: 'var(--note-bg)', borderColor: 'var(--note-border)' }}
              >
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-500">
                  <StickyNote className="h-3.5 w-3.5" />
                  <span>个人笔记（Note）</span>
                </div>
                <div className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed">
                  <Highlight text={post.note} terms={highlightTerms} />
                </div>
              </section>
            )}

            {/* External Links */}
            {post.urls && post.urls.length > 0 && (
              <section className="space-y-1.5">
                <div className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>
                  文内链接
                </div>
                {post.urls.map((u, i) => (
                  <a
                    key={`${u}-${i}`}
                    href={u}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 rounded-xl border px-3 py-2 text-xs no-underline"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--accent)' }}
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{u}</span>
                  </a>
                ))}
              </section>
            )}

            {/* Tags */}
            {post.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {post.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      onSelectTag(tag)
                      onClose()
                    }}
                    className="rounded-lg px-2.5 py-1 text-xs"
                    style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}

            {/* Metrics & Bottom Open in X CTA */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-xs tabular-nums"
              style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Heart className="h-3.5 w-3.5" /> {post.metrics.likes.toLocaleString()}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Bookmark className="h-3.5 w-3.5" /> {post.metrics.bookmarks.toLocaleString()}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Repeat2 className="h-3.5 w-3.5" /> {post.metrics.retweets.toLocaleString()}
                </span>
                <span className="inline-flex items-center gap-1">
                  <MessageCircle className="h-3.5 w-3.5" /> {post.metrics.replies.toLocaleString()}
                </span>
                {post.metrics.views > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5" /> {post.metrics.views.toLocaleString()}
                  </span>
                )}
              </div>
              <a
                href={post.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium no-underline"
                style={{ color: 'var(--accent)' }}
              >
                <span>跳转原帖</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        )}
      </main>

      {/* Full-screen Image Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          onTouchStart={(e) => {
            if (e.touches.length === 1) {
              lbSwipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
            }
          }}
          onTouchEnd={(e) => {
            const start = lbSwipeRef.current
            lbSwipeRef.current = null
            if (!start || e.changedTouches.length !== 1) return
            const dx = e.changedTouches[0].clientX - start.x
            const dy = e.changedTouches[0].clientY - start.y
            if ((start.x <= 72 && dx > 60) || dy > 80) {
              setLightboxUrl(null)
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-3"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="safe-top absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white"
            aria-label="关闭大图"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="max-h-full max-w-full object-contain"
          />
        </div>
      )}
      </div>
    </div>
  )
}
