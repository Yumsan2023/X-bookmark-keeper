import { dispatch as dispatchStrike, setForYouBookmarkRunner } from '@/strike/lib/store.js'
import { handlePartnershipStats } from './partnership'
import { installKeywordMenus } from './keyword-menu'
import { registerAuthCapture } from './auth-capture'
import { installDnrRules } from './dnr'
import { client, handleMessage, recoverInterrupted, runForYouBookmarkQueue, startSync } from './messaging'
import { handleAssistantMessage, initAssistant, isAssistantMessage } from '@/assistant/background'
import { runXActions } from './actions'
import type { BgRequest } from '@/shared/types'

function isStrikeMessage(msg: unknown): msg is { type: string } {
  const type = (msg as { type?: unknown } | null)?.type
  return typeof type === 'string' && /^[A-Z][A-Z0-9_]*$/.test(type)
}

// MV3: 所有事件监听必须在 service worker 顶层同步注册
registerAuthCapture()
installKeywordMenus()
// M2：FORYOU_BOOKMARK 入队后由 store.js 在锁外触发这里执行
//（runTask 的长等待不能占着 store 的 locked()）。
setForYouBookmarkRunner(() => runForYouBookmarkQueue())

initAssistant({ client, runXActions: (handles, action, onDone) => runXActions(client, handles, action, onDone) })

chrome.runtime.onMessage.addListener((msg: BgRequest, sender, sendResponse) => {
  // 刷推助手（xa/*）：小写前缀，不会落进 strike 的大写消息分发
  if (isAssistantMessage(msg)) {
    void handleAssistantMessage(msg as unknown as Record<string, unknown>, sender).then(sendResponse)
    return true
  }
  // Read-only hover stats. Kept out of the strike dispatcher so it cannot mark or enqueue.
  if ((msg as { type?: string } | null)?.type === 'PARTNERSHIP_STATS') {
    void handlePartnershipStats(msg as { handle?: string }, sender).then(sendResponse)
    return true
  }
  if (isStrikeMessage(msg)) {
    void dispatchStrike(msg, sender).then(sendResponse)
    return true
  }
  void handleMessage(msg).then(sendResponse)
  return true // 异步响应
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bk-resume') void startSync('resume')
})

chrome.runtime.onInstalled.addListener(async () => {
  await installDnrRules()
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {})
})

chrome.runtime.onStartup.addListener(() => void installDnrRules())

void installDnrRules().catch(() => {})
void recoverInterrupted()
void dispatchStrike({ type: 'ENSURE' }, { internal: true }).catch((error: unknown) => {
  console.error('[X Toolkit] strike ledger init failed', error)
})
