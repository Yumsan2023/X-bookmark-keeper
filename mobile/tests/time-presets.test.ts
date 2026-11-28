import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RECOMMENDED_KEYWORDS,
  mergeKeyword,
  resolveTimePresetBounds,
} from '../web/time-presets'

describe('Time presets and recommended search keywords', () => {
  const NOW = 1_795_836_956_000
  const DAY = 24 * 60 * 60 * 1000

  it('computes exact until bounds for 一周前 / 一月前 / 三月前 / 一年前', () => {
    expect(resolveTimePresetBounds('all', NOW)).toEqual({})
    expect(resolveTimePresetBounds('before_7d', NOW)).toEqual({ until: NOW - 7 * DAY })
    expect(resolveTimePresetBounds('before_30d', NOW)).toEqual({ until: NOW - 30 * DAY })
    expect(resolveTimePresetBounds('before_90d', NOW)).toEqual({ until: NOW - 90 * DAY })
    expect(resolveTimePresetBounds('before_365d', NOW)).toEqual({ until: NOW - 365 * DAY })
  })

  it('computes exact since bounds for 近一周 / 近一月 / 近三月 / 近一年', () => {
    expect(resolveTimePresetBounds('within_7d', NOW)).toEqual({ since: NOW - 7 * DAY })
    expect(resolveTimePresetBounds('within_30d', NOW)).toEqual({ since: NOW - 30 * DAY })
    expect(resolveTimePresetBounds('within_90d', NOW)).toEqual({ since: NOW - 90 * DAY })
    expect(resolveTimePresetBounds('within_365d', NOW)).toEqual({ since: NOW - 365 * DAY })
  })

  it('includes requested interest keywords and deduplicates case-insensitively on add', () => {
    expect(DEFAULT_RECOMMENDED_KEYWORDS).toEqual(
      expect.arrayContaining(['Codex', 'Claude', 'Grok bot', 'Muse', '提示词']),
    )
    const added = mergeKeyword(DEFAULT_RECOMMENDED_KEYWORDS, '  Cursor  ')
    expect(added[0]).toBe('Cursor')
    const dup = mergeKeyword(added, 'claude')
    expect(dup).toBe(added)
  })
})
