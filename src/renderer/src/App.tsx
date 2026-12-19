import { useEffect, useState } from 'react'
import AccountsPage from './pages/Accounts'
import TasksPage from './pages/Tasks'
import SettingsPage from './pages/Settings'
import { PRODUCT_NAME } from '../../shared/product'

type Page = 'accounts' | 'tasks' | 'settings'

const NAV: { id: Page; label: string }[] = [
  { id: 'accounts', label: '账号' },
  { id: 'tasks', label: '任务' },
  { id: 'settings', label: '设置' }
]

export default function App(): React.JSX.Element {
  const [page, setPage] = useState<Page>('accounts')
  const [version, setVersion] = useState('')

  useEffect(() => {
    window.api.app.version().then(setVersion).catch(() => setVersion(''))
  }, [])

  return (
    <div className="app">
      <nav className="nav">
        <h1>{PRODUCT_NAME}</h1>
        {NAV.map((n) => (
          <button
            key={n.id}
            className={page === n.id ? 'active' : ''}
            onClick={() => setPage(n.id)}
          >
            {n.label}
          </button>
        ))}
        <div className="ver">{version ? `版本 ${version}` : ''}</div>
      </nav>
      <main className="main">
        {page === 'accounts' && <AccountsPage />}
        {page === 'tasks' && <TasksPage />}
        {page === 'settings' && <SettingsPage />}
      </main>
    </div>
  )
}
