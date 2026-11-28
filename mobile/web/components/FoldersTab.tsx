import { Folder, Tag, Sparkles, FileText, StickyNote, Clock } from 'lucide-react'
import type { FacetsResponse } from '../../worker/types'

export function FoldersTab({
  facets,
  onSelectFolder,
  onSelectTag,
}: {
  facets: FacetsResponse | null
  onSelectFolder: (folder: string) => void
  onSelectTag: (tag: string) => void
}) {
  if (!facets) {
    return (
      <div className="mx-auto max-w-2xl space-y-3 px-3 pb-24 pt-4">
        <div className="h-24 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
        <div className="h-48 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-3 pb-24 pt-3">
      {/* Stats overview */}
      <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            热库总数
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums">{facets.total.toLocaleString()}</div>
        </div>
        <div className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--accent)' }}>
            <Sparkles className="h-3 w-3" /> 含 TLDR
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums">{facets.tldr_count.toLocaleString()}</div>
        </div>
        <div className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--muted)' }}>
            <FileText className="h-3 w-3" /> 长文 / X文章
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums">
            {facets.long_form_count.toLocaleString()}
          </div>
        </div>
        <div className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-1 text-[11px] text-amber-500">
            <StickyNote className="h-3 w-3" /> 含个人笔记
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums">{facets.note_count.toLocaleString()}</div>
        </div>
      </section>

      {facets.last_synced_at && (
        <div className="flex items-center gap-1.5 px-1 text-xs" style={{ color: 'var(--muted)' }}>
          <Clock className="h-3.5 w-3.5" />
          <span>云端最近同步：{new Date(facets.last_synced_at).toLocaleString('zh-CN')}</span>
        </div>
      )}

      {/* Domain folders */}
      <section className="rounded-2xl border p-3.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--muted)' }}>
          <Folder className="h-3.5 w-3.5" />
          <span>领域文件夹 ({facets.folders.length})</span>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {facets.folders.map((f) => (
            <button
              key={f.name}
              type="button"
              onClick={() => onSelectFolder(f.name)}
              className="flex items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm active:opacity-75"
              style={{ background: 'var(--surface-2)' }}
            >
              <span className="truncate font-medium">
                {f.name === '__uncategorized__' ? '未归类' : f.name}
              </span>
              <span className="ml-2 shrink-0 text-xs tabular-nums" style={{ color: 'var(--muted)' }}>
                {f.count.toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Popular Tags */}
      {facets.tags.length > 0 && (
        <section className="rounded-2xl border p-3.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--muted)' }}>
            <Tag className="h-3.5 w-3.5" />
            <span>热门标签</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {facets.tags.map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => onSelectTag(t.tag)}
                className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs active:opacity-75"
                style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
              >
                <span>#{t.tag}</span>
                <span className="tabular-nums opacity-65">{t.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
