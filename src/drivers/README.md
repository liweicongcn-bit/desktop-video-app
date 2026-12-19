# drivers/ —— 平台驱动接口

以后加新平台（可灵、MiniMax 等）时，在这里新建一个文件实现下面这个接口，
再在主进程里注册一次就行，不用改账号、队列、界面的代码。

```ts
export interface PlatformDriver {
  /** 平台 id，和账号的 platform 字段一致，如 'doubao' */
  readonly platform: PlatformId

  /**
   * 提交一个生成任务。
   * ctx 里给的是这个账号的浏览器上下文（已经是登录态），
   * 以及任务参数（提示词、参考图路径、模型、时长、比例）。
   * 返回上游任务 id，供查进度用。
   */
  submitTask(ctx: BrowserContext, task: VideoTaskInput): Promise<string>

  /**
   * 查一次任务进度。返回 completed / failed / processing，
   * 完成时带上视频直链（后面由下载模块存到输出文件夹）。
   */
  checkTask(ctx: BrowserContext, upstreamTaskId: string): Promise<TaskCheckResult>

  /**
   * 轻量检查账号登录态（不打开新页面、不提交任务）。
   * 掉线时返回 false，界面会把账号标成“已掉线”并弹窗提醒重新登录。
   */
  checkLogin(ctx: BrowserContext): Promise<boolean>
}
```

约定：

- 驱动只操作自己平台的页面，不要碰别的账号的配置目录。
- 所有等待都要有超时，超时按失败处理，由队列重试，不要无限挂住。
- 拿到视频直链后不要自己下载，交给下载模块统一存到输出文件夹（方便记日志、算用量）。
- 平台改版导致选择器失效时，优先只改这个驱动文件，不要动队列和界面。
- 账号额度用完时 `submitTask` 要抛一个带 `code: 'QUOTA_EXHAUSTED'` 的错，
  队列看到这个错会把账号标成“额度用完”并自动换下一个账号。
