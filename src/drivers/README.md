# drivers/ —— 平台驱动接口

实现在 `src/main/drivers/`（types.ts 定义接口，doubao.ts 是豆包驱动，
index.ts 是注册表）。

以后加新平台（即梦是阶段 C，可灵、MiniMax 等以后再加）时，在
`src/main/drivers/` 新建一个文件实现下面这个接口，再在 index.ts 里
注册一次就行，不用改账号、队列、界面的代码。

```ts
export interface GenerationDriver {
  readonly platform: PlatformId

  /** 打开平台页面、选好技能、把提示词发出去；发完即返回，进度由 poll() 跟 */
  submit(session: DriverSession, input: VideoTaskInput): Promise<void>

  /** 查一次进度。返回 generating / completed（带视频直链）/ failed（带原因分类） */
  poll(session: DriverSession): Promise<DriverProgress>

  /** 把视频直链存到 destPath（http(s) 直链用会话 cookie 下载；blob: 在页内转存） */
  download(session: DriverSession, videoUrl: string, destPath: string): Promise<void>

  /** 轻量检查账号登录态（不打开新页面、不提交任务） */
  checkLogin(session: DriverSession): Promise<boolean>
}
```

约定：

- 驱动只操作 session 里给的页面（队列按账号配置目录开的浏览器上下文），
  不要碰别的账号的配置目录。
- 所有等待都要有超时，超时按失败处理，由队列重试，不要无限挂住。
- 拿到视频直链后不要自己下载，poll 完成时只返回地址，由队列调 download()
  统一存到输出文件夹（方便记日志、算用量）。
- 平台改版导致选择器失效时，优先只改这个驱动文件，不要动队列和界面。
- 账号额度用完时 submit / poll 要报 failureReason 'quota-exhausted'，
  队列看到这个错会把账号标成“额度用完”并自动换下一个账号。
- 失败原因要分类（技能没接通 / 内容审核 / 额度用完 / 超时 / 掉线 /
  验证码），队列按分类决定重不重试：内容审核拒绝和掉线不重试。
