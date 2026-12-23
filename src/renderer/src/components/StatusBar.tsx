import { ArrowDown, ArrowUp, GitBranch, Loader, ScrollText } from 'lucide-react'
import { currentBranch } from '../lib/branches'
import { plural } from '../lib/format'
import { runCommand } from '../store/commands'
import { useApp, useRepo, useRepoPath } from '../store/state'
import { tip } from './Tooltip'

export function StatusBar() {
  const busy = useRepo((r) => r.busy)
  const progress = useRepo((r) => r.progress)
  const head = useRepo((r) => r.meta.head)
  const current = useRepo((r) => currentBranch(r.meta))
  const count = useRepo((r) => r.commits.length)
  const hasMore = useRepo((r) => r.hasMore)
  const path = useRepoPath()
  const lastCommand = useApp((s) => s.activity.findLast((entry) => entry.repo === path)?.command)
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
