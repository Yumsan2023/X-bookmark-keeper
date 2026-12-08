import { describe, expect, it } from 'vitest'
import { autopilotStopReason, dwellMs } from '@/assistant/content/autopilot'
import { localDay } from '@/assistant/background'

const CFG = { bookmarkThreshold: 0.85, maxItems: 150, maxMinutes: 15 }

describe('autopilot limits', () => {
  it('stops at max items, max minutes, or when the tab is hidden', () => {
    const base = { scanned: 0, startedAt: 0, now: 1000, hidden: false }
    expect(autopilotStopReason(base, CFG)).toBeNull()
    expect(autopilotStopReason({ ...base, scanned: 150 }, CFG)).toContain('150')
    expect(autopilotStopReason({ ...base, now: 15 * 60_000 }, CFG)).toContain('15 分钟')
    expect(autopilotStopReason({ ...base, hidden: true }, CFG)).toContain('后台')
  })

  it('dwells longer on long posts', () => {
    const fixed = () => 0.5
    expect(dwellMs([{ text: 'short' }], fixed)).toBe(2250)
    expect(dwellMs([{ text: 'x'.repeat(400) }], fixed)).toBe(6000)
    expect(dwellMs([], () => 0)).toBeGreaterThanOrEqual(1500)
  })

  it('localDay uses the local calendar date', () => {
    expect(localDay(new Date(2026, 10, 27, 23, 59).getTime())).toBe('2026-11-27')
  })
})
