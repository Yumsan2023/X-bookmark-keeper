import { Sparkles, StickyNote, FileText, Heart, Bookmark, Eye, Play } from 'lucide-react'
import type { BookmarkCardItem } from '../../worker/types'
import { Highlight } from './Highlight'

function formatCompact(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function formatDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function BookmarkCard({
  item,
  highlightTerms = [],
  offlineReady = false,
  onOpen,
  onSelectFolder,
  onSelectTag,
}: {
  item: BookmarkCardItem
  highlightTerms?: string[]
  offlineReady?: boolean
  onOpen: (id: string) => void
  onSelectFolder?: (folder: string) => void
  onSelectTag?: (tag: string) => void
}) {
  return (
    <article
      onClick={() => onOpen(item.tweet_id)}
      className="cursor-pointer rounded-2xl border p-3.5 transition-colors active:opacity-85"
      style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      {/* Author & Folder row */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {item.avatar ? (
            <img
              src={item.avatar}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="h-7 w-7 shrink-0 rounded-full object-cover"
              style={{ background: 'var(--surface-2)' }}
            />
          ) : (
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
              style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
            >
              {(item.name || item.screen_name || '?').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-semibold leading-tight">
              <Highlight text={item.name || item.screen_name} terms={highlightTerms} />
            </div>
            <div className="truncate text-[11.5px]" style={{ color: 'var(--muted)' }}>
              @{item.screen_name} · {formatDate(item.created_at)}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {item.library_layer === 'cold' && (
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px]"
              style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
              title="冷库归档"
            >
              冷库
            </span>
          )}
          {offlineReady && (
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px]"
              style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
              title="已缓存可离线阅读"
            >
              离线
            </span>
          )}
          {item.folder && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onSelectFolder?.(item.folder)
              }}
              className="max-w-[120px] truncate rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              {item.folder}
            </button>
          )}
        </div>
      </div>

      {/* Article title if present */}
      {item.article_title && (
        <div className="mb-1.5 flex items-start gap-1.5 text-[15px] font-bold leading-snug">
          <FileText className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <span>
            <Highlight text={item.article_title} terms={highlightTerms} />
          </span>
        </div>
      )}

      {/* TLDR-first highlight block (Q13) */}
      {item.has_tldr && item.tldr_summary && (
        <div
          className="mb-2 rounded-xl border px-3 py-2 text-[13.5px] leading-relaxed"
          style={{ background: 'var(--tldr-bg)', borderColor: 'var(--tldr-border)' }}
        >
          <div className="mb-0.5 inline-flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>
            <Sparkles className="h-3 w-3" />
            <span>TLDR 核心结论</span>
          </div>
          <div className="font-medium">
            <Highlight text={item.tldr_summary} terms={highlightTerms} />
          </div>
        </div>
      )}

      {/* Body preview: 2 lines if TLDR shown, 4 lines otherwise */}
      <div
        className={`whitespace-pre-wrap break-words text-[14px] leading-relaxed ${
          item.has_tldr ? 'line-clamp-2' : 'line-clamp-4'
        }`}
        style={{ color: item.has_tldr ? 'var(--muted)' : 'var(--fg)' }}
      >
        <Highlight text={item.text_preview} terms={highlightTerms} />
      </div>

      {/* Note preview if present */}
      {item.has_note && item.note_preview && (
        <div
          className="mt-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px]"
          style={{ background: 'var(--note-bg)', borderColor: 'var(--note-border)' }}
        >
          <StickyNote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="line-clamp-2">
            <Highlight text={item.note_preview} terms={highlightTerms} />
          </span>
        </div>
      )}

      {/* Preview media strip */}
      {item.preview_media.length > 0 && (
        <div className={`mt-2.5 grid gap-1.5 ${item.preview_media.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {item.preview_media.slice(0, 2).map((m, idx) => (
            <div
              key={`${m.url}-${idx}`}
              className="relative overflow-hidden rounded-xl border"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
            >
              <img
                src={m.url}
                alt={m.alt || ''}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="h-36 w-full object-cover"
              />
              {(m.type === 'video' || m.type === 'animated_gif') && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white">
                    <Play className="h-4 w-4 fill-current" />
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tags & Metrics footer */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-1">
          {item.is_x_article && (
            <span
              className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{ background: 'var(--surface-2)', color: 'var(--accent)' }}
            >
              X文章
            </span>
          )}
          {item.tags
            .filter((t) => t !== 'X文章' && !t.startsWith('tier:'))
            .slice(0, 3)
            .map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectTag?.(tag)
                }}
                className="rounded-md px-1.5 py-0.5 text-[10.5px]"
                style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
              >
                #{tag}
              </button>
            ))}
        </div>

        <div className="flex items-center gap-2.5 text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
          {item.likes > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Heart className="h-3 w-3" /> {formatCompact(item.likes)}
            </span>
          )}
          {item.bookmarks_count > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Bookmark className="h-3 w-3" /> {formatCompact(item.bookmarks_count)}
            </span>
          )}
          {item.views > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Eye className="h-3 w-3" /> {formatCompact(item.views)}
            </span>
          )}
        </div>
      </div>
    </article>
  )
}
