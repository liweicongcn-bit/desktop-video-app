import { useCallback, useEffect, useState } from 'react'
import type { Account, Task, TaskFailureReason, TaskStatus } from '../../../shared/types'

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: '排队中',
  generating: '生成中',
  'needs-action': '需要处理',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

const REASON_LABEL: Record<TaskFailureReason, string> = {
  'skill-not-engaged': '技能没接通',
  'content-rejected': '内容审核拒绝',
  'quota-exhausted': '额度用完',
  timeout: '超时',
  offline: '已掉线',
  captcha: '需要手动验证',
  unknown: '未知原因'
}

function statusClass(s: TaskStatus): string {
  if (s === 'completed') return 'badge ok'
  if (s === 'failed') return 'badge offline'
  if (s === 'generating' || s === 'needs-action') return 'badge quota'
  return 'badge'
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString()
}

export default function TasksPage(): React.JSX.Element {
  const [prompt, setPrompt] = useState('')
  const [model, setModel] = useState('doubao-seedance-mini')
  const [duration, setDuration] = useState('5')
  const [ratio, setRatio] = useState('16:9')
  const [tasks, setTasks] = useState<Task[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const doubaoAccounts = accounts.filter((a) => a.platform === 'doubao')
  const readyAccounts = doubaoAccounts.filter((a) => a.status === 'ok')
  const canSubmit = prompt.trim().length > 0 && readyAccounts.length > 0 && !submitting

  const refreshTasks = useCallback(async () => {
    const list = await window.api.tasks.list()
    setTasks(list)
  }, [])

  const refreshAccounts = useCallback(async () => {
    const list = await window.api.accounts.list()
    setAccounts(list)
  }, [])

  useEffect(() => {
    refreshTasks().catch(() => undefined)
    refreshAccounts().catch(() => undefined)
    const off = window.api.onTaskChanged((list) => setTasks(list))
    // 兜底轮询：事件万一丢了，3 秒刷新一次也能跟上进度
    const timer = setInterval(() => {
      refreshTasks().catch(() => undefined)
    }, 3000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [refreshTasks, refreshAccounts])

  const submit = async (): Promise<void> => {
    setError('')
    setMessage('')
    if (!prompt.trim()) {
      setError('提示词不能为空')
      return
    }
    setSubmitting(true)
    try {
      const res = await window.api.tasks.submit('doubao', {
        prompt: prompt.trim(),
        model,
        durationSec: Number(duration),
        ratio
      })
      if (res.ok) {
        setPrompt('')
        setMessage('已提交，开始排队生成。生成在后台进行，不会弹出浏览器窗口；如果豆包需要验证或掉线了，会弹窗口请你手动处理。')
        await refreshTasks()
      } else {
        setError(res.error ?? '提交失败')
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setSubmitting(false)
    }
  }

  const cancel = async (id: string): Promise<void> => {
    setBusyId(id)
    try {
      await window.api.tasks.cancel(id)
      await refreshTasks()
    } finally {
      setBusyId(null)
    }
  }

  const retry = async (id: string): Promise<void> => {
    setBusyId(id)
    try {
      await window.api.tasks.retry(id)
      await refreshTasks()
    } finally {
      setBusyId(null)
    }
  }

  const resume = async (id: string): Promise<void> => {
    setBusyId(id)
    try {
      await window.api.tasks.resume(id)
      await refreshTasks()
    } finally {
      setBusyId(null)
    }
  }

  const reveal = async (id: string): Promise<void> => {
    await window.api.tasks.reveal(id)
  }

  const kick = async (): Promise<void> => {
    await window.api.tasks.kick()
    await refreshTasks()
  }

  const hasQueued = tasks.some((t) => t.status === 'queued')

  return (
    <div>
      <h2>任务</h2>
      <p className="sub">一次可以提交多个任务，自动排队生成。失败自动重试，日志会记下来。</p>

      {readyAccounts.length === 0 && (
        <div className="notice">
          还没有已登录的豆包账号：先去“账号”页加一个豆包账号并扫码登录，再回来提交生成。
          {doubaoAccounts.length > 0 && '（已有豆包账号，但还没登录成功或已掉线）'}
        </div>
      )}

      <div className="card">
        <div className="field">
          <label>提示词</label>
          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述你想要的视频画面…"
          />
        </div>
        <div className="field">
          <label>参考图（暂不支持）</label>
          <input type="file" disabled title="阶段 B 暂不支持参考图" />
        </div>
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label>模型</label>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="doubao-seedance-mini">豆包 Seedance Mini</option>
              <option value="doubao-seedance-standard">豆包 Seedance 标准版</option>
              <option value="jimeng-video" disabled>
                即梦视频（即将支持）
              </option>
            </select>
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>时长（秒）</label>
            <select value={duration} onChange={(e) => setDuration(e.target.value)}>
              <option value="5">5 秒</option>
              <option value="10">10 秒</option>
              <option value="15">15 秒</option>
            </select>
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>比例</label>
            <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
              <option value="4:3">4:3</option>
            </select>
          </div>
        </div>
        <button className="primary" disabled={!canSubmit} onClick={() => void submit()}>
          {submitting ? '提交中…' : '提交生成'}
        </button>
        {message && <p className="muted">{message}</p>}
        {error && <p className="error">{error}</p>}
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>任务列表</strong>
          {hasQueued && (
            <button onClick={() => void kick()} title="把排队中的任务跑起来">
              开始排队
            </button>
          )}
        </div>
        {tasks.length === 0 && <p className="muted">暂无任务。填好提示词、点“提交生成”就会出现在这里。</p>}
        {tasks.map((t) => (
          <div key={t.id} className="card" style={{ marginTop: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                <span className={statusClass(t.status)}>{STATUS_LABEL[t.status]}</span>{' '}
                <span className="muted">
                  {t.model === 'doubao-seedance-standard' ? '豆包 Seedance 标准版' : '豆包 Seedance Mini'} ·{' '}
                  {t.durationSec} 秒 · {t.ratio}
                  {t.accountName ? ` · ${t.accountName}` : ''}
                  {t.attempts > 0 ? ` · 第 ${t.attempts} 次` : ''}
                </span>
              </span>
              <span className="muted">{formatTime(t.createdAt)}</span>
            </div>
            <p style={{ margin: '8px 0' }}>{t.prompt}</p>
            <p className="muted" style={{ margin: '4px 0' }}>
              {t.progress}
            </p>
            {t.status === 'needs-action' && (
              <div className="notice" style={{ margin: '8px 0' }}>
                {t.progress}
                （浏览器窗口已经弹出来了，在里面处理完再点“继续”。）
              </div>
            )}
            {t.status === 'failed' && (
              <p className="error" style={{ margin: '4px 0' }}>
                {t.failureReason ? `${REASON_LABEL[t.failureReason]}：` : ''}
                {t.error ?? '失败'}
                {t.failureReason === 'content-rejected' && '（换个干净的提示词再试）'}
                {t.failureReason === 'offline' && '（请去账号页重新登录）'}
              </p>
            )}
            {t.status === 'completed' && t.outputPath && (
              <p className="muted" style={{ margin: '4px 0', wordBreak: 'break-all' }}>
                已保存：{t.outputPath}{' '}
                <button onClick={() => void reveal(t.id)}>打开所在位置</button>
              </p>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              {(t.status === 'queued' || t.status === 'generating' || t.status === 'needs-action') && (
                <button disabled={busyId === t.id} onClick={() => void cancel(t.id)}>
                  取消
                </button>
              )}
              {t.status === 'needs-action' && (
                <button
                  className="primary"
                  disabled={busyId === t.id}
                  onClick={() => void resume(t.id)}
                  title="已在浏览器窗口里处理完，继续生成"
                >
                  继续
                </button>
              )}
              {(t.status === 'failed' || t.status === 'cancelled') && (
                <button disabled={busyId === t.id} onClick={() => void retry(t.id)}>
                  重试
                </button>
              )}
            </div>
            {t.log.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="muted">日志（{t.log.length} 条）</summary>
                <pre className="muted" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>
                  {t.log.join('\n')}
                </pre>
              </details>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
