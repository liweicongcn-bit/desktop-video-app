import { app, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { loadAccounts, updateAccountStatus } from './accounts'
import { ensureBrowser } from './browser'
import { saveFailureEvidence } from './debugEvidence'
import { getDriver } from './drivers'
import type { DriverProgress, DriverSession } from './drivers/types'
import { loadSettings } from './settings'
import type { Account, Task, TaskFailureReason, TaskInput } from '../shared/types'

/**
 * 任务存储 + 队列（阶段 B）。
 *
 * - 任务存在 userData/tasks.json（跟 accounts.json 一个思路），重启还在。
 * - 多任务排队：按提交顺序，先进先出。
 * - 失败自动重试：值得重试的原因（技能没接通、超时、未知）最多重试 2 次，
 *   共 3 次尝试；内容审核拒绝、掉线不重试。
 * - 额度用完自动换账号：一次尝试里遇到 QUOTA_EXHAUSTED 就把账号标成
 *   “额度用完”，换下一个豆包账号继续，不额外消耗重试次数。
 * - 并发：同时最多 settings.concurrency 个浏览器（上限 2），且同一个账号
 *   同一时间只跑一个任务（共用一个浏览器配置目录，不能双开）。
 * - 间隔：两次生成开始之间至少隔 settings.intervalSec 秒，防风控。
 * - 取消：排队中的直接取消；生成中的关掉浏览器窗口，中断本次尝试；
 *   等待手动处理中的关掉弹出来的窗口、释放账号。
 * - 生成默认无头跑（v0.1.4）：全程不弹浏览器窗口。只有验证码或掉线
 *   需要人时，才停下自动流程、用同一个配置目录重开一个看得见的窗口，
 *   任务标成 'needs-action'，等用户处理完点“继续”再从提交重新跑。
 *   账号在等待期间被 park 住（别的任务不会抢它的配置目录），
 *   点“继续”或取消时才释放。
 */

const MAX_ATTEMPTS = 3 // 首次 + 自动重试 2 次，共 3 次尝试
const GENERATION_TIMEOUT_MS = 25 * 60 * 1000 // 单条任务总时限 25 分钟
const POLL_INTERVAL_MS = 10_000 // 每 10 秒查一次进度
const LAUNCH_TIMEOUT_MS = 60_000 // 浏览器启动时限：超过就按失败处理，别把队列 slot 卡死
const DOUBAO_CHAT_URL = 'https://www.doubao.com/chat/' // 需要人处理时弹出来的窗口打开的页面

/** 值得自动重试的失败原因 */
const RETRYABLE: TaskFailureReason[] = ['skill-not-engaged', 'timeout', 'unknown']

type RunOutcome =
  | { ok: true }
  | {
      ok: false
      cancelled: boolean
      reason: TaskFailureReason
      error: string
      /**
       * 需要人处理：任务已标成 'needs-action'、窗口已弹（或已尝试弹），
       * 不要重试、不要判失败、不要动账号状态，等用户点“继续”。
       */
      needsAction?: boolean
    }

let tasks: Task[] | null = null
const listeners = new Set<(tasks: Task[]) => void>()
/** 正在跑的 runLoop 个数（= 正在生成的任务数） */
let running = 0
/** 正在被某个任务占用的账号 id */
const busyAccounts = new Set<string>()
/** 生成中的任务 id → 运行句柄（取消用） */
const activeRuns = new Map<string, { context: BrowserContext | null; cancelled: boolean }>()
/** 等待手动处理的任务 id → 弹出来的有头浏览器窗口（点“继续”/取消时关掉） */
const needsActionContexts = new Map<string, BrowserContext>()
/** 被等待处理的任务占住的账号 id：窗口还开着，配置目录不能被别的任务抢 */
const parkedAccounts = new Set<string>()
/** 下一次生成最早开始时间（防风控间隔用） */
let nextStartAt = 0
/** 多账号轮流用的轮询下标 */
let lastAccountIndex = -1

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function reasonLabel(reason: TaskFailureReason): string {
  switch (reason) {
    case 'skill-not-engaged':
      return '技能没接通'
    case 'content-rejected':
      return '内容审核拒绝'
    case 'quota-exhausted':
      return '额度用完'
    case 'timeout':
      return '超时'
    case 'offline':
      return '已掉线'
    case 'captcha':
      return '需要手动验证'
    case 'unknown':
      return '未知原因'
  }
}

function tasksFile(): string {
  return path.join(app.getPath('userData'), 'tasks.json')
}

function loadTasksFromDisk(): Task[] {
  try {
    const raw = fs.readFileSync(tasksFile(), 'utf-8')
    const list = JSON.parse(raw) as Task[]
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function getTasks(): Task[] {
  if (!tasks) tasks = loadTasksFromDisk()
  return tasks
}

function saveTasks(): void {
  const file = tasksFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(getTasks(), null, 2), 'utf-8')
}

function emit(): void {
  const snapshot = getTasks().map((t) => ({ ...t, log: [...t.log] }))
  for (const cb of listeners) cb(snapshot)
}

export function onTasksChanged(cb: (tasks: Task[]) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

function appendLog(task: Task, message: string): void {
  const time = new Date().toTimeString().slice(0, 8)
  // 错误信息可能带几十 KB 的浏览器调用日志，只留首行前 300 字，
  // 否则 tasks.json 会被撑爆、任务页渲染也会卡
  const firstLine = message.split('\n')[0] ?? ''
  const short = firstLine.length > 300 ? `${firstLine.slice(0, 300)}…` : firstLine
  task.log.push(`[${time}] ${short}`)
  if (task.log.length > 100) task.log = task.log.slice(-100)
  task.updatedAt = Date.now()
}

function setProgress(task: Task, progress: string): void {
  if (task.progress === progress) return
  task.progress = progress
  task.updatedAt = Date.now()
  saveTasks()
  emit()
}

/**
 * 失败留证据（v0.1.4）：在关浏览器之前，把当时的页面（截图 + HTML）
 * 存到 outputDir/debug/，url/title/证据路径写进任务日志。
 * 只在任务即将失败 / 需要人处理的分支调；这里只负责存证据，
 * 不改变失败原因、不重试、不动账号、不碰队列逻辑。
 */
async function captureEvidence(task: Task, page: Page | null): Promise<void> {
  await saveFailureEvidence({
    page,
    outputDir: loadSettings().outputDir,
    fileTag: task.id.slice(0, 8),
    log: (m) => appendLog(task, m)
  })
  saveTasks()
  emit()
}

/** 启动时调用：把上次退出时还在生成 / 等待手动处理的任务放回排队（不自动开浏览器） */
export function initTasks(): void {
  const list = getTasks()
  let changed = false
  for (const t of list) {
    if (t.status === 'generating' || t.status === 'needs-action') {
      const wasWaiting = t.status === 'needs-action'
      t.status = 'queued'
      t.progress = '排队中'
      appendLog(
        t,
        wasWaiting ? '应用上次退出时等待手动处理的任务已回到排队' : '应用上次退出时任务中断，已回到排队'
      )
      changed = true
    }
  }
  if (changed) saveTasks()
}

export function listTasks(): Task[] {
  return getTasks().map((t) => ({ ...t, log: [...t.log] }))
}

export function submitTask(
  platform: string,
  input: TaskInput
): { ok: boolean; task?: Task; error?: string } {
  if (platform !== 'doubao') {
    return { ok: false, error: '即梦是阶段 C，暂不支持' }
  }
  if (!input.prompt.trim()) {
    return { ok: false, error: '提示词不能为空' }
  }
  const task: Task = {
    id: randomUUID(),
    platform: 'doubao',
    prompt: input.prompt.trim(),
    model: input.model,
    durationSec: input.durationSec,
    ratio: input.ratio,
    status: 'queued',
    progress: '排队中',
    attempts: 0,
    maxAttempts: MAX_ATTEMPTS,
    log: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  appendLog(task, `已提交（${task.model}、${task.durationSec} 秒、${task.ratio}）`)
  getTasks().push(task)
  saveTasks()
  emit()
  kick()
  return { ok: true, task: { ...task, log: [...task.log] } }
}

export async function cancelTask(id: string): Promise<boolean> {
  const task = getTasks().find((t) => t.id === id)
  if (!task) return false
  if (task.status === 'needs-action') {
    // 等待手动处理时取消：关掉弹出来的窗口、释放被 park 的账号
    const ctx = needsActionContexts.get(id)
    if (ctx) {
      needsActionContexts.delete(id)
      await ctx.close().catch(() => undefined)
    }
    if (task.accountId) parkedAccounts.delete(task.accountId)
    task.status = 'cancelled'
    task.progress = '已取消'
    task.completedAt = Date.now()
    appendLog(task, '已取消（等待手动处理时）')
    saveTasks()
    emit()
    return true
  }
  if (task.status === 'queued') {
    task.status = 'cancelled'
    task.progress = '已取消'
    task.completedAt = Date.now()
    appendLog(task, '已取消（排队中）')
    saveTasks()
    emit()
    return true
  }
  if (task.status === 'generating') {
    const run = activeRuns.get(id)
    if (run) {
      run.cancelled = true
      void run.context?.close().catch(() => undefined)
    }
    return true
  }
  return false
}

/**
 * “继续”：用户已在弹出来的窗口里处理完（验证通过 / 重新登录），
 * 关掉那个窗口、释放账号，任务从提交重新跑一遍（不从中间断点续）。
 * 只对 'needs-action' 的任务有效。
 */
export async function resumeTask(id: string): Promise<boolean> {
  const task = getTasks().find((t) => t.id === id)
  if (!task || task.status !== 'needs-action') return false
  // 先关掉弹出来的窗口再排队：窗口还开着时配置目录被锁着，
  // 新开的无头浏览器打不开（Chrome 单例锁），必须等关窗完成。
  const ctx = needsActionContexts.get(id)
  if (ctx) {
    needsActionContexts.delete(id)
    await ctx.close().catch(() => undefined)
  }
  if (task.accountId) parkedAccounts.delete(task.accountId)
  task.status = 'queued'
  task.progress = '排队中'
  task.attempts = 0
  task.error = undefined
  task.failureReason = undefined
  task.completedAt = undefined
  appendLog(task, '已手动处理完，继续生成')
  saveTasks()
  emit()
  kick()
  return true
}

export function retryTask(id: string): boolean {
  const task = getTasks().find((t) => t.id === id)
  if (!task || (task.status !== 'failed' && task.status !== 'cancelled')) return false
  task.status = 'queued'
  task.progress = '排队中'
  task.attempts = 0
  task.error = undefined
  task.failureReason = undefined
  task.completedAt = undefined
  appendLog(task, '手动重试，已回到排队')
  saveTasks()
  emit()
  kick()
  return true
}

export function revealTaskOutput(id: string): boolean {
  const task = getTasks().find((t) => t.id === id)
  if (!task?.outputPath || !fs.existsSync(task.outputPath)) return false
  shell.showItemInFolder(task.outputPath)
  return true
}

/**
 * 有排队任务时启动执行循环（没到并发上限才起新的）。
 *
 * 注意：起循环前必须先确认“有排队任务且有可用账号”，不能只看 running：
 * runLoop 在没任务 / 没账号时会立刻返回、running 瞬间归零，
 * 如果 kick() 只按 running 循环判断，会原地空转把界面卡死
 *（2026-12-20 队列测试抓到的真 bug：没登录账号时提交任务会卡住）。
 */
export function kick(): void {
  const settings = loadSettings()
  const want = Math.max(1, Math.min(2, settings.concurrency))
  while (running < want) {
    if (!getTasks().some((t) => t.status === 'queued')) return
    if (!pickAccount(new Set())) {
      // 没账号分两种：一个正常账号都没有 → 提示去登录；
      // 有账号但都在忙 → 别动进度，等跑完的任务 kick() 时再领
      if (!hasOkDoubaoAccount()) {
        const task = getTasks().find((t) => t.status === 'queued')
        if (task) setProgress(task, '没有可用的豆包账号：请先在账号页登录一个豆包账号')
      }
      return
    }
    void runLoop()
  }
}

/**
 * 打开任务用的浏览器。v0.1.6 诊断改动：默认改回有窗口（headless: false）。
 * v0.1.5 默认无头后，豆包 3 次都跳地区封禁页（doubao-region-ban），
 * 而 v0.1.3 有窗口时页面能正常打开——先改回有窗口验证是不是无头
 * 被豆包的安全系统认出来了；证实之后，窗口怎么藏再想办法。
 * 需要人处理时仍由 escalateToHeaded() 以 headless: false 重开。
 * 启动超过时限就报错，别无限等。
 */
export async function launchBrowserContext(
  profileDir: string,
  executablePath: string,
  timeoutMs: number = LAUNCH_TIMEOUT_MS,
  headless: boolean = false
): Promise<BrowserContext> {
  let timedOut = false
  const launchPromise = chromium.launchPersistentContext(profileDir, {
    headless,
    executablePath,
    viewport: { width: 1280, height: 860 }
  })
  // 超时后才姗姗来迟的浏览器，直接关掉，别留一个没人管的窗口
  void launchPromise
    .then((ctx) => {
      if (timedOut) void ctx.close().catch(() => undefined)
    })
    .catch(() => undefined)
  return new Promise<BrowserContext>((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true
      reject(new Error('启动超时（60 秒）'))
    }, timeoutMs)
    launchPromise.then(
      (ctx) => {
        clearTimeout(timer)
        resolve(ctx)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}
function pickAccount(exclude: Set<string>): Account | null {
  const accounts = loadAccounts()
    .filter((a) => a.platform === 'doubao' && a.status === 'ok')
    .filter(
      (a) => !busyAccounts.has(a.id) && !parkedAccounts.has(a.id) && !exclude.has(a.id)
    )
    .sort((a, b) => a.createdAt - b.createdAt)
  if (accounts.length === 0) return null
  lastAccountIndex = (lastAccountIndex + 1) % accounts.length
  return accounts[lastAccountIndex] ?? null
}

/** 有没有状态正常的豆包账号（不管忙不忙） */
function hasOkDoubaoAccount(): boolean {
  return loadAccounts().some((a) => a.platform === 'doubao' && a.status === 'ok')
}

async function runLoop(): Promise<void> {
  running += 1
  try {
    for (;;) {
      const task = getTasks().find((t) => t.status === 'queued')
      if (!task) return
      // 没有可用账号就停下；等账号登录/释放后 kick() 会再起
      if (!pickAccount(new Set())) {
        if (!hasOkDoubaoAccount()) {
          setProgress(task, '没有可用的豆包账号：请先在账号页登录一个豆包账号')
        }
        return
      }
      // 间隔门：两次生成开始之间至少隔 intervalSec 秒
      const settings = loadSettings()
      const waitMs = nextStartAt - Date.now()
      if (waitMs > 0) {
        setProgress(task, `防风控间隔：${Math.ceil(waitMs / 1000)} 秒后开始`)
        await sleep(waitMs)
        continue // 睡醒后重新找任务（可能已被取消）
      }
      nextStartAt = Date.now() + settings.intervalSec * 1000
      await runOne(task)
    }
  } finally {
    running -= 1
  }
}

function finishFailed(task: Task, reason: TaskFailureReason, error: string): void {
  task.status = 'failed'
  task.failureReason = reason
  // 同 appendLog：错误正文只留首行前 500 字，界面上才放得下
  const firstLine = error.split('\n')[0] ?? ''
  task.error = firstLine.length > 500 ? `${firstLine.slice(0, 500)}…` : firstLine
  task.progress = `失败：${reasonLabel(reason)}`
  task.completedAt = Date.now()
  appendLog(task, `失败（${reasonLabel(reason)}）：${error}`)
  saveTasks()
  emit()
}

function finishCancelled(task: Task): void {
  task.status = 'cancelled'
  task.progress = '已取消'
  task.completedAt = Date.now()
  appendLog(task, '已取消（生成中）')
  saveTasks()
  emit()
}

async function runOne(task: Task): Promise<void> {
  task.status = 'generating'
  task.attempts += 1
  task.error = undefined
  task.failureReason = undefined
  setProgress(task, '正在准备浏览器…')
  appendLog(task, `第 ${task.attempts} 次尝试开始`)
  saveTasks()
  emit()

  const triedAccounts = new Set<string>()
  let lastError = ''
  let lastReason: TaskFailureReason = 'unknown'

  // 额度用完就换下一个账号（同一次尝试内换，不额外消耗重试次数）
  while (true) {
    const account = pickAccount(triedAccounts)
    if (!account) {
      if (hasOkDoubaoAccount()) {
        // 账号都在忙（被别的任务占着），不是没号：回排队等空闲，不算失败
        task.status = 'queued'
        setProgress(task, '等待豆包账号空闲…')
        appendLog(task, '豆包账号都在忙，已回排队等空闲')
        saveTasks()
        emit()
      } else {
        finishFailed(task, 'quota-exhausted', '没有可用的豆包账号了（都掉线或额度用完）')
      }
      return
    }
    triedAccounts.add(account.id)
    task.accountId = account.id
    task.accountName = account.name
    busyAccounts.add(account.id)
    // 注意：不要用 try/finally 包这个赋值——TS 在 try/finally 后
    // 不保留 outcome 的收窄，改用 try/catch 两边都赋值。
    let outcome: RunOutcome
    try {
      outcome = await runWithAccount(task, account)
    } catch (e) {
      outcome = { ok: false, cancelled: false, reason: 'unknown', error: errMsg(e) }
    }
    busyAccounts.delete(account.id)
    if (outcome.ok) return // 已完成
    if (outcome.cancelled) {
      finishCancelled(task)
      return
    }
    if (!outcome.ok && outcome.needsAction) {
      // 已弹窗口等用户处理：不重试、不判失败、不动账号状态
      return
    }
    lastError = outcome.error
    lastReason = outcome.reason
    if (outcome.reason === 'quota-exhausted') {
      updateAccountStatus(account.id, 'quota')
      appendLog(task, `账号 ${account.name} 额度用完，换下一个账号`)
      saveTasks()
      emit()
      continue
    }
    if (outcome.reason === 'offline') {
      updateAccountStatus(account.id, 'offline')
    }
    break // 其它失败走重试逻辑
  }

  if (RETRYABLE.includes(lastReason) && task.attempts < task.maxAttempts) {
    task.status = 'queued'
    setProgress(task, `第 ${task.attempts} 次失败（${reasonLabel(lastReason)}），自动重试`)
    appendLog(task, `失败：${lastError}；自动重试（${task.attempts}/${task.maxAttempts}）`)
    saveTasks()
    emit()
  } else {
    finishFailed(task, lastReason, lastError)
  }
  kick()
}

/**
 * 需要人处理时：关掉无头浏览器，用同一个配置目录重开一个看得见的窗口，
 * 打开豆包聊天页并带到前台，任务标成 'needs-action' 等用户点“继续”。
 * run.context 会被置空，防止 runWithAccount 的 finally 把刚弹出来的窗口关掉。
 * 有头窗口打不开也不判失败：任务留在 'needs-action'，用户点“继续”重试。
 */
async function escalateToHeaded(
  task: Task,
  account: Account,
  executablePath: string,
  run: { context: BrowserContext | null; cancelled: boolean },
  reason: 'captcha' | 'offline'
): Promise<void> {
  const headless = run.context
  // 先留证据：关掉无头浏览器之前，把当时的页面存下来（验证码长什么样、
  // 是不是掉线了，靠这份证据才看得出来；不然只剩一句“需要手动处理”）
  await captureEvidence(task, headless?.pages()[0] ?? null)
  run.context = null
  await headless?.close().catch(() => undefined)

  let headed: BrowserContext | null = null
  try {
    headed = await launchBrowserContext(
      account.profileDir,
      executablePath,
      LAUNCH_TIMEOUT_MS,
      false
    )
    const page = headed.pages()[0] ?? (await headed.newPage())
    await page
      .goto(DOUBAO_CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
      .catch(() => undefined)
    // v0.1.3 的教训：窗口开了但没带到前台，用户一次都没看到。
    // 这里一定要把页面带到前台，否则又藏在软件窗口后面。
    await page.bringToFront().catch(() => undefined)
  } catch (e) {
    await headed?.close().catch(() => undefined)
    const why = (errMsg(e).split('\n')[0] ?? '').slice(0, 200)
    task.status = 'needs-action'
    task.progress =
      reason === 'captcha'
        ? `豆包弹了验证，但浏览器窗口打不开（${why}），请点“继续”重试`
        : `豆包掉线了，但浏览器窗口打不开（${why}），请点“继续”重试`
    appendLog(task, `需要手动处理，但弹不出浏览器窗口：${errMsg(e)}`)
    saveTasks()
    emit()
    return
  }

  // 窗口还开着，配置目录被锁着：这个账号先 park 住，别的任务不要抢
  needsActionContexts.set(task.id, headed)
  parkedAccounts.add(account.id)
  task.status = 'needs-action'
  task.progress =
    reason === 'captcha'
      ? '豆包弹了验证：已打开浏览器窗口，请在窗口里完成验证，然后点“继续”'
      : '豆包掉线了：已打开浏览器窗口，请在窗口里重新登录，然后点“继续”'
  appendLog(
    task,
    reason === 'captcha'
      ? '检测到验证，已弹出浏览器窗口等手动处理'
      : '登录态掉了，已弹出浏览器窗口等重新登录'
  )
  saveTasks()
  emit()
}

/** 用一个账号跑一次提交 + 轮询 + 下载；返回成功 / 失败 / 取消 */
async function runWithAccount(task: Task, account: Account): Promise<RunOutcome> {
  const run = { context: null as BrowserContext | null, cancelled: false }
  activeRuns.set(task.id, run)
  try {
    const executablePath = await ensureBrowser(() => undefined)
    let context: BrowserContext
    try {
      context = await launchBrowserContext(account.profileDir, executablePath)
    } catch (e) {
      return { ok: false, cancelled: false, reason: 'unknown', error: `打不开浏览器：${errMsg(e)}` }
    }
    run.context = context
    const page = context.pages()[0] ?? (await context.newPage())
    const driver = getDriver('doubao')
    if (!driver) {
      return { ok: false, cancelled: false, reason: 'unknown', error: '找不到豆包驱动' }
    }
    const session: DriverSession = {
      account,
      context,
      page,
      log: (m) => {
        appendLog(task, m)
        saveTasks()
        emit()
      }
    }
    setProgress(task, '正在打开豆包…')
    try {
      await driver.submit(session, {
        prompt: task.prompt,
        model: task.model,
        durationSec: task.durationSec,
        ratio: task.ratio
      })
    } catch (e) {
      const m = errMsg(e)
      if (m.includes('OFFLINE')) {
        // 提交时就掉了：弹窗口让用户重新登录，等点“继续”（不是失败，不重试）
        // 证据在 escalateToHeaded 里关无头浏览器之前留，不在这里重复留
        await escalateToHeaded(task, account, executablePath, run, 'offline')
        return { ok: false, cancelled: false, reason: 'offline', error: m, needsAction: true }
      }
      // 提交失败先留证据：页面当时是什么样（验证弹窗？掉线？结构变了？）
      // 证据里有截图和 HTML，下次改选择器不用再猜
      await captureEvidence(task, page)
      if (m.includes('QUOTA_EXHAUSTED')) {
        return { ok: false, cancelled: false, reason: 'quota-exhausted', error: m }
      }
      return { ok: false, cancelled: false, reason: 'unknown', error: m }
    }

    const startedAt = Date.now()
    let videoUrl: string | undefined
    while (Date.now() - startedAt < GENERATION_TIMEOUT_MS) {
      if (run.cancelled) return { ok: false, cancelled: true, reason: 'unknown', error: '已取消' }
      let res: DriverProgress
      try {
        res = await driver.poll(session)
      } catch (e) {
        await captureEvidence(task, page)
        return { ok: false, cancelled: run.cancelled, reason: 'unknown', error: errMsg(e) }
      }
      setProgress(task, res.detail)
      if (res.status === 'needs-human') {
        // 验证码 / 掉线：停下自动流程，弹窗口给用户处理，不要空转到 25 分钟超时
        const reason = res.humanReason ?? 'captcha'
        await escalateToHeaded(task, account, executablePath, run, reason)
        return {
          ok: false,
          cancelled: false,
          reason,
          error: res.detail,
          needsAction: true
        }
      }
      if (res.status === 'completed' && res.videoUrl) {
        videoUrl = res.videoUrl
        break
      }
      if (res.status === 'failed') {
        await captureEvidence(task, page)
        return {
          ok: false,
          cancelled: false,
          reason: res.failureReason ?? 'unknown',
          error: res.error ?? res.detail
        }
      }
      await sleep(POLL_INTERVAL_MS)
    }
    if (run.cancelled) return { ok: false, cancelled: true, reason: 'unknown', error: '已取消' }
    if (!videoUrl) {
      await captureEvidence(task, page)
      return { ok: false, cancelled: false, reason: 'timeout', error: '生成超时（25 分钟未完成）' }
    }

    setProgress(task, '正在保存视频…')
    const dest = outputFilePath(task)
    try {
      await driver.download(session, videoUrl, dest)
    } catch (e) {
      return { ok: false, cancelled: false, reason: 'unknown', error: `保存视频失败：${errMsg(e)}` }
    }
    task.status = 'completed'
    task.outputPath = dest
    task.progress = '已完成'
    task.completedAt = Date.now()
    appendLog(task, `已保存到 ${dest}`)
    saveTasks()
    emit()
    return { ok: true }
  } finally {
    activeRuns.delete(task.id)
    if (run.context) await run.context.close().catch(() => undefined)
  }
}

/** 输出文件名：任务 id 前 8 位 + 本地时间，不会覆盖 */
function outputFilePath(task: Task): string {
  const settings = loadSettings()
  fs.mkdirSync(settings.outputDir, { recursive: true })
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return path.join(settings.outputDir, `${task.id.slice(0, 8)}_${stamp}.mp4`)
}
