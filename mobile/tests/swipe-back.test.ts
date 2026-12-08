import { describe, expect, it } from 'vitest'
import { evaluateSwipeLock, isInLeftEdgeZone, shouldDismissSwipe } from '../web/swipe-back'

describe('iOS left-edge swipe-right back gesture', () => {
  it('activates only within the left edge zone', () => {
    expect(isInLeftEdgeZone(0)).toBe(true)
    expect(isInLeftEdgeZone(24)).toBe(true)
    expect(isInLeftEdgeZone(72)).toBe(true)
    expect(isInLeftEdgeZone(73)).toBe(false)
    expect(isInLeftEdgeZone(200)).toBe(false)
  })

  it('locks into dragging on horizontal right swipe and aborts on vertical scroll', () => {
    expect(evaluateSwipeLock(6, 2)).toBe('pending')
    expect(evaluateSwipeLock(20, 4)).toBe('dragging')
    expect(evaluateSwipeLock(4, 18)).toBe('aborted')
    expect(evaluateSwipeLock(10, -14)).toBe('aborted')
    expect(evaluateSwipeLock(-10, 0)).toBe('aborted')
  })

  it('dismisses on sufficient drag distance or quick right flick', () => {
    // Long slow drag past ~28% of 390px (~109px)
    expect(shouldDismissSwipe(115, 600, 390)).toBe(true)
    // Short slow drag does not dismiss
    expect(shouldDismissSwipe(60, 500, 390)).toBe(false)
    // Short fast flick right (>= 44px and >= 0.45 px/ms) dismisses
    expect(shouldDismissSwipe(55, 80, 390)).toBe(true)
    // Tiny flick under minimum dx does not dismiss
    expect(shouldDismissSwipe(20, 20, 390)).toBe(false)
  })
})
