import { refresh } from '../store/refresh'
import { WIP, useApp, useRepo, useRepoPath } from '../store/state'
import { closeTab } from '../store/tabs'
import { updateSettings } from '../store/ui'
import { Splitter } from './bits'
import { BottomPanel } from './BottomPanel'
import { CommitPanel } from './CommitPanel'
import { CurrentDiff } from './diff/DiffView'
import { Graph } from './graph/Graph'
import { BlameView, HistoryView, MergeView, Pipelines, Pulls, RebaseView } from './onDemand'
import { OperationBar } from './OperationBar'
import { Rail } from './Rail'
import { Sidebar } from './Sidebar'
import { StagingPanel } from './StagingPanel'
import { StatusBar } from './StatusBar'
import { Toolbar } from './Toolbar'

function MainView() {
  const path = useRepoPath()
  const view = useRepo((r) => r.view)
  switch (view.kind) {
    case 'diff':
      return <CurrentDiff />
    case 'blame':
      return <BlameView key={`${path}:${view.path}:${view.rev}`} file={view.path} rev={view.rev} />
    case 'history':
      return <HistoryView key={`${path}:${view.path}:${view.rev}`} file={view.path} rev={view.rev} />
    case 'merge':
      return <MergeView key={`${path}:${view.path}`} file={view.path} />
    case 'rebase':
      return <RebaseView key={`${path}:${view.base}`} base={view.base} baseLabel={view.baseLabel} />
    default:
      return <Graph />
  }
}

/** The graph, the files that have changed and everything else that git knows. */
function Code() {
  const path = useRepoPath()
  const wip = useRepo((r) => r.selection.includes(WIP))
  const rebasing = useRepo((r) => r.view.kind === 'rebase')
  const sidebar = useApp((s) => s.sidebar)
  const details = useApp((s) => s.details)
  const sidebarWidth = useApp((s) => s.settings.sidebarWidth)
  const detailWidth = useApp((s) => s.settings.detailWidth)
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
    </>
  )
}

/** Everything below the tabs, for the repository that is open. */
export function Repository() {
  const path = useRepoPath()
  const error = useRepo((r) => r.error)
  const section = useRepo((r) => r.section)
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
      <div className="repository">
        <Rail />
        <div className="section">
          {section === 'code' ? <Code /> : (
            <>
              <main className="view">{section === 'pulls' ? <Pulls key={path} /> : <Pipelines key={path} />}</main>
              <BottomPanel />
            </>
          )}
        </div>
      </div>
      <StatusBar />
    </>
  )
}
