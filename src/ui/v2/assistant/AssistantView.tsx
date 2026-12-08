import { useCallback, useEffect, useState } from 'react'
import { Newspaper, Settings2, ShieldBan, Waves } from 'lucide-react'
import type { ModelHealth } from '@/assistant/model'
import { BriefTab } from './BriefTab'
import { LedgerTab } from './LedgerTab'
import { SettingsTab, type ProfileStatus } from './SettingsTab'
import { useStorageReload, xa } from './shared'

type Tab = 'brief' | 'ledger' | 'settings'

function HealthDot({ health, profile }: { health: ModelHealth | null; profile: ProfileStatus | null }) {
  let color = 'var(--muted)'
  let text = '检测本地模型中…'
  if (health) {
    if (!health.ok) {
      color = 'var(--danger)'
      text = 'LM Studio 未运行：副驾、AI 识别和简报暂停，屏蔽词与已折叠账号照常生效'
    } else if (!health.embedReady || !health.llmReady) {
      color = 'var(--warn)'
      text = `${!health.embedReady ? '向量模型' : ''}${!health.embedReady && !health.llmReady ? '和' : ''}${!health.llmReady ? ' LLM ' : ''}未加载`
    } else if (!profile?.ready) {
      color = 'var(--warn)'
      text = '本地模型就绪，还没建兴趣画像'
    } else {
      color = 'var(--ok)'
      text = '本地模型与兴趣画像就绪'
    }
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--muted)' }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {text}
    </span>
  )
}

export function AssistantView({ onNotify }: { onNotify: (m: string) => void }) {
  const [tab, setTab] = useState<Tab>('brief')
  const [health, setHealth] = useState<ModelHealth | null>(null)
  const [profile, setProfile] = useState<ProfileStatus | null>(null)

  const checkModels = useCallback(() => {
    setHealth(null)
    void xa<ModelHealth>({ type: 'xa/model/check' }).then((r) => setHealth(r.ok && r.data ? r.data : { ok: false, models: [], embedReady: false, llmReady: false }))
  }, [])
  useEffect(checkModels, [checkModels])

  const loadProfile = useCallback(() => {
    void xa<ProfileStatus>({ type: 'xa/profile/status' }).then((r) => r.ok && r.data && setProfile(r.data))
  }, [])
  useStorageReload(['xa_profile_progress'], loadProfile)

  const tabs: { id: Tab; label: string; icon: typeof Newspaper }[] = [
    { id: 'brief', label: '今日简报', icon: Newspaper },
    { id: 'ledger', label: '降噪账本', icon: ShieldBan },
    { id: 'settings', label: '设置', icon: Settings2 },
  ]

  return (
    <div className="mx-auto max-w-4xl px-5 py-4">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Waves className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            刷推助手
          </h2>
          <div className="mt-1">
            <HealthDot health={health} profile={profile} />
          </div>
        </div>
        <nav className="inline-flex rounded-lg border p-0.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }} role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors"
              style={{ background: tab === t.id ? 'var(--tab-active-bg)' : 'transparent', color: tab === t.id ? 'var(--tab-active-fg)' : 'var(--muted)' }}
            >
              <t.icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {tab === 'brief' && <BriefTab profileReady={!!profile?.ready} onNotify={onNotify} goSettings={() => setTab('settings')} />}
      {tab === 'ledger' && <LedgerTab onNotify={onNotify} />}
      {tab === 'settings' && <SettingsTab health={health} profile={profile} onCheckModels={checkModels} onNotify={onNotify} />}
    </div>
  )
}
