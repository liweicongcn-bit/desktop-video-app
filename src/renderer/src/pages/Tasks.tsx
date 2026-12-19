import { useState } from 'react'

export default function TasksPage(): React.JSX.Element {
  const [prompt, setPrompt] = useState('')
  const [model, setModel] = useState('doubao-seedance-mini')
  const [duration, setDuration] = useState('5')
  const [ratio, setRatio] = useState('16:9')

  return (
    <div>
      <h2>任务</h2>
      <p className="sub">一次可以提交多个任务，自动排队生成。失败自动重试，日志会记下来。</p>

      <div className="notice">
        阶段 B 接入后可用：现在只能先填好内容看一下，提交按钮还没接生成链路。
      </div>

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
          <label>参考图（阶段 B 接入）</label>
          <input type="file" disabled />
        </div>
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label>模型</label>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="doubao-seedance-mini">豆包 Seedance Mini</option>
              <option value="doubao-seedance-standard">豆包 Seedance 标准版</option>
              <option value="jimeng-video">即梦视频</option>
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
        <button className="primary" disabled title="阶段 B 接入后可用">
          提交生成（阶段 B 接入）
        </button>
      </div>

      <div className="card">
        <strong>任务列表</strong>
        <p className="muted">暂无任务。阶段 B 接入后，这里显示排队中、生成中、完成、失败的任务。</p>
      </div>
    </div>
  )
}
