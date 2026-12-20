import type { BrowserContext, Page } from 'playwright'
import type { Account, PlatformId, TaskFailureReason } from '../../shared/types'

/**
 * 驱动接口（阶段 B）。
 *
 * 一个驱动 = 一个平台的浏览器自动化生成链路。队列（tasks.ts）负责：
 * 账号轮换、排队、重试、间隔、并发；驱动只负责在一个已登录的浏览器
 * 会话里完成一次生成：提交提示词、轮询进度、下载视频。
 *
 * 约定：
 * - 驱动只操作 session 里给的页面，不要碰别的账号的配置目录。
 * - 所有等待都要有超时，超时按失败处理，由队列重试，不要无限挂住。
 * - submit / poll 里不要自己下载视频；poll 完成时只返回视频地址，
 *   由队列调 download() 统一存到输出文件夹。
 * - 额度用完时 submit / poll 要报 failureReason 'quota-exhausted'，
 *   队列看到会把账号标成“额度用完”并自动换下一个账号。
 * - 平台改版导致选择器失效时，优先只改这个驱动文件，不要动队列和界面。
 */

/** 提交给驱动的生成参数 */
export interface VideoTaskInput {
  prompt: string
  /** 模型 id，如 'doubao-seedance-mini' */
  model: string
  durationSec: number
  ratio: string
  /** 参考图本地路径（阶段 B 暂不支持，保留给以后） */
  referenceImages?: string[]
}

/** 驱动一次生成所用的浏览器会话，由队列创建和关闭 */
export interface DriverSession {
  account: Account
  context: BrowserContext
  page: Page
  /** 写进任务日志 */
  log: (message: string) => void
}

export type DriverStatus = 'generating' | 'completed' | 'failed'

export interface DriverProgress {
  status: DriverStatus
  /** 人类可读进度，如“豆包正在生成（第 3 分钟）” */
  detail: string
  /** 完成时视频的直链（http(s) 或 blob:） */
  videoUrl?: string
  failureReason?: TaskFailureReason
  error?: string
}

export interface GenerationDriver {
  readonly platform: PlatformId

  /**
   * 打开平台页面、选好技能、把提示词发出去。
   * 发完即返回，生成进度由 poll() 跟。
   * 登录态丢了抛错（message 含 'OFFLINE'），额度用完抛错
   * （message 含 'QUOTA_EXHAUSTED'），队列据此换账号。
   */
  submit(session: DriverSession, input: VideoTaskInput): Promise<void>

  /** 查一次进度。由队列每隔几秒调一次，直到 completed / failed。 */
  poll(session: DriverSession): Promise<DriverProgress>

  /** 把视频直链存到 destPath（http(s) 直链用会话 cookie 下载；blob: 在页内转存）。 */
  download(session: DriverSession, videoUrl: string, destPath: string): Promise<void>

  /** 轻量检查登录态（不提交任务）。掉线返回 false。 */
  checkLogin(session: DriverSession): Promise<boolean>
}
