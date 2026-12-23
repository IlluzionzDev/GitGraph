import { useLayoutEffect } from 'react'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Overlays } from './components/overlays/Overlays'
import { Repository } from './components/Repository'
import { TabBar } from './components/TabBar'
import { Tooltips } from './components/Tooltip'
import { Welcome } from './components/Welcome'
import { useDark } from './lib/theme'
import { RepoContext, useApp } from './store/state'

export function App() {
  const ready = useApp((s) => s.ready)
  const active = useApp((s) => s.active)
  const dark = useDark()
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])

  return (
    <div className="app">
      <Tooltips />
      <TabBar />
      {ready && !active && <Welcome />}
      {active && (
        <RepoContext value={active}>
          <ErrorBoundary scope={active}>
            <Repository />
          </ErrorBoundary>
        </RepoContext>
      )}
      <Overlays />
    </div>
  )
}
