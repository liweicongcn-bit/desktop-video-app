import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import {
  addAccount,
  closeLoginWindow,
  confirmLogin,
  loadAccounts,
  openLoginWindow,
  removeAccount
} from './accounts'
import { getBrowserStatus, installChromium } from './browser'
import { loadSettings, saveSettings } from './settings'
import {
  cancelTask,
  initTasks,
  kick,
  listTasks,
  onTasksChanged,
  resumeTask,
  retryTask,
  revealTaskOutput,
  submitTask
} from './tasks'
import { checkForUpdates, checkForUpdatesOnStartup, setupUpdater } from './updater'
import { PRODUCT_NAME } from '../shared/product'
import type { PlatformId, Settings, TaskInput } from '../shared/types'

let mainWindow: BrowserWindow | null = null

// userData 目录显式定死：系统应用数据目录下的产品名。
// 注意：不能用 app.setName('视频生成器') 来定——Electron 在 Linux 上
// 会把中文应用名从配置路径里丢掉，userData 会变成 ~/.config 本身。
// setPath 在任何 getPath('userData') 调用之前执行就生效。
app.setPath('userData', path.join(app.getPath('appData'), PRODUCT_NAME))

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    title: PRODUCT_NAME,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[main] window ready')
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function getAppVersion(): string {
  // 直接读 package.json 的 version。app.getVersion() 在打包版里是对的，
  // 但开发时直接跑 out/main/index.js 会读不到，回退成 Electron 的版本号。
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf-8')
    ) as { version?: string }
    if (pkg.version) return pkg.version
  } catch {
    // 读不到就用 app.getVersion() 兜底
  }
  return app.getVersion()
}

function sendToRenderer(channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
}

function registerIpc(): void {
  ipcMain.handle('app:version', () => getAppVersion())

  ipcMain.handle('account:list', () => loadAccounts())
  ipcMain.handle('account:add', (_e, platform: PlatformId, name: string) =>
    addAccount(platform, name)
  )
  ipcMain.handle('account:remove', (_e, id: string) => removeAccount(id))
  ipcMain.handle('account:open-login', async (_e, id: string) =>
    openLoginWindow(
      id,
      (event) => sendToRenderer('login:event', event),
      (pct) => sendToRenderer('browser:progress', pct)
    )
  )
  ipcMain.handle('account:confirm-login', async (_e, id: string) =>
    confirmLogin(id, (pct) => sendToRenderer('browser:progress', pct))
  )
  ipcMain.handle('account:close-login', async (_e, id: string) => {
    await closeLoginWindow(id)
  })

  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => saveSettings(patch))
  ipcMain.handle('settings:choose-output-dir', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })

  ipcMain.handle('browser:status', () => getBrowserStatus())
  ipcMain.handle('browser:install', async () => {
    try {
      await installChromium((pct) => sendToRenderer('browser:progress', pct))
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle('task:submit', (_e, platform: PlatformId, input: TaskInput) =>
    submitTask(platform, input)
  )
  ipcMain.handle('task:list', () => listTasks())
  ipcMain.handle('task:cancel', async (_e, id: string) => cancelTask(id))
  ipcMain.handle('task:resume', async (_e, id: string) => resumeTask(id))
  ipcMain.handle('task:retry', (_e, id: string) => retryTask(id))
  ipcMain.handle('task:kick', () => kick())
  ipcMain.handle('task:reveal', (_e, id: string) => revealTaskOutput(id))

  ipcMain.handle('updater:check', () => checkForUpdates())
}

void app.whenReady().then(() => {
  registerIpc()
  // 上次退出时还在生成的任务放回排队（不自动开浏览器，等用户重试/提交时再跑）
  initTasks()
  onTasksChanged((tasks) => sendToRenderer('task:changed', tasks))
  createWindow()
  setupUpdater((status) => sendToRenderer('updater:status', status))
  // 启动后自动查一次更新（打包版才真正跑，开发模式下是空操作）。
  checkForUpdatesOnStartup()
})

app.on('window-all-closed', () => {
  // Mac 上习惯点红点后软件还留在后台，这里统一：所有窗口关掉就退出。
  app.quit()
})
