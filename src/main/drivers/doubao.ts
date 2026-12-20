import fs from 'node:fs'
import type { Locator, Page } from 'playwright'
import type { TaskFailureReason } from '../../shared/types'
import type {
  DriverProgress,
  DriverSession,
  GenerationDriver,
  VideoTaskInput
} from './types'

/**
 * 豆包驱动（阶段 B，v0.1.4 起默认无头）。
 *
 * 走浏览器自动化，在用户已登录的账号配置目录上开浏览器，
 * 打开 doubao.com，用“视频生成”技能生成。
 *
 * v0.1.4 的改动（用户要求：生成时不要弹浏览器窗口）：
 * - 生成默认无头跑（headless: true，由队列决定），全程不弹窗口。
 * - 只有两种情况需要人，poll() 会报 'needs-human'，队列收到后停下自动流程、
 *   用同一个配置目录重开一个看得见的窗口给用户处理：
 *   验证码/风控弹窗（humanReason 'captcha'）、登录态掉了（'offline'）。
 *   用户处理完在任务页点“继续”，任务从提交重新跑一遍。
 * - 点击报错定位：v0.1.3 实测只报 `locator.click: Timeout 5000ms exceeded`，
 *   看不出卡在哪一步。sendMessage 里每一步点击都带名字、超时 15 秒，
 *   填完先读回确认提示词真的进去了，点发送失败改按 Enter 再试。
 * - 2026-12-20 查实：v0.1.3 的任务窗口其实已经起来了（任务一直停在
 *   “生成中”证明启动和提交都成功了），只是没被带到前台、藏在软件窗口
 *   后面，用户一次都没看到——登录窗口和任务窗口的启动调用完全相同，
 *   区别只是登录时用户正盯着等扫码。所以弹窗口时一定要 bringToFront()。
 *
 * 关键经验（来自服务器 dola-pool 的豆包 work 模式连环修，
 * 详见 ~/memory/topics/museapi-video-generation-failures.md 豆包那节）：
 * - 必须走视频技能：普通对话助手经常不接视频技能，只回“没有直接调用
 *   视频生成的能力”。所以提交前先在页面上点“视频生成”技能；点不到时
 *   也继续发（服务端路由可能仍会接通），但 poll() 里一旦看到技能没接通
 *   的回复就按 'skill-not-engaged' 失败，由队列换会话重试。
 * - 确认死锁：豆包经常先回一段确认话（尤其涉及付费额度时），等用户说
 *   “确认生成”才真正开始。用户在软件里点提交时已经确认过一次了，
 *   所以这里检测到确认请求就自动回“确认，按上面的要求直接开始生成视频”，
 *   最多 2 次；2 次后还在确认就按失败处理。
 * - 内容审核：提示词含违规描述时豆包会明确拒绝，这是 'content-rejected'，
 *   重试也没用，队列不会重试。
 * - 不要只看界面文案说“正在生成”就当成功：必须等到页面上出现真正的
 *   <video> 元素或 mp4 直链，才算完成；25 分钟没出片按超时失败。
 * - 参考图：阶段 B 暂不支持（界面上的参考图入口还是禁用的），所以没有
 *   “要求重传图”那一档问题；以后接参考图时再补重传分支。
 *
 * 选择器说明（2026-12-20 实测 doubao.com/chat 静态页）：
 * - 技能列表里确实有 "视频生成"（skillType 17，skillKey video_generation，
 *   描述“自由运镜，图片文字一键成片”），所以优先按这个文案点技能。
 * - 输入框是客户端渲染的，静态页里没有 textarea；这里用多个候选选择器
 *   按顺序试（textarea → contenteditable），哪个可见用哪个。
 * - 登录后的页面结构会变，所有选择器都是“候选 + 兜底”，单个失效不致命；
 *   真正的验证要等用户在他自己 Mac 上跑一条真生成。
 */

const DOUBAO_CHAT_URL = 'https://www.doubao.com/chat/'
/** 单条任务总时限：25 分钟（和服务器平台一致） */
const GENERATION_TIMEOUT_MS = 25 * 60 * 1000
/** 确认请求的自动回复（和服务器 dola-pool 的修法同一句话） */
const CONFIRM_REPLY = '确认，按上面的要求直接开始生成视频'
const MAX_CONFIRM_REPLIES = 2

/** 豆包助手回复里的信号（按服务端真实回复措辞归纳）。导出供测试用。 */
export const DOUBAO_SIGNALS = {
  // 技能没接通
  skillNotEngaged:
    /没有.*调用视频生成|无法.*直接生成视频|不支持.*生成视频|没有直接调用|不能直接生成视频|暂不支持视频生成|没有办法直接生成视频/,
  // 内容审核拒绝
  contentRejected:
    /内容.*(不合适|违规|不合规)|违反.*规范|低俗|不能按照.*(提示词|要求).*生成|请更换.*(提示词|内容)|涉及.*违规|剧情设定不合适/,
  // 额度用完
  quotaExhausted:
    /额度.*(不足|用完|耗尽)|免费额度.*用完|余额不足|需要.*(充值|购买|开通会员)|付费额度.*不足|可用额度.*不足/,
  // 要求确认才开始生成
  // v0.1.7：补“是否按以上参数开始生成视频？”这种问法——
  // v0.1.6 有窗口那次豆包就是这么问的（13:55），旧正则一句都
  // 匹配不上（里面没有“确认”两个字），软件干等了 19 分钟没回。
  confirmRequest:
    /确认.*生成|是否确认|请确认|需要.*确认|确认一下|本次.*消耗.*额度|预估消耗|是否按以上参数|是否.*开始生成视频|按以上参数开始生成/,
  // 验证码 / 风控弹窗
  captcha: /验证|滑块|验证码|安全验证|请完成验证|人机验证/,
  // 正在生成中的提示
  generating: /正在(生成|渲染|制作)|生成中|渲染中|已生成\s*\d+%|正在为您生成/
}

interface DoubaoState {
  startedAt: number
  confirmReplies: number
  /** 提交后页面文本的基线长度，用来取“最新回复” */
  baselineTextLength: number
  /** 上一次 poll 看到的进度文案（变了才记日志，避免刷屏） */
  lastDetail: string
}

export class DoubaoDriver implements GenerationDriver {
  readonly platform = 'doubao' as const

  /** 每个会话一份状态（提交时间、确认次数），会话关掉就自动释放 */
  private readonly states = new WeakMap<DriverSession, DoubaoState>()

  private state(session: DriverSession): DoubaoState {
    let s = this.states.get(session)
    if (!s) {
      s = { startedAt: Date.now(), confirmReplies: 0, baselineTextLength: 0, lastDetail: '' }
      this.states.set(session, s)
    }
    return s
  }

  async checkLogin(session: DriverSession): Promise<boolean> {
    try {
      const cookies = await session.context.cookies('https://www.doubao.com')
      const hasSession = cookies.some(
        (c) => (c.name === 'sessionid' || c.name === 'passport_csrf_token') && c.value.length > 0
      )
      if (!hasSession) return false
      // 有 session cookie 还不够：页面上如果还挂着“登录”按钮，说明态已掉
      const loginBtn = session.page.locator('button:has-text("登录"), a:has-text("登录")').first()
      const loginVisible = await loginBtn.isVisible().catch(() => false)
      return !loginVisible
    } catch {
      return false
    }
  }

  async submit(session: DriverSession, input: VideoTaskInput): Promise<void> {
    const { page } = session
    const st = this.state(session)
    st.startedAt = Date.now()

    if (!page.url().startsWith('https://www.doubao.com/chat')) {
      await page.goto(DOUBAO_CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    }
    await page.waitForTimeout(2000)

    // 1) 先确认还登录着：掉了就报 OFFLINE，队列会把账号标掉线、不重试
    const loggedIn = await this.checkLogin(session)
    if (!loggedIn) {
      throw new Error('OFFLINE: 豆包登录态丢了，请在账号页重新登录')
    }

    // 2) 选“视频生成”技能（点不到也不致命，继续发，靠 poll 识别接没接通）
    await this.trySelectVideoSkill(session)

    // 3) 组提示词：免费优先 + 指定模型只说一句“首选”
    const prompt = buildDoubaoPrompt(input)
    session.log(`提交提示词（${input.durationSec} 秒、${input.ratio}、${modelLabel(input.model)}）`)

    // 4) 填输入框并发出去
    await this.sendMessage(session, prompt)
    st.baselineTextLength = await this.pageTextLength(page)
    session.log('已发送，等豆包回复…')
  }

  async poll(session: DriverSession): Promise<DriverProgress> {
    const { page } = session
    const st = this.state(session)

    if (page.isClosed()) {
      return { status: 'failed', detail: '浏览器窗口被关掉了', failureReason: 'unknown', error: '页面已关闭' }
    }

    // 1) 先看有没有出片：页面上出现真正的 <video> 或 mp4 链接才算完成
    const videoUrl = await this.findVideoUrl(page)
    if (videoUrl) {
      return { status: 'completed', detail: '视频已生成，正在保存…', videoUrl }
    }

    // 2) 登录态中途掉了：需要人重新登录，队列会弹窗口（不是失败，不重试）
    const loggedIn = await this.checkLogin(session).catch(() => false)
    if (!loggedIn) {
      return {
        status: 'needs-human',
        detail: '生成中掉线了，需要重新登录',
        humanReason: 'offline',
        failureReason: 'offline',
        error: 'OFFLINE: 登录态丢失'
      }
    }

    const latest = await this.latestAssistantText(page, st.baselineTextLength)

    // 3) 按回复分类失败原因（顺序重要：先判明确拒绝，再判确认）
    if (DOUBAO_SIGNALS.contentRejected.test(latest)) {
      return {
        status: 'failed',
        detail: '豆包拒绝了这条提示词（内容审核），换个干净的提示词再试',
        failureReason: 'content-rejected',
        error: `豆包回复：${truncate(latest, 200)}`
      }
    }
    if (DOUBAO_SIGNALS.quotaExhausted.test(latest)) {
      return {
        status: 'failed',
        detail: '这个账号额度用完了，换下一个账号试',
        failureReason: 'quota-exhausted',
        error: 'QUOTA_EXHAUSTED'
      }
    }
    if (DOUBAO_SIGNALS.skillNotEngaged.test(latest)) {
      return {
        status: 'failed',
        detail: '豆包这次没接通视频技能，重试会换个会话再试一次',
        failureReason: 'skill-not-engaged',
        error: `豆包回复：${truncate(latest, 200)}`
      }
    }

    // 4) 确认请求：自动回确认（最多 2 次，用户在软件里点提交时已确认过一次）
    if (DOUBAO_SIGNALS.confirmRequest.test(latest)) {
      if (st.confirmReplies < MAX_CONFIRM_REPLIES) {
        st.confirmReplies += 1
        session.log(`豆包在等确认，第 ${st.confirmReplies} 次自动回复确认`)
        await this.sendMessage(session, CONFIRM_REPLY).catch((e: unknown) => {
          session.log(`自动回复确认失败：${e instanceof Error ? e.message : String(e)}`)
        })
        return { status: 'generating', detail: '已回复确认，等豆包开始生成…' }
      }
      return {
        status: 'failed',
        detail: '确认了两次豆包还是没开始生成',
        failureReason: 'unknown',
        error: '多次确认后仍未开始生成'
      }
    }

    // 5) 验证码 / 风控：生成默认无头跑，用户看不见窗口；
    //    报 'needs-human'，队列会弹一个看得见的窗口给用户手动处理。
    if (DOUBAO_SIGNALS.captcha.test(latest)) {
      return {
        status: 'needs-human',
        detail: '检测到验证弹窗，需要手动完成验证',
        humanReason: 'captcha',
        failureReason: 'captcha',
        error: '需要手动完成验证'
      }
    }

    // 6) 超时
    const elapsedMin = Math.floor((Date.now() - st.startedAt) / 60000)
    if (Date.now() - st.startedAt > GENERATION_TIMEOUT_MS) {
      return {
        status: 'failed',
        detail: '25 分钟还没出片，按超时失败',
        failureReason: 'timeout',
        error: '生成超时（25 分钟未完成）'
      }
    }

    // 7) 还在生成中
    const detail = DOUBAO_SIGNALS.generating.test(latest)
      ? `豆包正在生成（第 ${elapsedMin + 1} 分钟）`
      : `等待豆包回复（第 ${elapsedMin + 1} 分钟）`
    if (detail !== st.lastDetail) {
      st.lastDetail = detail
      session.log(detail)
    }
    return { status: 'generating', detail }
  }

  async download(session: DriverSession, videoUrl: string, destPath: string): Promise<void> {
    if (videoUrl.startsWith('blob:')) {
      // blob: 直链只能在页内取：用页面的 fetch 读成 base64 再落盘
      const base64 = await session.page.evaluate(async (src) => {
        const res = await fetch(src)
        if (!res.ok) throw new Error(`读视频流失败：HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        const bytes = new Uint8Array(buf)
        let bin = ''
        const CHUNK = 0x8000
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
        }
        return btoa(bin)
      }, videoUrl)
      fs.writeFileSync(destPath, Buffer.from(base64, 'base64'))
      return
    }
    if (videoUrl.startsWith('http://') || videoUrl.startsWith('https://')) {
      // 用同一个浏览器会话的请求上下文下载，登录 cookie 会自动带上
      const res = await session.context.request.get(videoUrl, { timeout: 120000 })
      if (!res.ok()) throw new Error(`下载视频失败：HTTP ${res.status()}`)
      fs.writeFileSync(destPath, await res.body())
      return
    }
    throw new Error(`不支持的视频地址：${videoUrl.slice(0, 60)}`)
  }

  /**
   * 真正会等的元素检查（v0.1.4，未发版）。
   * `isVisible({ timeout })` 不会等元素出现：元素还没渲染出来时
   * 它立刻返回 false。2026-12-20 用户实测 v0.1.3：日志里“提交提示词”
   * 到“找不到输入框”只隔 1 秒，就是这个原因——页面还没加载完，
   * 检查就已经判了找不到。这里改成 waitFor，15 秒内出现都算找到，
   * 等不到才返回 false，按原有逻辑报“找不到”或走下一步。
   */
  private async waitVisible(locator: Locator, timeoutMs = 15000): Promise<boolean> {
    try {
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      return true
    } catch {
      return false
    }
  }

  /**
   * 点“视频生成”技能。豆包页面结构会变，这里按文案找、可点就点，
   * 点不到只记日志不报错——服务端路由可能仍会接通，接没接通由 poll() 判定。
   */
  private async trySelectVideoSkill(session: DriverSession): Promise<void> {
    const { page } = session
    const skillBtn = page.locator('text=视频生成').first()
    try {
      if (await this.waitVisible(skillBtn)) {
        await skillBtn.click({ timeout: 5000 })
        session.log('已点“视频生成”技能')
        await page.waitForTimeout(1000)
        return
      }
    } catch {
      // 继续往下试别的入口
    }
    // 技能可能收在“技能”菜单里，先点开菜单再找
    try {
      const menuBtn = page.locator('button:has-text("技能"), [aria-label*="技能"]').first()
      if (await this.waitVisible(menuBtn)) {
        await menuBtn.click({ timeout: 3000 })
        await page.waitForTimeout(1000)
        if (await this.waitVisible(skillBtn)) {
          await skillBtn.click({ timeout: 5000 })
          session.log('已在技能菜单里点“视频生成”')
          return
        }
      }
    } catch {
      // 点不到就记日志继续
    }
    session.log('没找到“视频生成”技能按钮，直接发提示词（服务端路由可能仍会接通）')
  }

  /** 填输入框并发出去（textarea 与 contenteditable 两种形态都试）
   *
   * v0.1.4 改动（2026-12-20 用户实测 v0.1.3 失败的教训）：
   * 那次只报一句 `locator.click: Timeout 5000ms exceeded`，看不出卡在哪一个
   * 按钮，只能叫用户翻 13 条日志。所以这里每一步点击都带名字，
   * 超时直接报“点某某超时”，不用再翻日志；点击等待从 5 秒放宽到 15 秒
   *（用户那台 2014 年 Intel Mac + 刚打开的页面，5 秒经常不够）。
   * 填完先读回来确认提示词真的进去了再点发送——之前如果填进了别的
   * 文本框，发送按钮会一直是灰的、点它就会超时，报错却看不出原因。
   * 点发送失败时改按 Enter 再试一次，不直接判失败。
   *
   * v0.1.4 又一处（同日用户实测 3 次全失败的根因）：
   * `isVisible({ timeout })` 不会等元素出现，`sendMessage` 里
   * “提交提示词”到“找不到输入框”只隔 1 秒就是这么来的。
   * 这里三处检查（textarea、contenteditable、发送按钮）与上面
   * trySelectVideoSkill 里的技能按钮/技能菜单，全部改成
   * `waitFor({ state: 'visible', timeout: 15000 })`，15 秒内出现
   * 都算找到，等不到再按原逻辑报“找不到”或走下一步。
   */
  private async sendMessage(session: DriverSession, text: string): Promise<void> {
    const { page } = session
    const CLICK_TIMEOUT_MS = 15000
    const textarea = page.locator('textarea:visible').first()
    let filled = false
    if (await this.waitVisible(textarea)) {
      try {
        await textarea.click({ timeout: CLICK_TIMEOUT_MS })
        await textarea.fill(text)
      } catch {
        throw new Error('点输入框超时（等了 15 秒没点上，页面可能还没加载完或被弹窗盖住了）')
      }
      filled = true
    } else {
      const editable = page.locator('[contenteditable="true"]:visible').first()
      if (await this.waitVisible(editable)) {
        try {
          await editable.click({ timeout: CLICK_TIMEOUT_MS })
          await page.keyboard.type(text, { delay: 5 })
        } catch {
          throw new Error('点输入框超时（等了 15 秒没点上，页面可能还没加载完或被弹窗盖住了）')
        }
        filled = true
      } else {
        throw new Error('找不到豆包的输入框（页面结构可能变了）')
      }
    }
    if (!filled) throw new Error('找不到豆包的输入框（页面结构可能变了）')
    // 填完读回来确认：没填进去就直接报，别等到点发送才超时
    // （主进程 tsconfig 没有 DOM 库，document 用 globalThis 取，元素用结构类型）
    const filledText = await page
      .evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: {
              querySelector: (s: string) => { value?: string; textContent?: string | null } | null
            }
          }
        ).document
        const ta = doc.querySelector('textarea')
        if (ta && ta.value) return ta.value
        const ed = doc.querySelector('[contenteditable="true"]')
        return ed ? ed.textContent || '' : ''
      })
      .catch(() => '')
    if (!filledText || !filledText.includes(text.slice(0, 20))) {
      throw new Error('提示词没填进输入框（填完读回来是空的，页面输入框可能换了位置）')
    }
    // 点发送按钮，点不到或点不上就按 Enter
    const sendBtn = page
      .locator('button:has-text("发送"), button[aria-label*="发送"], button[type="submit"]:visible')
      .first()
    if (await this.waitVisible(sendBtn)) {
      try {
        await sendBtn.click({ timeout: CLICK_TIMEOUT_MS })
      } catch {
        session.log('点发送按钮没点上，改按 Enter 发送')
        await page.keyboard.press('Enter')
      }
    } else {
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(1500)
  }

  /** 页面上找视频：优先 <video> 的直链，其次 mp4 链接 */
  private async findVideoUrl(page: Page): Promise<string | null> {
    try {
      const videos = page.locator('video')
      const count = await videos.count()
      for (let i = count - 1; i >= 0; i -= 1) {
        const src = await videos
          .nth(i)
          .evaluate((el) => {
            // 主进程 tsconfig 没有 DOM 库，元素类型用结构类型取，不直接写 HTMLVideoElement
            const v = el as unknown as { currentSrc?: string; src?: string }
            return v.currentSrc || v.src || ''
          })
          .catch(() => '')
        if (src && (src.startsWith('http') || src.startsWith('blob:'))) return src
      }
      const link = page.locator('a[href$=".mp4"], a[href*=".mp4"]').last()
      if ((await link.count()) > 0) {
        const href = await link.getAttribute('href').catch(() => null)
        if (href && href.startsWith('http')) return href
      }
    } catch {
      // 找不到就当没出片
    }
    return null
  }

  /** 取“提交之后新增的页面文本”里最后一段，当作最近的助手回复 */
  private async latestAssistantText(page: Page, baselineLength: number): Promise<string> {
    try {
      // 注意：主进程 tsconfig 没有 DOM 库，这里的 document 要用 globalThis 取，
      // 回调是在浏览器里跑的，运行时 document 是存在的。
      const text = await page.evaluate(() => {
        const doc = (
          globalThis as unknown as { document: { body: { innerText: string } } }
        ).document
        return doc.body.innerText || ''
      })
      const fresh = baselineLength > 0 ? text.slice(baselineLength) : text
      // 取最后一段非空的长文本（去掉输入框占位、侧边栏等噪音）
      const chunks = fresh
        .split(/\n{2,}/)
        .map((c) => c.trim())
        .filter((c) => c.length > 4)
      return chunks.length > 0 ? (chunks[chunks.length - 1] ?? '') : ''
    } catch {
      return ''
    }
  }

  private async pageTextLength(page: Page): Promise<number> {
    try {
      const text = await page.evaluate(() => {
        const doc = (
          globalThis as unknown as { document: { body: { innerText: string } } }
        ).document
        return doc.body.innerText || ''
      })
      return text.length
    } catch {
      return 0
    }
  }
}

function modelLabel(model: string): string {
  return model === 'doubao-seedance-standard' ? '豆包 Seedance 标准版' : '豆包 Seedance Mini'
}

/**
 * 组装发给豆包的完整提示词。
 * 服务端经验：指定模型时只加一句“首选 Seedance X”，不要写三段指示；
 * 免费优先那句保留；时长与比例写进提示词，豆包按提示词执行。
 */
export function buildDoubaoPrompt(input: VideoTaskInput): string {
  const modelHint =
    input.model === 'doubao-seedance-standard' ? '首选 Seedance 2.0 标准版' : '首选 Seedance 2.0 Mini'
  return (
    `请优先使用免费模型/免费额度生成视频。${modelHint}。` +
    `生成一个 ${input.durationSec} 秒、${input.ratio} 比例的视频：${input.prompt}`
  )
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
