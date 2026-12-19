import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/types'

/**
 * 自动更新（electron-updater，更新源是 GitHub Releases）。
 * 仓库地址在 electron-builder.yml 的 publish 一节里配，
 * owner 已填好（liweicongcn-bit）。
 *
 * 注意：只有打包好的版本才能真正检查更新；开发模式下直接返回“未检查”，不报错。
 */

export type UpdaterStatusHandler = (status: UpdateStatus) => void

let lastStatus: UpdateStatus = { state: 'idle' }

export function setupUpdater(emit: UpdaterStatusHandler): void {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.on('checking-for-update', () => {
    lastStatus = { state: 'checking' }
    emit(lastStatus)
  })
  autoUpdater.on('update-available', (info) => {
    lastStatus = { state: 'available', version: info.version }
    emit(lastStatus)
  })
  autoUpdater.on('update-not-available', () => {
    lastStatus = { state: 'up-to-date' }
    emit(lastStatus)
  })
  autoUpdater.on('update-downloaded', (info) => {
    lastStatus = { state: 'downloaded', version: info.version }
    emit(lastStatus)
  })
  autoUpdater.on('error', (err) => {
    lastStatus = { state: 'error', error: err.message }
    emit(lastStatus)
  })
}

/** 启动时自动查一次（只在打包版里真正跑）。 */
export function checkForUpdatesOnStartup(): void {
  if (!app.isPackaged) return
  void autoUpdater.checkForUpdates().catch((err: unknown) => {
    lastStatus = {
      state: 'error',
      error: err instanceof Error ? err.message : String(err)
    }
  })
}

/** 设置页“检查更新”按钮。返回当前状态；真正的结果走事件推给界面。 */
export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!app.isPackaged) {
    return { state: 'error', error: '开发模式下不能检查更新，请用打包好的版本。' }
  }
  lastStatus = { state: 'checking' }
  await autoUpdater.checkForUpdates().catch((err: unknown) => {
    lastStatus = {
      state: 'error',
      error: err instanceof Error ? err.message : String(err)
    }
  })
  return lastStatus
}
