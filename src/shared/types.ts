// 主进程与渲染进程共用的类型。只放数据形状，不放逻辑。

export type PlatformId = 'doubao' | 'jimeng'

export type AccountStatus =
  | 'unverified' // 未验证：刚加上，还没登录或还没验过
  | 'ok' // 正常
  | 'offline' // 已掉线：需要重新登录
  | 'quota' // 额度用完

export interface Account {
  id: string
  platform: PlatformId
  /** 用户给账号起的名字，如“豆包-主号” */
  name: string
  /** 浏览器配置目录（绝对路径），登录状态存在这里 */
  profileDir: string
  status: AccountStatus
  createdAt: number
  lastCheckedAt?: number
}

export interface Settings {
  /** 视频保存文件夹（绝对路径） */
  outputDir: string
  /** 两次生成之间的间隔（秒），防风控 */
  intervalSec: number
  /** 同时开的浏览器数，最多 2 */
  concurrency: number
}

export type BrowserState = 'missing' | 'downloading' | 'ready' | 'error'

export interface BrowserStatus {
  state: BrowserState
  /** 已装好的浏览器可执行文件路径（ready 时才有） */
  executablePath?: string
  /** 下载进度 0-100（downloading 时才有） */
  progress?: number
  error?: string
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'up-to-date' | 'error' | 'downloaded'
  version?: string
  error?: string
}
