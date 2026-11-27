/** 挂机模式（步骤 5 实现）。 */
import type { TimelineItem, Verdict } from '../types'

export interface AutopilotHost {
  send: (message: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; error?: string }>
  toast: (message: string) => void
  isActive: () => boolean
}

export function mountAutopilotButton(_host: AutopilotHost): void {}
export function autopilotRunning(): boolean {
  return false
}
export function stopAutopilot(_reason: string): void {}
export function noteAutopilotVerdicts(_verdicts: Verdict[], _items: TimelineItem[]): void {}
