import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'
import type { BrowserStatus } from '../shared/types'

/**
 * 浏览器（Playwright Chromium）管理。
 *
 * 安装包不内置浏览器，省体积。首次使用时在这里按需下载到用户本机
 *（默认位置 ~/.cache/ms-playwright，和开发时 npx playwright install 装的位置一致）。
 * 下载过程有进度回调，界面上会显示，不要静默失败。
 */

/** 已装好的浏览器可执行文件路径；没装返回 null。 */
export function installedExecutablePath(): string | null {
  try {
    const exe = chromium.executablePath()
    return fs.existsSync(exe) ? exe : null
  } catch {
    return null
  }
}

export async function getBrowserStatus(): Promise<BrowserStatus> {
  const exe = installedExecutablePath()
  if (exe) return { state: 'ready', executablePath: exe }
  return { state: 'missing' }
}

function playwrightCliPath(): string {
  // playwright 包自带的 CLI（node_modules/playwright/cli.js）。
  // 注意：不能用 require.resolve('playwright/cli.js')，这个子路径不在它的 exports 里；
  // 用 package.json 定位包目录再拼 cli.js。
  // 打包后它在 asar 里被解包出来（见 electron-builder.yml 的 asarUnpack），
  // 用 Electron 当 node 来跑它（ELECTRON_RUN_AS_NODE=1）。
  const require = createRequire(__filename)
  const pkgJsonPath = require.resolve('playwright/package.json')
  return path.join(path.dirname(pkgJsonPath), 'cli.js')
}

/**
 * 下载 Chromium。onProgress 收到 0-100 的进度。
 * 失败时抛出 Error，附上安装器最后几行输出，方便界面上显示原因。
 */
export function installChromium(onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cli = playwrightCliPath()
    const child: ChildProcess = spawn(process.execPath, [cli, 'install', 'chromium'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let lastLines: string[] = []
    let best = 0
    const feed = (chunk: Buffer): void => {
      const text = chunk.toString('utf-8')
      lastLines.push(...text.split(/\r?\n/).filter(Boolean))
      if (lastLines.length > 20) lastLines = lastLines.slice(-20)
      // 安装器输出里有 “45% of 167.5 MiB” 这种进度，取出现过的最大值。
      for (const m of text.matchAll(/(\d{1,3})%/g)) {
        const n = Number(m[1])
        if (n > best && n <= 100) best = n
      }
      onProgress(best)
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('error', (err) => reject(new Error(`启动浏览器安装失败：${err.message}`)))
    child.on('close', (code) => {
      if (code === 0 && installedExecutablePath()) {
        onProgress(100)
        resolve()
      } else {
        reject(
          new Error(
            `浏览器下载失败（退出码 ${String(code)}）。最后输出：${lastLines.slice(-5).join(' | ') || '无输出'}`
          )
        )
      }
    })
  })
}

/** 确保浏览器可用：已装直接返回路径，没装就下载。 */
export async function ensureBrowser(onProgress: (pct: number) => void): Promise<string> {
  const exe = installedExecutablePath()
  if (exe) return exe
  await installChromium(onProgress)
  const after = installedExecutablePath()
  if (!after) throw new Error('浏览器下载完成了，但找不到可执行文件')
  return after
}

/** 浏览器下载默认位置，供界面提示用。 */
export function browserCacheDir(): string {
  return (
    process.env['PLAYWRIGHT_BROWSERS_PATH'] ||
    path.join(os.homedir(), '.cache', 'ms-playwright')
  )
}
