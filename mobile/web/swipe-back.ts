/**
 * Pure gesture math for iOS-style left-edge swipe-right to dismiss.
 * Kept DOM-free so thresholds and scroll disambiguation are unit-testable.
 */
export const SWIPE_EDGE_MAX_X = 72
export const SWIPE_LOCK_MIN_DX = 12
export const SWIPE_VERTICAL_ABORT_DY = 10
export const SWIPE_DISMISS_RATIO = 0.28
export const SWIPE_DISMISS_MIN_PX = 90
export const SWIPE_FLICK_MIN_DX = 44
export const SWIPE_FLICK_MIN_VELOCITY = 0.45 // px / ms

export type SwipeDecision = 'pending' | 'dragging' | 'aborted'

export function isInLeftEdgeZone(startX: number): boolean {
  return startX >= 0 && startX <= SWIPE_EDGE_MAX_X
}

export function evaluateSwipeLock(dx: number, dy: number): SwipeDecision {
  const absY = Math.abs(dy)
  if (dx < -6) return 'aborted'
  if (absY >= SWIPE_VERTICAL_ABORT_DY && absY >= dx * 0.75) return 'aborted'
  if (dx >= SWIPE_LOCK_MIN_DX && dx > absY * 1.35) return 'dragging'
  return 'pending'
}

export function shouldDismissSwipe(
  dx: number,
  elapsedMs: number,
  viewportWidth: number,
): boolean {
  if (dx <= 0) return false
  const distanceThreshold = Math.min(
    Math.max(SWIPE_DISMISS_MIN_PX, viewportWidth * SWIPE_DISMISS_RATIO),
    160,
  )
  if (dx >= distanceThreshold) return true
  const velocity = elapsedMs > 0 ? dx / elapsedMs : 0
  return dx >= SWIPE_FLICK_MIN_DX && velocity >= SWIPE_FLICK_MIN_VELOCITY
}
