import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Upload, Sparkles, RefreshCw, CheckCircle2, AlertTriangle, Terminal } from 'lucide-react'
import {
  applyTldrPatch,
  exportPendingTldrQueueFromDb,
  parseTldrPatchText,
  pendingQueueFileName,
  type TldrMergeReport,
  type TldrPatchItem,
} from '@/db/tldr'

function triggerJsonDownload(filename: string, data: unknown) {
  const json = JSON.stringify(data, null, 2)
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

interface QueueStats {
  total_scanned: number
  queued: number
  queued_flash_lite: number
  queued_flash: number
  skipped_unrepaired_xarticles: number
  skipped_already_covered: number
  skipped_locked: number
}

export function TldrPatchPanel({
  onNotify,
  onLibraryChange,
  compact = false,
}: {
  onNotify: (msg: string) => void
  onLibraryChange: () => void
  compact?: boolean
}) {
  const [stats, setStats] = useState<QueueStats | null>(null)
  const [loadingStats, setLoadingStats] = useState(false)
  const [includeExisting, setIncludeExisting] = useState(false)
  const [exporting, setExporting] = useState(false)

  const [parsedPatch, setParsedPatch] = useState<{ fileName: string; items: TldrPatchItem[]; invalidCount: number } | null>(null)
  const [parseError, setParseError] = useState('')
  const [overwriteExisting, setOverwriteExisting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [lastReport, setLastReport] = useState<TldrMergeReport | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const refreshStats = useCallback(async () => {
    setLoadingStats(true)
    try {
      const q = await exportPendingTldrQueueFromDb({ includeExisting: false })
      setStats(q.stats)
    } finally {
      setLoadingStats(false)
    }
  }, [])

  useEffect(() => {
    void refreshStats()
  }, [refreshStats])

  const handleExportQueue = async () => {
    setExporting(true)
    try {
      const queue = await exportPendingTldrQueueFromDb({ includeExisting })
      setStats(queue.stats)
      if (queue.items.length === 0) {
        onNotify('当前没有待生成的长文书签（如需重跑，请勾选“包含已有 TLDR”）')
        return
      }
      const fname = pendingQueueFileName()
      triggerJsonDownload(fname, queue)
      onNotify(
        `已导出待摘要队列 ${queue.items.length} 条（flash_lite ${queue.stats.queued_flash_lite} / flash ${queue.stats.queued_flash}），跳过未补全 X 文章 ${queue.stats.skipped_unrepaired_xarticles} 条`,
      )
    } finally {
      setExporting(false)
    }
  }

  const handleFileChange = async (file: File | null) => {
    setParseError('')
    setParsedPatch(null)
    setLastReport(null)
    if (!file) return
    try {
      const text = await file.text()
      const res = parseTldrPatchText(text)
      if (!res.ok) {
        setParseError(res.error)
        return
      }
      if (res.items.length === 0) {
        setParseError('文件中没有找到有效的 TLDR 记录')
        return
      }
      setParsedPatch({ fileName: file.name, items: res.items, invalidCount: res.invalidCount })
    } catch (e) {
      setParseError(`读取文件失败：${(e as Error).message}`)
    }
  }

  const handleImportPatch = async () => {
    if (!parsedPatch) return
    setImporting(true)
    try {
      const report = await applyTldrPatch(parsedPatch.items, {
        overwriteExisting,
        overwriteLocked: false,
      })
      setLastReport(report)
      setParsedPatch(null)
      if (fileRef.current) fileRef.current.value = ''
      await refreshStats()
      onLibraryChange()
      const written = report.applied + report.updatedStale
      onNotify(
        `TLDR 补丁合并完成：写入 ${written} 条${report.skippedExisting ? ` · 跳过已有 ${report.skippedExisting}` : ''}${report.skippedLocked ? ` · 保护锁定 ${report.skippedLocked}` : ''}${report.notFound ? ` · 未匹配 ${report.notFound}` : ''}`,
      )
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className={compact ? 'space-y-3.5' : 'v2-card space-y-4 p-4'}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <Sparkles className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <span>长文 TLDR 离线批跑与补丁合并（Antigravity）</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            轻量导出「待摘要队列」→ 用 Antigravity 内置模型批量生成中文 TLDR → 一键增量合并回本地库，绝不触碰书签本体、个人笔记与人工锁定摘要。
          </p>
        </div>
        <button
          type="button"
          disabled={loadingStats}
          onClick={() => void refreshStats()}
          className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] hover:bg-[var(--hover)]"
          style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
        >
          <RefreshCw className={`h-3 w-3 ${loadingStats ? 'animate-spin' : ''}`} />
          <span>刷新统计</span>
        </button>
      </div>

      {/* Live coverage stats */}
      {stats && (
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded-xl border px-3 py-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--muted)' }}>已有 TLDR</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums" style={{ color: 'var(--accent)' }}>
              {(stats.skipped_already_covered + stats.skipped_locked).toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border px-3 py-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--muted)' }}>待摘要长文</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums">
              {stats.queued.toLocaleString()}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--muted)' }}>
              lite {stats.queued_flash_lite} · flash {stats.queued_flash}
            </div>
          </div>
          <div className="rounded-xl border px-3 py-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--muted)' }}>跳过未补全 X 文章</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-amber-400">
              {stats.skipped_unrepaired_xarticles.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border px-3 py-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--muted)' }}>人工锁定保护</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-emerald-400">
              {stats.skipped_locked.toLocaleString()}
            </div>
          </div>
        </div>
      )}

      {/* Step 1: Export Pending Queue */}
      <div className="rounded-xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold">1. 导出待摘要队列（Pending TLDR Queue）</div>
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--muted)' }}>
              仅含有效正文 ≥ 600 字的长推文与已补全 X 文章（≥ 400 字），体积极小。
            </div>
          </div>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportQueue()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            style={{ background: 'var(--primary-btn-bg)', color: 'var(--primary-btn-fg)' }}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exporting ? '导出中...' : '导出待摘要队列'}</span>
          </button>
        </div>
        <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 text-[11px]" style={{ color: 'var(--muted)' }}>
          <input
            type="checkbox"
            checked={includeExisting}
            onChange={(e) => setIncludeExisting(e.target.checked)}
          />
          <span>包含已有未锁定 TLDR（用于换更强模型全量重跑）</span>
        </label>
      </div>

      {/* Step 2: Offline CLI command hint */}
      <div className="rounded-xl border px-3 py-2.5 text-[11px]" style={{ background: 'var(--card-2)', borderColor: 'var(--border)' }}>
        <div className="mb-1 flex items-center gap-1.5 font-medium" style={{ color: 'var(--fg)' }}>
          <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          <span>2. 使用 Antigravity 离线批跑生成补丁（支持 agy CLI 断点续跑或对话内 run_workflow）</span>
        </div>
        <code className="block overflow-x-auto rounded-md px-2 py-1 font-mono text-[11px]" style={{ background: 'var(--surface)', color: 'var(--accent)' }}>
          python3 data-pipeline/05_batch_tldr.py --queue x-toolkit-tldr-queue-YYYY-MM-DD.json
        </code>
      </div>

      {/* Step 3: Import TLDR Patch */}
      <div className="rounded-xl border p-3 space-y-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold">3. 导入 TLDR 补丁（支持 .json 与 .jsonl 断点文件）</div>
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--muted)' }}>
              默认仅补空与原文更新后的条目，绝不覆盖手动编辑过的锁定摘要。
            </div>
          </div>
          <label
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:border-[var(--accent)]"
            style={{ borderColor: 'var(--border)', background: 'var(--card)' }}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>选择补丁文件</span>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.jsonl,application/json"
              className="hidden"
              onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]" style={{ color: 'var(--muted)' }}>
          <input
            type="checkbox"
            checked={overwriteExisting}
            onChange={(e) => setOverwriteExisting(e.target.checked)}
          />
          <span>覆盖已存在 TLDR（仍自动保护人工锁定摘要）</span>
        </label>

        {parseError && (
          <div className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{parseError}</span>
          </div>
        )}

        {parsedPatch && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}>
            <div>
              <strong>{parsedPatch.fileName}</strong>：解析到 <strong>{parsedPatch.items.length.toLocaleString()}</strong> 条有效 TLDR
              {parsedPatch.invalidCount > 0 && <span className="ml-1.5 text-amber-400">（忽略 {parsedPatch.invalidCount} 条格式异常）</span>}
            </div>
            <button
              type="button"
              disabled={importing}
              onClick={() => void handleImportPatch()}
              className="rounded-lg px-3 py-1 text-xs font-semibold"
              style={{ background: 'var(--primary-btn-bg)', color: 'var(--primary-btn-fg)' }}
            >
              {importing ? '合并中...' : '确认增量合并'}
            </button>
          </div>
        )}

        {lastReport && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              合并完成：新增 {lastReport.applied} · 原文变动更新 {lastReport.updatedStale} · 跳过已有 {lastReport.skippedExisting} · 保护锁定 {lastReport.skippedLocked}
              {lastReport.notFound > 0 ? ` · 库中未命中 ${lastReport.notFound}` : ''}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
