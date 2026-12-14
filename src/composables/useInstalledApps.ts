import { tauriApi, type InstalledAppInfo } from '../api/tauri'

let cached: InstalledAppInfo[] | null = null
let inflight: Promise<InstalledAppInfo[]> | null = null

/** 本机已安装程序列表。同一次运行里复用，避免每次打开添加弹窗都重扫开始菜单。 */
export function loadInstalledApps(): Promise<InstalledAppInfo[]> {
  if (cached) return Promise.resolve(cached)
  if (!inflight) {
    inflight = tauriApi
      .scanInstalledApps()
      .then((list) => {
        cached = list
        return list
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}
