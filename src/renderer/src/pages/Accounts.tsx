import { useCallback, useEffect, useState } from 'react'
import type { Account, AccountStatus, BrowserStatus, PlatformId } from '../../../shared/types'

const PLATFORM_NAMES: Record<PlatformId, string> = {
  doubao: '豆包',
  jimeng: '即梦国内版'
}

const STATUS_LABEL: Record<AccountStatus, string> = {
  unverified: '未验证',
  ok: '正常',
  offline: '已掉线',
  quota: '额度用完'
}

function statusClass(s: AccountStatus): string {
  if (s === 'ok') return 'badge ok'
  if (s === 'offline') return 'badge offline'
  if (s === 'quota') return 'badge quota'
  return 'badge'
}

export default function AccountsPage(): React.JSX.Element {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [platform, setPlatform] = useState<PlatformId>('doubao')
  const [name, setName] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [browser, setBrowser] = useState<BrowserStatus>({ state: 'missing' })
  const [browserProgress, setBrowserProgress] = useState(0)

  const refresh = useCallback(async () => {
    const list = await window.api.accounts.list()
    setAccounts(list)
  }, [])

  const refreshBrowser = useCallback(async () => {
    const s = await window.api.browser.status()
    setBrowser(s)
  }, [])

  useEffect(() => {
    refresh().catch((e: unknown) => setError(String(e)))
    refreshBrowser().catch(() => undefined)
    const offLogin = window.api.onLoginEvent((e) => {
      if (e.event === 'logged-in') {
        setMessage('登录成功，已保存。')
        setBusyId(null)
      } else if (e.event === 'closed') {
        setBusyId(null)
      } else if (e.event === 'failed') {
        setError(e.message ?? '登录窗口出错')
        setBusyId(null)
      }
      refresh().catch(() => undefined)
    })
    const offProgress = window.api.onBrowserProgress((pct) => {
      setBrowserProgress(pct)
      setBrowser((b) => ({ ...b, state: 'downloading', progress: pct }))
    })
    return () => {
      offLogin()
      offProgress()
    }
  }, [refresh, refreshBrowser])

  const addAccount = async (): Promise<void> => {
    setError('')
    setMessage('')
    const acc = await window.api.accounts.add(platform, name.trim())
    setName('')
    setAccounts((prev) => [...prev, acc])
    setMessage(`已添加账号“${acc.name}”，点“打开登录窗口”扫码登录。`)
  }

  const openLogin = async (id: string): Promise<void> => {
    setError('')
    setMessage('')
    setBusyId(id)
    setMessage('正在准备浏览器，登录窗口马上弹出…')
    const res = await window.api.accounts.openLogin(id)
    if (!res.ok) {
      setError(res.error ?? '打开登录窗口失败')
      setBusyId(null)
      return
    }
    setMessage('请在弹出的浏览器窗口中扫码登录。登录成功后软件会自动保存；也可以点“我已登录完成”让软件再验一次。')
  }

  const confirmLogin = async (id: string): Promise<void> => {
    setError('')
    const res = await window.api.accounts.confirmLogin(id)
    if (res.ok) {
      setMessage('验证通过：账号已登录。')
      setBusyId(null)
      await refresh()
    } else {
      setError(res.error ?? '还没检测到登录状态，请先在浏览器窗口里完成登录。')
    }
  }

  const removeAccount = async (id: string, accName: string): Promise<void> => {
    if (!window.confirm(`确定删除账号“${accName}”吗？它的浏览器配置目录也会一起删掉。`)) return
    await window.api.accounts.remove(id)
    await refresh()
  }

  const installBrowser = async (): Promise<void> => {
    setError('')
    setBrowserProgress(0)
    setBrowser({ state: 'downloading', progress: 0 })
    const res = await window.api.browser.install()
    if (!res.ok) {
      setError(res.error ?? '浏览器下载失败')
      setBrowser({ state: 'error', error: res.error })
      return
    }
    await refreshBrowser()
    setMessage('浏览器下载完成。')
  }

  return (
    <div>
      <h2>账号</h2>
      <p className="sub">每个账号用独立的浏览器配置目录保存登录状态，互不影响。登录信息只存在本机，不上传。</p>

      {browser.state !== 'ready' && (
        <div className="card">
          <div className="row">
            <strong>浏览器还没装好</strong>
            <span className="muted">
              {browser.state === 'missing' && '生成和登录都要用到浏览器，第一次使用需要下载一次（约 170MB，存在本机）。'}
              {browser.state === 'error' && `上次下载失败：${browser.error ?? ''}`}
            </span>
          </div>
          {browser.state === 'downloading' ? (
            <div style={{ marginTop: 10 }}>
              <div className="progress">
                <div style={{ width: `${browserProgress}%` }} />
              </div>
              <div className="muted" style={{ marginTop: 6 }}>正在下载浏览器… {browserProgress}%</div>
            </div>
          ) : (
            <div style={{ marginTop: 10 }}>
              <button className="primary" onClick={installBrowser}>下载浏览器</button>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="field">
          <label>平台</label>
          <select value={platform} onChange={(e) => setPlatform(e.target.value as PlatformId)}>
            <option value="doubao">豆包</option>
            <option value="jimeng">即梦国内版</option>
          </select>
        </div>
        <div className="field">
          <label>账号名字（自己起一个，方便区分）</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="比如：豆包-主号"
          />
        </div>
        <button className="primary" onClick={addAccount}>添加账号</button>
      </div>

      {message && <div className="notice">{message}</div>}
      {error && <div className="notice error">{error}</div>}

      {accounts.length === 0 && <p className="muted">还没有账号，先加一个。</p>}
      {accounts.map((acc) => (
        <div className="card account" key={acc.id}>
          <div className="info">
            <div className="name">{acc.name}</div>
            <div className="meta">
              {PLATFORM_NAMES[acc.platform]} · {acc.profileDir}
            </div>
          </div>
          <span className={statusClass(acc.status)}>{STATUS_LABEL[acc.status]}</span>
          <button onClick={() => openLogin(acc.id)} disabled={busyId === acc.id}>
            打开登录窗口
          </button>
          {busyId === acc.id && (
            <button className="primary" onClick={() => confirmLogin(acc.id)}>
              我已登录完成
            </button>
          )}
          <button className="danger" onClick={() => removeAccount(acc.id, acc.name)}>
            删除
          </button>
        </div>
      ))}
    </div>
  )
}
