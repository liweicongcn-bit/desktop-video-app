import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'

/**
 * 失败留证据（v0.1.4，未发版）。
 *
 * 任务失败 / 需要人处理时，在关浏览器之前把当时的页面存下来，
 * 否则只剩一句报错、看不出页面当时到底是什么样（验证弹窗？
 * 掉线要重新登录？还是页面结构变了）。2026-12-20 用户实测
 * v0.1.3 首条真生成 3 次全失败，日志只写“找不到输入框”、
 * “没找到技能按钮”，页面当时是什么样完全没留下，只能靠猜。
 *
 * 证据存在 outputDir/debug/ 下（和生成的视频分开放），
 * 文件名带任务 id 前 8 位 + 时间；page.url() / title / 证据文件
 * 的绝对路径写进任务日志，用户在任务页展开日志就能看到路径。
 *
 * 绝不抛错：截图或存 HTML 失败时只记一笔日志，绝不能盖掉
 * 原来的失败原因；page 已关或拿不到时直接返回。
 */
export async function saveFailureEvidence(opts: {
  page: Page | null | undefined
  outputDir: string
  /** 任务 id 前 8 位，用来拼文件名 */
  fileTag: string
  /** 写进任务日志（调用方负责落盘） */
  log: (message: string) => void
}): Promise<void> {
  const { page, outputDir, fileTag, log } = opts
  if (!page) return
  try {
    if (page.isClosed()) return
  } catch {
    return
  }
  try {
    const dir = path.join(outputDir, 'debug')
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
      `-${String(now.getMilliseconds()).padStart(3, '0')}`
    const base = `${fileTag}_${stamp}`
    const pngPath = path.join(dir, `${base}.png`)
    const htmlPath = path.join(dir, `${base}.html`)

    let url = ''
    let title = ''
    try {
      url = page.url()
    } catch {
      // 拿不到就空着
    }
    try {
      title = await page.title()
    } catch {
      // 拿不到就空着
    }
    log(`失败时页面：${url || '(未知地址)'}${title ? `（${title}）` : ''}`)

    try {
      await page.screenshot({ path: pngPath })
      log(`失败截图已存：${pngPath}`)
    } catch (e) {
      log(`失败截图没存下来：${e instanceof Error ? e.message : String(e)}`)
    }
    try {
      const html = await page.content()
      fs.writeFileSync(htmlPath, html, 'utf-8')
      log(`失败页面 HTML 已存：${htmlPath}`)
    } catch (e) {
      log(`失败页面 HTML 没存下来：${e instanceof Error ? e.message : String(e)}`)
    }
  } catch (e) {
    // 留证据本身绝不能抛错
    log(`留证据时出错（不影响失败判定）：${e instanceof Error ? e.message : String(e)}`)
  }
}
