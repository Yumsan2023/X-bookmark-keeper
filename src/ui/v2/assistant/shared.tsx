/** 刷推助手页面共用：消息、存储订阅、小组件 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { normalizeState, topCategory, XA_STATE_KEY } from '@/assistant/ledger'
import { sanitizeAssistantSettings, XA_SETTINGS_KEY } from '@/assistant/settings'
import { JUNK_LABELS } from '@/assistant/types'

export interface JunkAuthorBadge {
  label: string
  total: number
  isMarketing: boolean
}

/** 书签库联动：订阅降噪账本，返回达到阈值（或已静音/拉黑）的作者标记 Map（key 为小写 handle） */
export function useJunkAuthors(): Map<string, JunkAuthorBadge> {
  const [map, setMap] = useState<Map<string, JunkAuthorBadge>>(() => new Map())

  const load = useCallback(() => {
    void chrome.storage.local.get([XA_STATE_KEY, XA_SETTINGS_KEY]).then((r) => {
      const state = normalizeState(r[XA_STATE_KEY])
      const settings = sanitizeAssistantSettings(r[XA_SETTINGS_KEY])
      const threshold = settings.noise.strikeThreshold
      const next = new Map<string, JunkAuthorBadge>()
      for (const [key, entry] of Object.entries(state.ledger)) {
        if (entry.total < threshold && !entry.xAction) continue
        const cat = topCategory(entry)
        const isMarketing = cat === 'marketing' || (entry.counts.marketing ?? 0) >= threshold
        next.set(key, {
          label: isMarketing ? '常营销' : JUNK_LABELS[cat],
          total: entry.total,
          isMarketing,
        })
      }
      setMap(next)
    })
  }, [])

  useStorageReload([XA_STATE_KEY, XA_SETTINGS_KEY], load)
  return map
}

export async function xa<T = unknown>(msg: Record<string, unknown>): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    return ((await chrome.runtime.sendMessage(msg)) as { ok: boolean; data?: T; error?: string }) ?? { ok: false, error: 'empty' }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** 订阅 chrome.storage.local 的若干 key，任一变化就调用 reload */
export function useStorageReload(keys: string[], reload: () => void) {
  useEffect(() => {
    reload()
    const l = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && keys.some((k) => k in changes)) reload()
    }
    chrome.storage.onChanged.addListener(l)
    return () => chrome.storage.onChanged.removeListener(l)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join('|')])
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  return `${Math.floor(s / 86400)} 天前`
}

export function Section({ title, hint, children, right }: { title: string; hint?: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="v2-card p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {hint && (
            <p className="mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
              {hint}
            </p>
          )}
        </div>
        {right}
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  )
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 text-sm">
      <span>
        <span>{label}</span>
        {hint && (
          <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
            {hint}
          </span>
        )}
      </span>
      <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block font-medium" style={{ color: 'var(--muted)' }}>
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-1 block" style={{ color: 'var(--muted)' }}>
          {hint}
        </span>
      )}
    </label>
  )
}

export const inputCls = 'w-full rounded-lg border px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]'
export const inputStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--fg)' } as const

export function Button({
  children,
  onClick,
  primary,
  danger,
  disabled,
  title,
}: {
  children: ReactNode
  onClick?: () => void
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--hover)] disabled:cursor-not-allowed disabled:opacity-50"
      style={
        primary
          ? { background: 'var(--primary-btn-bg)', color: 'var(--primary-btn-fg)', borderColor: 'transparent' }
          : { borderColor: 'var(--border)', background: 'var(--card)', color: danger ? 'var(--danger)' : 'var(--fg)' }
      }
    >
      {children}
    </button>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="v2-card mx-auto mt-6 max-w-md p-8 text-center">
      <div className="text-sm font-semibold">{title}</div>
      {children && (
        <div className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
          {children}
        </div>
      )}
    </div>
  )
}
