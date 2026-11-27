/**
 * 刷推副驾打分（步骤 3 实现）：bge-m3 向量与书签画像比对。
 */
import type { AssistantSettings, TimelineItem } from './types'

export async function copilotScores(
  _items: TimelineItem[],
  _settings: AssistantSettings,
): Promise<Map<string, { score: number; detail: string }>> {
  return new Map()
}
