import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { Settings } from '../shared/types'
import { PRODUCT_NAME } from '../shared/product'

// 路径不要在模块顶层算死，要在函数里现算——主进程启动时先
// app.setName(PRODUCT_NAME) 定死应用名，之后 getPath('userData') 才稳定。
function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

export function defaultSettings(): Settings {
  return {
    // 默认保存到系统“视频”文件夹下的产品目录，用户可以在设置页改。
    outputDir: path.join(app.getPath('videos'), PRODUCT_NAME),
    // 两次生成之间的间隔（秒），防风控。阶段 A 只是保存这个值。
    intervalSec: 45,
    // 同时开的浏览器数，最多 2。
    concurrency: 2
  }
}

export function loadSettings(): Settings {
  try {
    const raw = fs.readFileSync(settingsFile(), 'utf-8')
    return { ...defaultSettings(), ...(JSON.parse(raw) as Partial<Settings>) }
  } catch {
    return defaultSettings()
  }
}

export function saveSettings(next: Partial<Settings>): Settings {
  const merged: Settings = { ...loadSettings(), ...next }
  // 并发数不允许超过 2，这是产品定死的上限。
  merged.concurrency = Math.max(1, Math.min(2, Math.round(merged.concurrency) || 2))
  merged.intervalSec = Math.max(0, Math.round(merged.intervalSec) || 0)
  const file = settingsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(merged, null, 2), 'utf-8')
  return merged
}
