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

/** 生成任务的状态 */
export type TaskStatus =
  | 'queued' // 排队中
  | 'generating' // 生成中
  | 'needs-action' // 需要手动处理（验证码/掉线）：浏览器窗口已弹出来，等用户处理完点“继续”
  | 'completed' // 已完成
  | 'failed' // 失败
  | 'cancelled' // 已取消

/** 生成失败的原因分类（驱动按豆包页面的实际回复判断，见驱动注释） */
export type TaskFailureReason =
  | 'skill-not-engaged' // 技能没接通：豆包回“没有直接调用视频生成的能力”之类
  | 'content-rejected' // 内容审核拒绝：提示词过不了审核
  | 'quota-exhausted' // 额度用完
  | 'timeout' // 超时（25 分钟没出片）
  | 'offline' // 掉线：登录态丢了，需重新登录
  | 'captcha' // 验证码/风控弹窗，需手动处理
  | 'unknown' // 其他原因

/** 提交生成时填的内容 */
export interface TaskInput {
  prompt: string
  /** 模型 id，如 'doubao-seedance-mini' */
  model: string
  durationSec: number
  ratio: string
}

export interface Task extends TaskInput {
  id: string
  platform: PlatformId
  status: TaskStatus
  /** 人类可读的进度，如“豆包正在生成（第 3 分钟）” */
  progress: string
  /** 实际用的账号 id */
  accountId?: string
  /** 实际用的账号名（列表展示用，账号删了也能看） */
  accountName?: string
  /** 完成时视频的本地保存路径 */
  outputPath?: string
  /** 失败时的错误说明 */
  error?: string
  failureReason?: TaskFailureReason
  /** 已尝试次数（含本次） */
  attempts: number
  /** 最多尝试次数：首次 + 自动重试 2 次 = 3 */
  maxAttempts: number
  /** 任务日志（带时间，最近 100 条） */
  log: string[]
  createdAt: number
  updatedAt: number
  completedAt?: number
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'up-to-date' | 'error' | 'downloaded'
  version?: string
  error?: string
}
