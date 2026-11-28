import { useRef, useState } from 'react'
import { applyRestorePlan, backupFileName, collectFullBackup } from '@/backup/io'
import { backupExceedsSizeLimit, inspectBackupText, serializeBackup, type BackupError, type BackupSummary, type RestorePlan, type SecretName } from '@/backup/full'
import { countPosts } from '@/db/posts'
import { UNKNOWN_ACCOUNT } from '@/shared/accounts'
import { saveBlob } from '../util'
import { useT, type Key } from '../i18n'

const ERROR_KEY: Record<BackupError, Key> = {
  'bad-json': 'full_backup_err_bad',
  'bad-file': 'full_backup_err_bad',
  'future-version': 'full_backup_err_future',
  'too-large': 'full_backup_err_large',
  'ledger-only': 'full_backup_err_ledger',
}

const OMITTED_KEY: Record<SecretName, Key> = {
  strikeAiKey: 'full_backup_sec_strike',
  bookmarkLlmKey: 'full_backup_sec_llm',
  cloudMirrorKey: 'full_backup_sec_cloud',
  session: 'full_backup_sec_session',
}

export function FullBackupPanel({ onNotify, onLibraryChange }: { onNotify?: (message: string) => void; onLibraryChange?: () => void }) {
  const t = useT()
  const fileRef = useRef<HTMLInputElement>(null)
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState<RestorePlan | null>(null)
  const [localCount, setLocalCount] = useState<number>(0)

  const fail = (error: BackupError) => {
    setPreview(null)
    setErr(t(ERROR_KEY[error]))
  }

  const exportFile = async () => {
    setBusy(true)
    setExporting(true)
    setErr('')
    setPreview(null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    try {
      const file = await collectFullBackup(includeSecrets)
      const body = serializeBackup(file)
      saveBlob(backupFileName(), body, 'application/json')
      onNotify?.(t('full_backup_exported'))
    } catch (error) {
      setErr(error instanceof Error ? error.message : t('full_backup_err_write'))
    } finally {
      setExporting(false)
      setBusy(false)
    }
  }

  const onFile = async (list: FileList | null) => {
    const file = list?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!file) return
    setBusy(true)
    setErr('')
    setPreview(null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    try {
      if (backupExceedsSizeLimit(file.size)) {
        fail('too-large')
        return
      }
      const inspected = inspectBackupText(await file.text())
      if (!inspected.ok) {
        fail(inspected.error)
        return
      }
      setLocalCount(await countPosts().catch(() => 0))
      setPreview(inspected.plan)
    } catch (error) {
      setErr(error instanceof Error ? error.message : t('full_backup_err_bad'))
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    setErr('')
    try {
      // 防呆安全网：整库替换且本机已有数据时，必须先成功导出当前库的完整安全备份；导出失败则中止恢复
      if (preview.kind !== 'bookmarks-account' && localCount > 0) {
        try {
          const safetyFile = await collectFullBackup(false)
          saveBlob(`safety-${backupFileName()}`, serializeBackup(safetyFile), 'application/json')
        } catch (backupErr) {
          const detail = backupErr instanceof Error ? backupErr.message : '未知错误'
          setErr(`安全备份导出失败，已中止覆盖恢复（本机数据未被修改）：${detail}`)
          return
        }
      }
      await applyRestorePlan(preview)
      const message =
        preview.kind === 'bookmarks-account'
          ? t('account_export_done_restore')
          : preview.kind === 'bookmarks-legacy'
            ? t('full_backup_done_legacy')
            : t('full_backup_done')
      setPreview(null)
      onLibraryChange?.()
      onNotify?.(message)
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      setErr(text.startsWith('strike:') ? t('full_backup_err_partial') : text || t('full_backup_err_write'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="backup-card">
      <h3>{t('full_backup_title')}</h3>
      <p className="muted">{t('full_backup_help')}</p>
      <p className="muted">{t('full_backup_local_only')}</p>
      <label className="check">
        <input
          type="checkbox"
          checked={includeSecrets}
          disabled={busy}
          onChange={(event) => setIncludeSecrets(event.target.checked)}
        />
        {t('full_backup_secrets')}
      </label>
      <p className="muted">{t('full_backup_secrets_hint')}</p>
      <div className="row wrap">
        <button type="button" className="primary" disabled={busy} onClick={() => void exportFile()}>
          {exporting ? t('full_backup_exporting') : t('full_backup_export')}
        </button>
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
          {t('full_backup_choose')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void onFile(event.target.files)}
        />
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {preview && <Preview plan={preview} localCount={localCount} busy={busy} onCancel={() => setPreview(null)} onConfirm={() => void confirm()} />}
    </div>
  )
}

function Preview({
  plan,
  localCount,
  busy,
  onCancel,
  onConfirm,
}: {
  plan: RestorePlan
  localCount: number
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useT()
  const summary = plan.summary
  const legacy = plan.kind === 'bookmarks-legacy'
  const accountFile = plan.kind === 'bookmarks-account'
  const full = plan.kind === 'full'
  const willDrop = !accountFile && localCount > summary.posts ? localCount - summary.posts : 0
  const accountLabel =
    plan.account === UNKNOWN_ACCOUNT ? t('account_unknown') : plan.account ? `@${plan.account}` : ''
  return (
    <div className="backup-preview">
      <h4>{t('full_backup_preview')}</h4>
      <p>
        {t('full_backup_format')}: {summary.format} · {t('full_backup_version')} {summary.version}
        {summary.appVersion ? ` · ${summary.appVersion}` : ''}
      </p>
      {summary.exportedAt && <p className="muted">{summary.exportedAt}</p>}
      {accountFile && accountLabel && <p>{t('account_export_file_account', { account: accountLabel })}</p>}
      {accountFile && plan.includeUnknown && plan.account !== UNKNOWN_ACCOUNT && (
        <p className="muted">{t('account_export_file_unknown')}</p>
      )}
      <ul className="backup-stats">
        <Stat label={t('full_backup_posts')} value={summary.posts} />
        <Stat label={t('full_backup_folders')} value={summary.folders} />
        {full && <Stat label={t('full_backup_ledger')} value={summary.ledgerAccounts} />}
        {full && <Stat label={t('full_backup_flags')} value={summary.authorFlags} />}
        {full && <Stat label={t('full_backup_packs')} value={summary.keywordPacks} />}
        {full && <Stat label={t('full_backup_rules')} value={summary.keywordRules} />}
        {full && <Stat label={t('full_backup_vetoes')} value={summary.vetoes} />}
        {full && <Stat label={t('full_backup_community')} value={summary.communityLists} />}
        {full && <Stat label={t('full_backup_queue')} value={summary.queue} />}
        {full && <Stat label={t('full_backup_hidden')} value={summary.hidden} />}
      </ul>
      {full && <SecretLine summary={summary} />}
      <div className="backup-warn" role="note">
        <strong>
          {accountFile ? t('account_export_warn_title') : legacy ? t('full_backup_warn_legacy_title') : t('full_backup_warn_title')}
        </strong>
        {!accountFile && localCount > 0 && (
          <p style={{ fontWeight: 600 }}>
            本机当前 {localCount.toLocaleString()} 条 → 备份文件 {summary.posts.toLocaleString()} 条
            {willDrop > 0 ? `（本次替换将移除 ${willDrop.toLocaleString()} 条本地记录）` : ''}
            。点击确认后，系统会先自动下载一份本机安全备份再执行替换。
          </p>
        )}
        <p>
          {accountFile ? t('account_export_warn') : legacy ? t('full_backup_warn_legacy') : t('full_backup_warn_replace')}
        </p>
      </div>
      <div className="row wrap">
        <button type="button" className={accountFile ? 'primary' : 'danger'} disabled={busy} onClick={onConfirm}>
          {accountFile ? t('account_export_confirm') : legacy ? t('full_backup_confirm_legacy') : t('full_backup_confirm')}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>{t('full_backup_cancel')}</button>
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <li>
      <span className="muted">{label}</span> {value}
    </li>
  )
}

function SecretLine({ summary }: { summary: BackupSummary }) {
  const t = useT()
  if (summary.secretsIncluded) return <p>{t('full_backup_secrets_in_file')}</p>
  if (!summary.omittedSecrets.length) return <p>{t('full_backup_secrets_none')}</p>
  const names = summary.omittedSecrets.map((name) => t(OMITTED_KEY[name])).join(' · ')
  return <p>{t('full_backup_secrets_out_file')}: {names}</p>
}
