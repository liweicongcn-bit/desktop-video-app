import { useEffect, useState } from 'react'
import type { Settings, UpdateStatus } from '../../../shared/types'

export default function SettingsPage(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [update, setUpdate] = useState<UpdateStatus>({ state: 'idle' })
  const [message, setMessage] = useState('')

  useEffect(() => {
    window.api.settings.get().then(setSettings).catch(() => undefined)
    const off = window.api.onUpdaterStatus((s) => setUpdate(s))
    return off
  }, [])

  const patch = async (p: Partial<Settings>): Promise<void> => {
    const next = await window.api.settings.set(p)
    setSettings(next)
  }

  const chooseDir = async (): Promise<void> => {
    const dir = await window.api.settings.chooseOutputDir()
    if (dir) {
      await patch({ outputDir: dir })
      setMessage('输出文件夹已更新。')
    }
  }

  const checkUpdate = async (): Promise<void> => {
    setUpdate({ state: 'checking' })
    const res = await window.api.updater.check()
    setUpdate(res)
  }

  const updateText = (): string => {
    switch (update.state) {
      case 'idle':
        return '还没检查过。'
      case 'checking':
        return '正在检查更新…'
      case 'available':
        return `发现新版本 ${update.version ?? ''}，正在后台下载，下载好后下次启动时安装。`
      case 'up-to-date':
        return '已经是最新版本。'
      case 'downloaded':
        return '新版本已下载好，重启软件后安装。'
      case 'error':
        return `检查更新失败：${update.error ?? '未知错误'}`
      default:
        return ''
    }
  }

  if (!settings) return <p className="muted">正在加载设置…</p>

  return (
    <div>
      <h2>设置</h2>
      <p className="sub">账号、视频、设置都只存在本机，不上传到任何地方。</p>

      {message && <div className="notice">{message}</div>}

      <div className="card">
        <div className="field">
          <label>视频保存文件夹</label>
          <div className="row">
            <input value={settings.outputDir} readOnly style={{ flex: 1 }} />
            <button onClick={chooseDir}>选择文件夹</button>
          </div>
        </div>
        <div className="field">
          <label>生成间隔（秒）：两次生成之间至少隔这么久，防风控</label>
          <input
            type="number"
            min={0}
            value={settings.intervalSec}
            onChange={(e) => patch({ intervalSec: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label>同时开的浏览器数（最多 2）</label>
          <input
            type="number"
            min={1}
            max={2}
            value={settings.concurrency}
            onChange={(e) => patch({ concurrency: Number(e.target.value) })}
          />
        </div>
      </div>

      <div className="card">
        <div className="field">
          <label>软件更新</label>
          <div className="row">
            <button onClick={checkUpdate} disabled={update.state === 'checking'}>
              检查更新
            </button>
            <span className="muted">{updateText()}</span>
          </div>
          <p className="muted">
            更新源是 GitHub Releases。开发版（没打包）下检查更新不可用，打包好的版本才能真正更新。
          </p>
        </div>
      </div>
    </div>
  )
}
