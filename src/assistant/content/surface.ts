/** 判断推文所在的页面位置（纯函数，便于单测）。 */
import { focalStatusId } from '../../strike/lib/domparse.js'

export type PageKind = 'foryou' | 'following' | 'thread' | 'other'

export function pageKind(pathname: string, selectedTabLabel: string | null): PageKind {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === '/home') {
    if (!selectedTabLabel) return 'foryou'
    return /for you|为你推荐|推荐/i.test(selectedTabLabel) ? 'foryou' : 'following'
  }
  if (focalStatusId(path)) return 'thread'
  return 'other'
}

export function readSelectedTabLabel(doc: Document = document): string | null {
  const tabs = [...doc.querySelectorAll('[role="tablist"] [role="tab"]')]
  if (!tabs.length) return null
  const selected = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true')
  return selected ? (selected.textContent || '').trim() : null
}

type LedgerSnapshot = { ledger?: Record<string, { total?: number; aiExempt?: boolean }> } | undefined

export function changedLedgerHandles(oldValue: unknown, newValue: unknown): string[] {
  const a = (oldValue as LedgerSnapshot)?.ledger ?? {}
  const b = (newValue as LedgerSnapshot)?.ledger ?? {}
  const out: string[] = []
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[key]?.total !== b[key]?.total || a[key]?.aiExempt !== b[key]?.aiExempt) out.push(key)
  }
  return out
}
