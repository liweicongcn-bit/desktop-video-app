import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium, type BrowserContext } from 'playwright'
import type { Account, AccountStatus, PlatformId } from '../shared/types'
import { PLATFORMS, type PlatformConfig } from './platforms'
import { ensureBrowser } from './browser'

/**
 * 账号模块（阶段 A 的核心）。
 *
 * - 每个账号一个独立的浏览器配置目录，放在 Electron 的 userData 下。
 * - 登录状态存在浏览器配置目录里，不存任何密码。
 * - 首次登录弹一个看得见的浏览器窗口，用户自己扫码登录；软件轮询检测，
 *   检测到登录成功就自动保存；也提供“我已登录完成”按钮作兜底。
 *
 * 注意：路径不要在模块顶层算死，要在函数里现算——主进程启动时先
 * app.setName(PRODUCT_NAME) 定死应用名，之后 getPath('userData') 才稳定。
 */

function accountsFile(): string {
  return path.join(app.getPath('userData'), 'accounts.json')
}

export type LoginEventHandler = (event: {
  accountId: string
  event: 'opened' | 'logged-in' | 'closed' | 'failed'
  message?: string
}) => void

/** 正在打开的登录窗口（账号 id → 浏览器上下文）。 */
const loginContexts = new Map<string, BrowserContext>()
/** 登录轮询定时器。 */
const loginTimers = new Map<string, NodeJS.Timeout>()

export function profileDirFor(accountId: string, platform: PlatformId): string {
  return path.join(app.getPath('userData'), 'profiles', platform, accountId)
}

export function loadAccounts(): Account[] {
  try {
    const raw = fs.readFileSync(accountsFile(), 'utf-8')
    const list = JSON.parse(raw) as Account[]
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function saveAccounts(list: Account[]): void {
  const file = accountsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf-8')
}

export function addAccount(platform: PlatformId, name: string): Account {
  const list = loadAccounts()
  const account: Account = {
    id: randomUUID(),
    platform,
    name: name.trim() || `${PLATFORMS[platform].name}-${list.length + 1}`,
    profileDir: '',
    status: 'unverified',
    createdAt: Date.now()
  }
  account.profileDir = profileDirFor(account.id, platform)
  fs.mkdirSync(account.profileDir, { recursive: true })
  list.push(account)
  saveAccounts(list)
  return account
}

export function removeAccount(id: string): boolean {
  const list = loadAccounts()
  const idx = list.findIndex((a) => a.id === id)
  if (idx === -1) return false
  const [removed] = list.splice(idx, 1)
  saveAccounts(list)
  void closeLoginWindow(id).catch(() => undefined)
  if (removed) {
    // 配置目录一起删掉，登录状态也随之清除。
    fs.rmSync(removed.profileDir, { recursive: true, force: true })
  }
  return true
}

export function updateAccountStatus(id: string, status: AccountStatus): void {
  const list = loadAccounts()
  const acc = list.find((a) => a.id === id)
  if (!acc) return
  acc.status = status
  acc.lastCheckedAt = Date.now()
  saveAccounts(list)
}

/**
 * 检查一个浏览器上下文是否已登录。
 * 打分制（单一信号都不可靠）：
 *   session cookie 存在 +2，页面出现已登录才有的元素 +2，
 *   页面还显示“登录”按钮 -3；总分 >= 2 视为已登录。
 * 不做任何页面跳转，不打断用户正在进行的登录操作。
 */
export async function isLoggedIn(
  context: BrowserContext,
  platform: PlatformConfig
): Promise<boolean> {
  let score = 0
  // 1) session cookie 是最强的信号。
  const cookies = await context.cookies().catch(() => [])
  if (
    platform.sessionCookies.some((name) =>
      cookies.some((c) => c.name === name && c.value.length > 0)
    )
  ) {
    score += 2
  }
  // 2) 页面元素辅助判断。
  for (const page of context.pages()) {
    for (const sel of platform.loggedInSelectors) {
      const visible = await page
        .locator(sel)
        .first()
        .isVisible()
        .catch(() => false)
      if (visible) score += 2
    }
    // 3) 还显示“登录”按钮，说明没登上（匿名会话也可能带 session cookie）。
    for (const sel of platform.loggedOutSelectors) {
      const visible = await page
        .locator(sel)
        .first()
        .isVisible()
        .catch(() => false)
      if (visible) score -= 3
    }
  }
  return score >= 2
}

function stopLoginWatch(accountId: string): void {
  const timer = loginTimers.get(accountId)
  if (timer) {
    clearInterval(timer)
    loginTimers.delete(accountId)
  }
}

async function finishLogin(
  accountId: string,
  emit: LoginEventHandler,
  ok: boolean,
  message?: string
): Promise<void> {
  stopLoginWatch(accountId)
  const context = loginContexts.get(accountId)
  if (context) {
    loginContexts.delete(accountId)
    await context.close().catch(() => undefined)
  }
  if (ok) {
    updateAccountStatus(accountId, 'ok')
    emit({ accountId, event: 'logged-in' })
  } else {
    emit({ accountId, event: 'closed', message })
  }
}

/**
 * 打开登录窗口：看得见的浏览器 + 这个账号专用的配置目录。
 * 用户在窗口里自己扫码登录；软件每 2 秒检测一次，检测到登录成功自动保存并关窗。
 * 用户自己关掉窗口时也会再验一次：已登录就保存，没登录就保持“未验证”。
 */
export async function openLoginWindow(
  accountId: string,
  emit: LoginEventHandler,
  onBrowserProgress: (pct: number) => void
): Promise<{ ok: boolean; error?: string }> {
  const list = loadAccounts()
  const account = list.find((a) => a.id === accountId)
  if (!account) return { ok: false, error: '找不到这个账号' }
  const platform = PLATFORMS[account.platform]

  // 已有登录窗口开着就直接复用，不再开第二个。
  if (loginContexts.has(accountId)) {
    return { ok: true }
  }

  let executablePath: string
  try {
    executablePath = await ensureBrowser(onBrowserProgress)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '浏览器准备失败' }
  }

  let context: BrowserContext
  try {
    context = await chromium.launchPersistentContext(account.profileDir, {
      headless: false,
      executablePath,
      viewport: { width: 1280, height: 860 }
    })
  } catch (e) {
    return {
      ok: false,
      error: `打不开浏览器窗口：${e instanceof Error ? e.message : String(e)}`
    }
  }
  loginContexts.set(accountId, context)

  const page = context.pages()[0] ?? (await context.newPage())
  try {
    await page.goto(platform.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
  } catch (e) {
    await finishLogin(accountId, emit, false, `登录页打不开：${e instanceof Error ? e.message : String(e)}`)
    return { ok: false, error: '登录页打不开，请检查网络后重试' }
  }
  emit({ accountId, event: 'opened' })

  // 轮询检测登录成功。
  const timer = setInterval(() => {
    void (async () => {
      const loggedIn = await isLoggedIn(context, platform).catch(() => false)
      if (loggedIn) {
        await finishLogin(accountId, emit, true)
      }
    })()
  }, 2000)
  loginTimers.set(accountId, timer)

  // 用户自己关掉窗口：再验一次，登录了就保存。
  context.on('close', () => {
    void (async () => {
      if (!loginContexts.has(accountId)) return // 已经走 finishLogin 关掉的
      const loggedIn = await isLoggedIn(context, platform).catch(() => false)
      await finishLogin(accountId, emit, loggedIn, loggedIn ? undefined : '登录窗口已关闭，未检测到登录状态')
    })()
  })

  return { ok: true }
}

export async function closeLoginWindow(accountId: string): Promise<void> {
  stopLoginWatch(accountId)
  const context = loginContexts.get(accountId)
  if (context) {
    loginContexts.delete(accountId)
    await context.close().catch(() => undefined)
  }
}

/**
 * “我已登录完成”按钮的兜底验证：再验一次会话是否真的有效。
 * 登录窗口还开着就直接验它；关掉了就用同一个配置目录临时开一个无头浏览器验一次。
 */
export async function confirmLogin(
  accountId: string,
  onBrowserProgress: (pct: number) => void
): Promise<{ ok: boolean; error?: string }> {
  const list = loadAccounts()
  const account = list.find((a) => a.id === accountId)
  if (!account) return { ok: false, error: '找不到这个账号' }
  const platform = PLATFORMS[account.platform]

  const open = loginContexts.get(accountId)
  if (open) {
    const loggedIn = await isLoggedIn(open, platform).catch(() => false)
    if (loggedIn) {
      await finishLogin(accountId, () => undefined, true)
      return { ok: true }
    }
    return { ok: false, error: '还没检测到登录状态，请先在浏览器窗口里完成登录。' }
  }

  let executablePath: string
  try {
    executablePath = await ensureBrowser(onBrowserProgress)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '浏览器准备失败' }
  }

  let context: BrowserContext | null = null
  try {
    context = await chromium.launchPersistentContext(account.profileDir, {
      headless: true,
      executablePath
    })
    // 临时打开平台首页验一次登录态（只读，不提交任何东西）。
    const page = context.pages()[0] ?? (await context.newPage())
    await page
      .goto(platform.loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
      .catch(() => undefined)
    const loggedIn = await isLoggedIn(context, platform)
    if (loggedIn) {
      updateAccountStatus(accountId, 'ok')
      return { ok: true }
    }
    return { ok: false, error: '还没检测到登录状态，请打开登录窗口完成登录。' }
  } catch (e) {
    return { ok: false, error: `验证失败：${e instanceof Error ? e.message : String(e)}` }
  } finally {
    await context?.close().catch(() => undefined)
  }
}
