import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, RefreshCw } from 'lucide-react'
import type { AssistantSettings } from '@/assistant/types'
import type { ModelHealth } from '@/assistant/model'
import { Button, Field, inputCls, inputStyle, Section, timeAgo, Toggle, useStorageReload, xa } from './shared'

export interface ProfileStatus {
  building: boolean
  ready: boolean
  progress: { status: string; done: number; total: number; message: string } | null
  profile: { builtAt: number; sampleSize: number; dim: number; model: string; domains: string[]; likes: number; dislikes: number } | null
}

function lines(v: string): string[] {
  return v
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function Slider({ value, min, max, step, onChange, format }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <div className="flex items-center gap-3">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="flex-1" />
      <span className="w-12 text-right text-xs tabular-nums">{format ? format(value) : value}</span>
    </div>
  )
}

export function SettingsTab({
  health,
  profile,
  onCheckModels,
  onNotify,
}: {
  health: ModelHealth | null
  profile: ProfileStatus | null
  onCheckModels: () => void
  onNotify: (m: string) => void
}) {
  const [s, setS] = useState<AssistantSettings | null>(null)
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [wordsText, setWordsText] = useState('')
  const [authorsText, setAuthorsText] = useState('')
  const [urlsText, setUrlsText] = useState('')
  const [community, setCommunity] = useState<{ handles: number; sources: { url: string; count: number; error?: string }[] } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  const load = useCallback(() => {
    void xa<AssistantSettings>({ type: 'xa/settings/get' }).then((r) => {
      if (!r.ok || !r.data) return
      setS(r.data)
      setWordsText(r.data.blockWords.join('\n'))
      setAuthorsText(r.data.blockAuthors.map((h) => `@${h}`).join('\n'))
      setUrlsText(r.data.community.urls.join('\n'))
    })
  }, [])
  useEffect(load, [load])
  useStorageReload(['xa_community'], () => {
    void chrome.storage.local.get('xa_community').then((r) => setCommunity((r.xa_community as typeof community) ?? null))
  })

  const save = (next: AssistantSettings) => {
    setS(next)
    setSaved('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void xa<AssistantSettings>({ type: 'xa/settings/save', settings: next }).then((r) => {
        if (r.ok) {
          setSaved('saved')
          setTimeout(() => setSaved('idle'), 1500)
        } else onNotify(`保存失败：${r.error}`)
      })
    }, 500)
  }

  if (!s) return null
  const up = <K extends keyof AssistantSettings>(key: K, patch: Partial<AssistantSettings[K]>) =>
    save({ ...s, [key]: { ...(s[key] as object), ...patch } } as AssistantSettings)

  const buildProfile = async () => {
    const r = await xa({ type: 'xa/profile/build' })
    if (!r.ok) onNotify(r.error ?? '启动失败')
  }

  const refreshCommunity = async () => {
    const origins = [
      ...new Set(
        s.community.urls
          .map((u) => {
            try {
              const parsed = new URL(u)
              return parsed.protocol === 'https:' ? `${parsed.origin}/*` : ''
            } catch {
              return ''
            }
          })
          .filter(Boolean),
      ),
    ]
    if (!origins.length) {
      onNotify('请先填至少一个 https:// 名单地址')
      return
    }
    const granted = await chrome.permissions.request({ origins })
    if (!granted) {
      onNotify('没有授予访问这些地址的权限')
      return
    }
    const r = await xa<{ handles: number }>({ type: 'xa/community/refresh' })
    onNotify(r.ok ? `社区名单已更新：共 ${r.data?.handles ?? 0} 个账号` : `更新失败：${r.error}`)
  }

  const prog = profile?.progress
  const building = profile?.building || prog?.status === 'running'

  return (
    <div className="space-y-3">
      <div className="flex h-4 items-center justify-end text-xs" style={{ color: 'var(--muted)' }}>
        {saved === 'saving' && '保存中…'}
        {saved === 'saved' && (
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--ok)' }}>
            <Check className="h-3.5 w-3.5" />
            已保存
          </span>
        )}
      </div>

      <Section
        title="本地模型"
        hint="LM Studio 里同时加载向量模型和 LLM，并打开本地服务。推文文本不会离开这台电脑。"
        right={
          <Button onClick={onCheckModels}>
            <RefreshCw className="h-3.5 w-3.5" />
            检测
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="端点">
            <input className={inputCls} style={inputStyle} value={s.model.endpoint} onChange={(e) => up('model', { endpoint: e.target.value })} spellCheck={false} />
          </Field>
          <Field label="向量模型" hint={health ? (health.embedReady ? '已加载' : '未加载') : undefined}>
            <input className={inputCls} style={inputStyle} value={s.model.embedModel} onChange={(e) => up('model', { embedModel: e.target.value })} spellCheck={false} />
          </Field>
          <Field label="LLM 模型" hint={health ? (health.llmReady ? '已加载' : '未加载') : undefined}>
            <input className={inputCls} style={inputStyle} value={s.model.llmModel} onChange={(e) => up('model', { llmModel: e.target.value })} spellCheck={false} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--border)' }}>
          <div style={{ color: 'var(--muted)' }}>
            {building ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {prog?.message ?? '建画像中…'}
              </span>
            ) : profile?.profile ? (
              <>
                兴趣画像：{timeAgo(profile.profile.builtAt)}建，{profile.profile.sampleSize} 条书签
                {profile.profile.domains.length ? ` · 领域 ${profile.profile.domains.length} 个` : ''}
                {profile.profile.likes + profile.profile.dislikes ? ` · 反馈 ${profile.profile.likes + profile.profile.dislikes} 次` : ''}
              </>
            ) : prog?.status === 'error' ? (
              <span style={{ color: 'var(--danger)' }}>建画像失败：{prog.message}</span>
            ) : (
              '还没有兴趣画像：副驾和简报都依赖它'
            )}
          </div>
          {building ? (
            <Button onClick={() => void xa({ type: 'xa/profile/cancel' })}>取消</Button>
          ) : (
            <Button primary={!profile?.ready} onClick={() => void buildProfile()}>
              {profile?.ready ? '重建画像' : '建画像'}
            </Button>
          )}
        </div>
      </Section>

      <Section title="刷推副驾" hint="你自己刷 For You / Following 时：好帖左侧一条细色条，For You 里不相关的折叠成一行。">
        <Toggle label="开启副驾" checked={s.copilot.enabled} onChange={(v) => up('copilot', { enabled: v })} />
        <Field label="好帖门槛（越高越少标）">
          <Slider value={s.copilot.highlightThreshold} min={0.4} max={0.95} step={0.05} onChange={(v) => up('copilot', { highlightThreshold: v })} format={(v) => v.toFixed(2)} />
        </Field>
        <Field label="折叠门槛（越高折叠越多，只作用于 For You）">
          <Slider value={s.copilot.foldThreshold} min={0} max={0.5} step={0.05} onChange={(v) => up('copilot', { foldThreshold: v })} format={(v) => v.toFixed(2)} />
        </Field>
      </Section>

      <Section title="降噪" hint="五类垃圾：营销引流、标题党 / 引战、故弄玄虚、垃圾回复、广告。X 端静音 / 拉黑只在「降噪账本」里手动执行。">
        <Toggle label="开启降噪" checked={s.noise.enabled} onChange={(v) => up('noise', { enabled: v })} />
        <Toggle label="本地 AI 自动识别" hint="Following 里不自动判别（你主动关注的人）" checked={s.noise.llmEnabled} onChange={(v) => up('noise', { llmEnabled: v })} />
        <Toggle label="评论区也生效" checked={s.noise.replies} onChange={(v) => up('noise', { replies: v })} />
        <Toggle label="隐藏广告" checked={s.noise.hideAds} onChange={(v) => up('noise', { hideAds: v })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="同一账号累计几次后整号折叠">
            <input type="number" min={1} max={20} className={inputCls} style={inputStyle} value={s.noise.strikeThreshold} onChange={(e) => up('noise', { strikeThreshold: Number(e.target.value) || 3 })} />
          </Field>
          <Field label="AI 置信度门槛">
            <Slider value={s.noise.minConfidence} min={0.5} max={0.95} step={0.05} onChange={(v) => up('noise', { minConfidence: v })} format={(v) => v.toFixed(2)} />
          </Field>
        </div>
      </Section>

      <Section title="屏蔽词与屏蔽作者" hint="命中直接折叠，副驾和降噪共用。每行一个。">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="屏蔽词">
            <textarea
              rows={5}
              className={inputCls}
              style={inputStyle}
              value={wordsText}
              onChange={(e) => setWordsText(e.target.value)}
              onBlur={() => save({ ...s, blockWords: lines(wordsText) })}
              placeholder={'空投\n带单'}
            />
          </Field>
          <Field label="屏蔽作者">
            <textarea
              rows={5}
              className={inputCls}
              style={inputStyle}
              value={authorsText}
              onChange={(e) => setAuthorsText(e.target.value)}
              onBlur={() => save({ ...s, blockAuthors: lines(authorsText) })}
              placeholder="@someone"
            />
          </Field>
        </div>
      </Section>

      <Section title="挂机模式" hint="在 x.com For You 右下角点「挂机刷」开始；你一动鼠标或键盘就停。只有挂机时才会自动收藏。">
        <Field label="自动收藏门槛（只收超高分）">
          <Slider value={s.autopilot.bookmarkThreshold} min={0.6} max={0.99} step={0.01} onChange={(v) => up('autopilot', { bookmarkThreshold: v })} format={(v) => v.toFixed(2)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="每天最多自动收藏">
            <input type="number" min={1} max={50} className={inputCls} style={inputStyle} value={s.autopilot.dailyCap} onChange={(e) => up('autopilot', { dailyCap: Number(e.target.value) || 5 })} />
          </Field>
          <Field label="收藏间隔（秒）">
            <input type="number" min={3} max={30} className={inputCls} style={inputStyle} value={s.autopilot.minGapMs / 1000} onChange={(e) => up('autopilot', { minGapMs: (Number(e.target.value) || 5) * 1000 })} />
          </Field>
          <Field label="收进文件夹">
            <input className={inputCls} style={inputStyle} value={s.autopilot.folder} onChange={(e) => up('autopilot', { folder: e.target.value })} />
          </Field>
          <Field label="单次最多扫描（条）">
            <input type="number" min={20} max={150} className={inputCls} style={inputStyle} value={s.autopilot.maxItems} onChange={(e) => up('autopilot', { maxItems: Number(e.target.value) || 150 })} />
          </Field>
          <Field label="单次最长（分钟）">
            <input type="number" min={1} max={15} className={inputCls} style={inputStyle} value={s.autopilot.maxMinutes} onChange={(e) => up('autopilot', { maxMinutes: Number(e.target.value) || 15 })} />
          </Field>
        </div>
      </Section>

      <Section
        title="社区黑名单（可选）"
        hint="订阅别人整理的垃圾账号名单（每行一个 @账号，或 JSON 数组）。命中直接折叠。"
        right={
          <Button disabled={!s.community.urls.length} onClick={() => void refreshCommunity()}>
            <RefreshCw className="h-3.5 w-3.5" />
            更新
          </Button>
        }
      >
        <Toggle label="启用社区黑名单" checked={s.community.enabled} onChange={(v) => up('community', { enabled: v })} />
        <Field label="名单地址（https，每行一个）">
          <textarea
            rows={2}
            className={inputCls}
            style={inputStyle}
            value={urlsText}
            onChange={(e) => setUrlsText(e.target.value)}
            onBlur={() => save({ ...s, community: { ...s.community, urls: lines(urlsText) } })}
            spellCheck={false}
          />
        </Field>
        {community && (
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            已载入 {community.handles ?? 0} 个账号
            {community.sources?.some((x) => x.error) ? ` · ${community.sources.filter((x) => x.error).length} 个地址失败` : ''}
          </p>
        )}
      </Section>
    </div>
  )
}
