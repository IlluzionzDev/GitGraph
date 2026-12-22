import { ArrowDown, ArrowUp, GitBranch, Loader, ScrollText, TriangleAlert } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { BottomPanel, endTerminal } from './components/BottomPanel'
import { Splitter } from './components/bits'
import { CommitPanel } from './components/CommitPanel'
import { CurrentDiff, useDark } from './components/DiffView'
import { BlameView, HistoryView } from './components/FileViews'
import { Graph } from './components/Graph'
import { MergeView } from './components/MergeView'
import { Overlays } from './components/Overlays'
import { RebaseView } from './components/RebaseView'
import { Sidebar } from './components/Sidebar'
import { StagingPanel } from './components/StagingPanel'
import { TabBar } from './components/TabBar'
import { Toolbar } from './components/Toolbar'
import { Tooltips, tip } from './components/Tooltip'
import { Welcome } from './components/Welcome'
import { app, git, onEvent } from './lib/api'
import { plural } from './lib/format'
import { isMac, isTyping, keyName } from './lib/keys'
import { abortOperation, continueOperation, openOrInit, skipOperation } from './store/actions'
import { findCommand, runCommand } from './store/commands'
import { closeTab, openRepo, refresh } from './store/repos'
import { RepoContext, WIP, getApp, getRepo, patchRepo, setApp, useApp, useRepo, useRepoPath } from './store/state'
import { showError, updateSettings } from './store/ui'

function OperationBar() {
  const path = useRepoPath()
  const operation = useRepo((r) => r.meta.operation)
  const conflicts = useRepo((r) => r.status.conflicts.length)
  const busy = useRepo((r) => r.busy !== null)
  if (!operation) return null
  const { kind, ours, theirs, step, total } = operation
  const title = {
    merge: `Merging ${theirs} into ${ours}`,
    rebase: `Rebasing ${theirs} onto ${ours}`,
    'cherry-pick': `Cherry-picking ${theirs} onto ${ours}`,
    revert: `Reverting ${theirs}`,
    am: 'Applying patches'
  }[kind]
  return (
    <div className="operation" role="status">
      <TriangleAlert size={15} />
      <span className="ellipsis">{title}</span>
      {total !== undefined && total > 1 && <span className="muted">Step {step} of {total}</span>}
      <span className={conflicts > 0 ? 'is-conflict' : 'muted'}>
        {conflicts > 0 ? `${plural(conflicts, 'file')} to resolve` : 'Ready to continue'}
      </span>
      <span className="spacer" />
      <button type="button" className="button is-small" disabled={busy} {...tip(`Abort the ${kind}`, { text: 'Puts everything back to how it was before. Conflicts you have already resolved are lost.' })} onClick={() => void abortOperation(path)}>Abort</button>
      {kind !== 'merge' && <button type="button" className="button is-small" disabled={busy} {...tip('Skip this commit', { text: 'Leaves it out and carries on with the next one.' })} onClick={() => void skipOperation(path)}>Skip commit</button>}
      <button type="button" className="button is-small is-primary" disabled={busy || conflicts > 0} {...tip('Continue', { text: conflicts > 0 ? `Resolve ${plural(conflicts, 'file')} first. They are listed on the right.` : kind === 'merge' ? 'Finishes the merge with a commit.' : 'Carries on with the files as you resolved them.' })} onClick={() => void continueOperation(path)}>Continue</button>
    </div>
  )
}

function MainView() {
  const view = useRepo((r) => r.view)
  switch (view.kind) {
    case 'diff':
      return <CurrentDiff />
    case 'blame':
      return <BlameView key={`${view.path}:${view.rev}`} file={view.path} rev={view.rev} />
    case 'history':
      return <HistoryView key={`${view.path}:${view.rev}`} file={view.path} rev={view.rev} />
    case 'merge':
      return <MergeView key={view.path} file={view.path} />
    case 'rebase':
      return <RebaseView key={view.base} base={view.base} baseLabel={view.baseLabel} />
    default:
      return <Graph />
  }
}

function StatusBar() {
  const busy = useRepo((r) => r.busy)
  const progress = useRepo((r) => r.progress)
  const head = useRepo((r) => r.meta.head)
  const current = useRepo((r) => r.meta.refs.find((ref) => ref.kind === 'local' && ref.name === r.meta.head.branch))
  const count = useRepo((r) => r.commits.length)
  const hasMore = useRepo((r) => r.hasMore)
  const lastCommand = useApp((s) => s.activity.at(-1)?.command)
  return (
    <footer className="statusbar">
      <span><GitBranch size={12} /> {head.branch ?? (head.detached ? 'Detached HEAD' : '')}</span>
      {current && current.ahead > 0 && <span {...tip(`${plural(current.ahead, 'commit')} to push`, { text: `On ${current.name}, but not on ${current.upstream} yet.` })}><ArrowUp size={12} /> {current.ahead}</span>}
      {current && current.behind > 0 && <span {...tip(`${plural(current.behind, 'commit')} to pull`, { text: `On ${current.upstream}, but not on ${current.name} yet.` })}><ArrowDown size={12} /> {current.behind}</span>}
      <span className="muted" {...tip('Commits in the graph', { text: hasMore ? 'More load as you scroll down.' : 'This is the whole history of the branches shown.' })}>{count.toLocaleString()}{hasMore ? '+' : ''} commits</span>
      <span className="spacer" />
      {busy ? (
        <span className="busy" role="status"><Loader size={12} className="spin" /> {busy} <span className="muted ellipsis">{progress}</span></span>
      ) : (
        <button type="button" className="status-command" {...tip('Activity log', { text: 'Every git command GitGraph runs to change this repository, with its output.' })} onClick={() => runCommand('view.activity')}>
          <ScrollText size={12} /> <span className="ellipsis">{lastCommand ?? 'Activity'}</span>
        </button>
      )}
    </footer>
  )
}

function Repository() {
  const path = useRepoPath()
  const error = useRepo((r) => r.error)
  const wip = useRepo((r) => r.selection.includes(WIP))
  const rebasing = useRepo((r) => r.view.kind === 'rebase')
  const sidebar = useApp((s) => s.sidebar)
  const details = useApp((s) => s.details)
  const sidebarWidth = useApp((s) => s.settings.sidebarWidth)
  const detailWidth = useApp((s) => s.settings.detailWidth)
  if (error) {
    return (
      <div className="empty">
        <p className="empty-title">This repository could not be loaded</p>
        <p>{error}</p>
        <div className="button-row">
          <button type="button" className="button" onClick={() => void refresh(path)}>Try again</button>
          <button type="button" className="button" onClick={() => closeTab(path)}>Close tab</button>
        </div>
      </div>
    )
  }
  return (
    <>
      <Toolbar />
      <div className="workspace">
        {sidebar && (
          <>
            <aside style={{ width: sidebarWidth }}><Sidebar key={path} /></aside>
            <Splitter direction="x" label="Left panel width" value={sidebarWidth} min={170} max={520} onChange={(v) => updateSettings({ sidebarWidth: v })} />
          </>
        )}
        <main className="center">
          <OperationBar />
          <div className="view"><MainView /></div>
          <BottomPanel />
        </main>
        {details && !rebasing && (
          <>
            <Splitter direction="x" label="Right panel width" value={detailWidth} min={260} max={680} invert onChange={(v) => updateSettings({ detailWidth: v })} />
            <aside className="details" style={{ width: detailWidth }}>{wip ? <StagingPanel key={path} /> : <CommitPanel />}</aside>
          </>
        )}
      </div>
      <StatusBar />
    </>
  )
}

function handleKey(event: KeyboardEvent): void {
  const { overlay, dialog, menu, prompts, clone } = getApp()
  if (event.isComposing || dialog || menu || prompts.length > 0 || clone) return
  const key = keyName(event)
  if (overlay && !(overlay === 'palette' && key === 'mod+p')) return
  const target = event.target
  const typing = isTyping(target)
  const inTerminal = target instanceof HTMLElement && target.closest('.terminal') !== null
  // Shells need most Ctrl combinations. Only the terminal toggle, and Cmd keys on macOS, are ours.
  if (inTerminal && key !== 'ctrl+`' && key !== 'mod+`' && !(isMac && event.metaKey)) return
  const modified = event.metaKey || event.ctrlKey || (event.altKey && !typing)
  if (typing && !modified && key !== 'f3') return
  if (typing && (key === 'mod+z' || key === 'mod+shift+z')) return
  // Enter and space keep working on buttons that have the focus.
  if (!modified && key === 'enter' && target instanceof HTMLElement && target.closest('button, a, summary')) return
  const command = findCommand(key)
  if (!command) return
  event.preventDefault()
  command.run()
}

export function App() {
  const ready = useApp((s) => s.ready)
  const active = useApp((s) => s.active)
  const tabs = useApp((s) => s.tabs)
  const autoFetch = useApp((s) => s.settings.autoFetchMinutes)
  const dark = useDark()
  const started = useRef(false)

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    window.addEventListener('keydown', handleKey)
    const block = (event: DragEvent): void => event.preventDefault()
    const drop = (event: DragEvent): void => {
      event.preventDefault()
      for (const file of event.dataTransfer?.files ?? []) void openOrInit(window.gitgraph.pathForFile(file))
    }
    window.addEventListener('dragover', block)
    window.addEventListener('drop', drop)
    const stops = [
      onEvent('repo-changed', ({ path, kind }) => {
        // Actions refresh when they finish. Skip the changes they cause along the way.
        if (!getRepo(path)?.busy && getApp().active === path) void refresh(path, kind === 'refs' ? 'all' : 'files')
      }),
      onEvent('focus', () => {
        const path = getApp().active
        if (path && !getRepo(path)?.busy) void refresh(path)
      }),
      onEvent('progress', ({ path, text }) => {
        if (path) patchRepo(path, { progress: text })
        else if (getApp().clone) setApp({ clone: { text } })
      }),
      onEvent('activity', (entry) => setApp((s) => ({ activity: [...s.activity.slice(-499), entry] }))),
      onEvent('prompt', (prompt) => setApp((s) => ({ prompts: [...s.prompts, prompt] }))),
      onEvent('command', ({ id }) => runCommand(id)),
      onEvent('open-path', ({ path }) => void openOrInit(path))
    ]
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', drop)
      for (const stop of stops) stop()
    }
  }, [])

  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      const [info, settings, activity] = await Promise.all([app.info(), app.settings(), app.activity()])
      setApp({ info, settings, activity })
      // Show the last active repository first, then bring back the other tabs in their old order.
      if (settings.activeTab) await openRepo(settings.activeTab)
      setApp({ ready: true })
      for (const path of settings.openTabs) if (path !== settings.activeTab) await openRepo(path, false)
      setApp((s) => ({ tabs: s.tabs.toSorted((a, b) => settings.openTabs.indexOf(a) - settings.openTabs.indexOf(b)) }))
      updateSettings({ openTabs: getApp().tabs })
    })().catch((error: unknown) => {
      setApp({ ready: true })
      showError(error)
    })
  }, [])

  // Terminals belong to tabs, so end the ones whose tab has closed.
  const previousTabs = useRef<string[]>([])
  useEffect(() => {
    for (const path of previousTabs.current) if (!tabs.includes(path)) endTerminal(path)
    previousTabs.current = tabs
  }, [tabs])

  useEffect(() => {
    if (autoFetch <= 0) return
    const timer = setInterval(async () => {
      const path = getApp().active
      const repo = getRepo(path ?? '')
      if (!path || !repo || repo.busy || repo.meta.remotes.length === 0) return
      // A failed background fetch is recorded in the activity log. It should not interrupt.
      await git(path).fetchInBackground().catch(() => {})
      if (!getRepo(path)?.busy) await refresh(path)
    }, autoFetch * 60_000)
    return () => clearInterval(timer)
  }, [autoFetch])

  return (
    <div className="app">
      <Tooltips />
      <TabBar />
      {ready && !active && <Welcome />}
      {active && (
        <RepoContext value={active}>
          <Repository />
        </RepoContext>
      )}
      <Overlays />
    </div>
  )
}
