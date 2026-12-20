import { contextBridge, ipcRenderer } from 'electron'
import type {
  Account,
  BrowserStatus,
  PlatformId,
  Settings,
  Task,
  TaskInput,
  UpdateStatus
} from '../shared/types'

// 渲染进程只能通过这里暴露的 window.api 和主进程说话，
// 不能直接碰 Node、不能直接读文件。这是 Electron 的安全做法。
export interface LoginEvent {
  accountId: string
  event: 'opened' | 'logged-in' | 'closed' | 'failed'
  message?: string
}

const api = {
  app: {
    version: (): Promise<string> => ipcRenderer.invoke('app:version')
  },
  accounts: {
    list: (): Promise<Account[]> => ipcRenderer.invoke('account:list'),
    add: (platform: PlatformId, name: string): Promise<Account> =>
      ipcRenderer.invoke('account:add', platform, name),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('account:remove', id),
    openLogin: (id: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('account:open-login', id),
    confirmLogin: (id: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('account:confirm-login', id),
    closeLogin: (id: string): Promise<void> => ipcRenderer.invoke('account:close-login', id)
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    set: (patch: Partial<Settings>): Promise<Settings> =>
      ipcRenderer.invoke('settings:set', patch),
    chooseOutputDir: (): Promise<string | null> =>
      ipcRenderer.invoke('settings:choose-output-dir')
  },
  browser: {
    status: (): Promise<BrowserStatus> => ipcRenderer.invoke('browser:status'),
    install: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('browser:install')
  },
  updater: {
    check: (): Promise<UpdateStatus> => ipcRenderer.invoke('updater:check')
  },
  tasks: {
    submit: (
      platform: PlatformId,
      input: TaskInput
    ): Promise<{ ok: boolean; task?: Task; error?: string }> =>
      ipcRenderer.invoke('task:submit', platform, input),
    list: (): Promise<Task[]> => ipcRenderer.invoke('task:list'),
    cancel: (id: string): Promise<boolean> => ipcRenderer.invoke('task:cancel', id),
    resume: (id: string): Promise<boolean> => ipcRenderer.invoke('task:resume', id),
    retry: (id: string): Promise<boolean> => ipcRenderer.invoke('task:retry', id),
    kick: (): Promise<void> => ipcRenderer.invoke('task:kick'),
    reveal: (id: string): Promise<boolean> => ipcRenderer.invoke('task:reveal', id)
  },
  onTaskChanged: (cb: (tasks: Task[]) => void): (() => void) => {
    const handler = (_: unknown, tasks: Task[]): void => cb(tasks)
    ipcRenderer.on('task:changed', handler)
    return () => ipcRenderer.removeListener('task:changed', handler)
  },
  onLoginEvent: (cb: (e: LoginEvent) => void): (() => void) => {
    const handler = (_: unknown, payload: LoginEvent): void => cb(payload)
    ipcRenderer.on('login:event', handler)
    return () => ipcRenderer.removeListener('login:event', handler)
  },
  onBrowserProgress: (cb: (pct: number) => void): (() => void) => {
    const handler = (_: unknown, pct: number): void => cb(pct)
    ipcRenderer.on('browser:progress', handler)
    return () => ipcRenderer.removeListener('browser:progress', handler)
  },
  onUpdaterStatus: (cb: (s: UpdateStatus) => void): (() => void) => {
    const handler = (_: unknown, s: UpdateStatus): void => cb(s)
    ipcRenderer.on('updater:status', handler)
    return () => ipcRenderer.removeListener('updater:status', handler)
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
