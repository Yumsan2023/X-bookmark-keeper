import { useCallback, useState } from 'react'
import { Bookmark, ExternalLink, Loader2, Sparkles, ThumbsDown } from 'lucide-react'
import type { Brief, BriefItem } from '@/assistant/types'
import type { BriefProgress } from '@/assistant/brief'
import { Button, Empty, timeAgo, useNow, useStorageReload, xa } from './shared'

interface BriefList {
  briefs: Brief[]
  progress: BriefProgress | null
  running: boolean
}

export function BriefTab({ profileReady, onNotify, goSettings }: { profileReady: boolean; onNotify: (m: string) => void; goSettings: () => void }) {
  const [data, setData] = useState<BriefList>({ briefs: [], progress: null, running: false })
  const [selected, setSelected] = useState<string>('')
  const [busyId, setBusyId] = useState('')
  const now = useNow()

  const reload = useCallback(() => {
    void xa<BriefList>({ type: 'xa/brief/list' }).then((r) => r.ok && r.data && setData(r.data))
  }, [])
  useStorageReload(['xa_briefs', 'xa_brief_progress'], reload)

  const brief = data.briefs.find((b) => b.id === selected) ?? data.briefs[0]
  const running = data.running || data.progress?.status === 'running'

  const run = async () => {
    const r = await xa({ type: 'xa/brief/run' })
    if (!r.ok) onNotify(r.error ?? '启动失败')
    else setSelected('')
    reload()
  }

  const act = async (item: BriefItem, action: 'bookmark' | 'dismiss') => {
    if (!brief) return
    setBusyId(item.tweetId)
    const r = await xa<string>({ type: 'xa/brief/act', briefId: brief.id, tweetId: item.tweetId, action })
    setBusyId('')
    if (!r.ok) onNotify(action === 'bookmark' ? `收藏失败：${r.error}` : (r.error ?? '操作失败'))
    else onNotify(action === 'bookmark' ? `已收藏${item.domain ? `，归入「${item.domain}」` : ''}` : '已记下：以后少推这类内容')
    reload()
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs" style={{ color: 'var(--muted)' }}>
          {running ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {data.progress?.message ?? '准备中…'}
            </span>
          ) : data.progress?.status === 'error' ? (
            <span style={{ color: 'var(--danger)' }}>上次失败：{data.progress.message}</span>
          ) : brief ? (
            <span>
              {timeAgo(brief.at, now)}从 {brief.scanned} 条推荐里挑出 {brief.items.length} 条
              {brief.error ? ` · ${brief.error}` : ''}
            </span>
          ) : (
            <span>手动预刷一次：拉取最多 200 条推荐，本地 AI 挑出 20 条值得看的</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {data.briefs.length > 1 && (
            <select
              value={brief?.id ?? ''}
              onChange={(e) => setSelected(e.target.value)}
              className="rounded-lg border px-2 py-1.5 text-xs"
              style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--fg)' }}
              aria-label="历史简报"
            >
              {data.briefs.map((b) => (
                <option key={b.id} value={b.id}>
                  {new Date(b.at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {b.items.length} 条
                </option>
              ))}
            </select>
          )}
          <Button primary disabled={running || !profileReady} onClick={() => void run()} title={profileReady ? '' : '先建兴趣画像'}>
            <Sparkles className="h-3.5 w-3.5" />
            {running ? '预刷中…' : 'AI 预刷'}
          </Button>
        </div>
      </div>

      {!profileReady ? (
        <Empty title="还没有兴趣画像">
          AI 要先从你的书签里学会你的口味。到「设置 → 本地模型」点一次「建画像」（约 1–3 分钟）。
          <div className="mt-3">
            <Button onClick={goSettings}>去设置</Button>
          </div>
        </Empty>
      ) : !brief ? (
        <Empty title="还没有简报">点右上角「AI 预刷」。只在你点的时候才会拉取，绝不自动运行。</Empty>
      ) : brief.items.length === 0 ? (
        <Empty title="这次没有挑出值得看的">推荐流里的内容都被过滤掉了，晚点再试。</Empty>
      ) : (
        <ol className="space-y-2.5">
          {brief.items.map((item, i) => (
            <li key={item.tweetId} className={`v2-card p-3.5 ${item.status !== 'new' ? 'opacity-55' : ''}`}>
              <div className="flex items-start gap-3">
                <span className="mt-0.5 w-5 shrink-0 text-right text-xs tabular-nums" style={{ color: 'var(--muted)' }}>
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="font-semibold" style={{ color: 'var(--fg)' }}>
                      {item.name || item.handle}
                    </span>
                    <span style={{ color: 'var(--muted)' }}>@{item.handle}</span>
                    {item.domain && (
                      <span className="rounded-full px-2 py-0.5 text-[11px]" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                        {item.domain}
                      </span>
                    )}
                    {item.status === 'bookmarked' && <span style={{ color: 'var(--ok)' }}>已收藏</span>}
                    {item.status === 'dismissed' && <span style={{ color: 'var(--muted)' }}>不感兴趣</span>}
                  </div>
                  <p className="mt-1.5 text-sm font-medium leading-snug">{item.reason}</p>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                    {item.summary}
                  </p>
                  <details className="mt-1.5 text-xs" style={{ color: 'var(--muted)' }}>
                    <summary className="cursor-pointer select-none">原文</summary>
                    <p className="mt-1 whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--fg)' }}>
                      {item.text}
                    </p>
                  </details>
                </div>
                <div className="flex shrink-0 flex-col items-stretch gap-1.5">
                  <Button primary disabled={item.status !== 'new' || busyId === item.tweetId} onClick={() => void act(item, 'bookmark')}>
                    {busyId === item.tweetId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bookmark className="h-3.5 w-3.5" />}
                    收藏到 X
                  </Button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs no-underline hover:bg-[var(--hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--fg)' }}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />在 X 打开
                  </a>
                  <Button disabled={item.status !== 'new' || busyId === item.tweetId} onClick={() => void act(item, 'dismiss')}>
                    <ThumbsDown className="h-3.5 w-3.5" />
                    不感兴趣
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
