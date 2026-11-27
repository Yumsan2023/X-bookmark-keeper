import { useCallback, useMemo, useState } from 'react'
import { Ban, Loader2, RotateCcw, VolumeX } from 'lucide-react'
import { JUNK_LABELS, type JunkCategory, type LedgerEntry } from '@/assistant/types'
import { useDialogs } from '../../components/Dialogs'
import { useTask } from '../../hooks'
import { Button, Empty, inputCls, inputStyle, timeAgo, useNow, useStorageReload, xa } from './shared'

type Filter = 'folded' | 'all' | 'actioned'

export function LedgerTab({ onNotify }: { onNotify: (m: string) => void }) {
  const [rows, setRows] = useState<LedgerEntry[]>([])
  const [threshold, setThreshold] = useState(3)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('folded')
  const { confirm } = useDialogs()
  const task = useTask()
  const now = useNow()
  const running = task?.kind === 'xaction' && task.status === 'running'

  const reload = useCallback(() => {
    void xa<{ rows: LedgerEntry[]; threshold: number }>({ type: 'xa/ledger/list' }).then((r) => {
      if (r.ok && r.data) {
        setRows(r.data.rows)
        setThreshold(r.data.threshold)
      }
    })
  }, [])
  useStorageReload(['xa_state'], reload)

  const visible = useMemo(() => {
    const q = query.trim().replace(/^@/, '').toLowerCase()
    return rows.filter((r) => {
      if (q && !r.handle.toLowerCase().includes(q) && !r.lastSample.toLowerCase().includes(q)) return false
      if (filter === 'folded') return r.total >= threshold && !r.xAction
      if (filter === 'actioned') return !!r.xAction
      return true
    })
  }, [rows, query, filter, threshold])

  const counts = useMemo(
    () => ({
      folded: rows.filter((r) => r.total >= threshold && !r.xAction).length,
      all: rows.length,
      actioned: rows.filter((r) => r.xAction).length,
    }),
    [rows, threshold],
  )

  const selected = visible.filter((r) => checked.has(r.handle.toLowerCase())).map((r) => r.handle)
  const allChecked = visible.length > 0 && selected.length === visible.length

  const toggle = (handle: string) =>
    setChecked((prev) => {
      const next = new Set(prev)
      const k = handle.toLowerCase()
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })

  const runX = async (action: 'mute' | 'block') => {
    if (!selected.length) return
    const verb = action === 'mute' ? '静音' : '拉黑'
    const ok = await confirm(
      `在 X 上${verb} ${selected.length} 个账号？\n\n` +
        `• 用当前登录的 X 账号执行，每个间隔 3–6 秒，遇到限流自动停止\n` +
        `• ${action === 'block' ? '拉黑后对方无法看到你的内容，' : ''}以后可在 X 的设置里撤销`,
    )
    if (!ok) return
    const r = await xa<{ queued: number }>({ type: 'xa/ledger/xaction', handles: selected, action })
    if (!r.ok) onNotify(r.error ?? '启动失败')
    else {
      onNotify(`已开始${verb} ${r.data?.queued ?? selected.length} 个账号`)
      setChecked(new Set())
    }
  }

  const release = async () => {
    if (!selected.length) return
    const r = await xa({ type: 'xa/ledger/release', handles: selected })
    if (r.ok) {
      onNotify(`已撤销 ${selected.length} 个账号的折叠，AI 以后不再自动标记它们`)
      setChecked(new Set())
    }
  }

  const filters: { id: Filter; label: string; n: number }[] = [
    { id: 'folded', label: '已折叠', n: counts.folded },
    { id: 'all', label: '全部记录', n: counts.all },
    { id: 'actioned', label: '已静音/拉黑', n: counts.actioned },
  ]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border p-0.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className="rounded-md px-3 py-1 text-xs font-medium"
              style={{ background: filter === f.id ? 'var(--tab-active-bg)' : 'transparent', color: filter === f.id ? 'var(--tab-active-fg)' : 'var(--muted)' }}
            >
              {f.label} <span className="tabular-nums opacity-70">{f.n}</span>
            </button>
          ))}
        </div>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索 @账号 或内容"
          className={`${inputCls} max-w-xs`}
          style={inputStyle}
        />
      </div>

      {(selected.length > 0 || running) && (
        <div className="v2-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs">
          <span>
            {running ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在执行：{task?.done}/{task?.total}
                {task?.failed ? `（失败 ${task.failed}）` : ''}
              </span>
            ) : (
              `已选 ${selected.length} 个账号`
            )}
          </span>
          <div className="flex gap-2">
            <Button disabled={running || !selected.length} onClick={() => void release()}>
              <RotateCcw className="h-3.5 w-3.5" />
              撤销折叠
            </Button>
            <Button disabled={running || !selected.length} onClick={() => void runX('mute')}>
              <VolumeX className="h-3.5 w-3.5" />在 X 静音
            </Button>
            <Button danger disabled={running || !selected.length} onClick={() => void runX('block')}>
              <Ban className="h-3.5 w-3.5" />在 X 拉黑
            </Button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <Empty title={rows.length ? '没有符合条件的账号' : '账本还是空的'}>
          {rows.length
            ? '换个筛选看看。'
            : `在 x.com 上按 Alt+T 手动标记，或让本地 AI 自动识别。同一账号累计 ${threshold} 次后会整号折叠，并出现在这里。`}
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
          <table className="w-full text-left text-xs">
            <thead style={{ color: 'var(--muted)', background: 'var(--surface)' }}>
              <tr>
                <th className="w-8 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="全选"
                    checked={allChecked}
                    onChange={() => setChecked(allChecked ? new Set() : new Set(visible.map((r) => r.handle.toLowerCase())))}
                  />
                </th>
                <th className="px-2 py-2 font-medium">账号</th>
                <th className="px-2 py-2 font-medium">类别</th>
                <th className="px-2 py-2 font-medium">最近一条</th>
                <th className="px-2 py-2 text-right font-medium">状态</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const cats = (Object.entries(r.counts) as [JunkCategory, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
                return (
                  <tr key={r.handle} className="border-t align-top" style={{ borderColor: 'var(--row-border)' }}>
                    <td className="px-3 py-2.5">
                      <input type="checkbox" aria-label={`选择 @${r.handle}`} checked={checked.has(r.handle.toLowerCase())} onChange={() => toggle(r.handle)} />
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5">
                      <a href={`https://x.com/${r.handle}`} target="_blank" rel="noreferrer" className="font-medium no-underline hover:underline" style={{ color: 'var(--fg)' }}>
                        @{r.handle}
                      </a>
                      <div style={{ color: 'var(--muted)' }}>{timeAgo(r.lastAt, now)}</div>
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {cats.map(([c, n]) => (
                          <span key={c} className="rounded-full px-2 py-0.5" style={{ background: 'var(--surface-2)' }}>
                            {JUNK_LABELS[c]} {n}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-2 py-2.5" style={{ color: 'var(--muted)' }}>
                      <span className="line-clamp-2">{r.lastSample || '—'}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      {r.xAction ? (
                        <span style={{ color: 'var(--ok)' }}>{r.xAction === 'blocked' ? '已拉黑' : '已静音'}</span>
                      ) : r.total >= threshold ? (
                        <span style={{ color: 'var(--warn)' }}>已折叠 · {r.total} 次</span>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>
                          {r.total}/{threshold}
                        </span>
                      )}
                      {r.aiExempt && <div style={{ color: 'var(--muted)' }}>AI 免标</div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
