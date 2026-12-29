import { FileDiff, GitCommitHorizontal, MessageSquareText } from 'lucide-react'
import type { ReactNode } from 'react'
import { commandKeys } from '../../store/commands'
import type { PullPlace } from '../../store/state'
import { tip } from '../Tooltip'

interface TabsProps {
  tab: PullPlace['tab']
  onTab: (tab: PullPlace['tab']) => void
  /** What the first tab is called. */
  first: string
  /** Null until it is known. */
  size: { files: number; additions: number; deletions: number; commits: number } | null
}

/** The parts of a pull request. */
export function Tabs({ tab, onTab, first, size }: TabsProps) {
  const button = (id: PullPlace['tab'], label: string, icon: ReactNode, extra?: ReactNode) => (
    <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} {...tip(label, { keys: commandKeys(`pull.${id}`) })} onClick={() => onTab(id)}>
      {icon} {label} {extra}
    </button>
  )
  return (
    <div className="pull-tabs" role="tablist" aria-label="Parts of the pull request">
      {button('overview', first, <MessageSquareText size={14} />)}
      {button('files', 'Files', <FileDiff size={14} />, size && (
        <>
          <span className="count">{size.files}</span>
          <span className="file-stat">
            {size.additions > 0 && <span className="is-added">+{size.additions}</span>}
            {size.deletions > 0 && <span className="is-removed">−{size.deletions}</span>}
          </span>
        </>
      ))}
      {button('commits', 'Commits', <GitCommitHorizontal size={14} />, size && <span className="count">{size.commits}</span>)}
    </div>
  )
}
