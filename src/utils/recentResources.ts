import type { Resource } from '../api/tauri'

function timeOf(value: string | null): number {
  if (!value) return 0
  const n = Date.parse(value)
  return Number.isNaN(n) ? 0 : n
}

/**
 * 工作台「最近使用」：打开过的按最近启动排在前面，没打开过的按添加时间接在后面。
 * 格子放得下几张由调用方的 limit 决定。
 */
export function recentResources(resources: readonly Resource[], limit: number): Resource[] {
  return [...resources]
    .sort((a, b) => {
      const byLaunch = timeOf(b.last_launched_at) - timeOf(a.last_launched_at)
      if (byLaunch !== 0) return byLaunch
      return timeOf(b.created_at) - timeOf(a.created_at)
    })
    .slice(0, Math.max(0, limit))
}
