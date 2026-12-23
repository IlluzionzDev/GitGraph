import { Archive, Pencil, Plus, TriangleAlert } from 'lucide-react'
import { memo, useMemo } from 'react'
import type { GraphRow } from '../../../../shared/graph'
import type { Commit } from '../../../../shared/types'
import { formatDate, fullDate, initials, laneColor, plural, shortSha } from '../../lib/format'
import { WIP, useApp, useRepo } from '../../store/state'
import { tip } from '../Tooltip'
import type { Label } from './labels'
import { Lines, ROW } from './Lines'
import { Pill } from './Pill'

interface CommitRowProps {
  commit: Commit
  row: GraphRow
  top: number
  labels: Label[] | undefined
  selected: boolean
  dim: boolean
  match: boolean
  isHead: boolean
  path: string
  graphWidth: number
  refWidth: number
}

export const CommitRow = memo(function CommitRow(props: CommitRowProps) {
  const { commit, row, top, labels, selected, dim, match, isHead, path, graphWidth, refWidth } = props
  const columns = useApp((s) => s.settings.graphColumns)
  const relative = useApp((s) => s.settings.relativeDates)
  const node = commit.stash ? 'stash' : commit.parents.length > 1 ? 'merge' : 'commit'
  return (
    <div
      className={`commit-row ${selected ? 'is-selected' : ''} ${dim ? 'is-dim' : ''} ${match ? 'is-match' : ''} is-${node} ${isHead ? 'is-checked-out' : ''}`}
      role="option"
      aria-selected={selected}
      data-sha={commit.sha}
      style={{ top, height: ROW, ['--lane' as string]: laneColor(row.lane) }}
    >
      <div className="cell-refs" style={{ width: refWidth }}>
        {labels && (
          <>
            <Pill label={labels[0]!} path={path} />
            {labels.length > 1 && <span className="pill-more">+{labels.length - 1}</span>}
            <span className="label-rule" />
            {labels.length > 1 && (
              <div className="pill-popover">
                {labels.map((label) => (
                  <Pill key={label.key} label={label} path={path} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <Lines row={row} width={graphWidth} labelled={labels !== undefined} node={node} text={initials(commit.author)} />
      <div className="cell-message">
        {commit.stash && <Archive size={13} />}
        <span className="ellipsis">{commit.subject || '(no message)'}</span>
      </div>
      {columns.author && <div className="cell-author ellipsis">{commit.author}</div>}
      {columns.date && (
        <div className="cell-date ellipsis" {...tip(fullDate(commit.authorDate), { slow: true })}>
          {formatDate(commit.authorDate, relative)}
        </div>
      )}
      {columns.sha && <div className="cell-sha">{shortSha(commit.sha)}</div>}
    </div>
  )
})

/** The row for uncommitted changes, above all commits. */
export function WipRow({ selected, dashed, graphWidth, refWidth }: { selected: boolean; dashed: boolean; graphWidth: number; refWidth: number }) {
  const status = useRepo((r) => r.status)
  const operation = useRepo((r) => r.meta.operation)
  const files = [...status.staged, ...status.unstaged]
  const added = files.filter((f) => f.status === 'A' || f.status === '?').length
  const removed = files.filter((f) => f.status === 'D').length
  const changed = files.length - added - removed
  const row = useMemo<GraphRow>(() => ({ lane: 0, edges: dashed ? [{ kind: 'out', lane: 0, dashed: true }] : [] }), [dashed])
  return (
    <div
      className={`commit-row is-wip ${selected ? 'is-selected' : ''}`}
      role="option"
      aria-selected={selected}
      data-sha={WIP}
      style={{ top: 0, height: ROW, ['--lane' as string]: laneColor(0) }}
    >
      <div className="cell-refs" style={{ width: refWidth }} />
      <Lines row={row} width={graphWidth} node="wip" />
      <div className="cell-message">
        <span className="ellipsis">{operation ? `${operation.kind[0]!.toUpperCase()}${operation.kind.slice(1)} in progress` : 'Uncommitted changes'}</span>
        {status.conflicts.length > 0 && (
          <span className="stat is-conflict" {...tip(`${plural(status.conflicts.length, 'file')} with conflicts`)}>
            <TriangleAlert size={12} /> {status.conflicts.length}
          </span>
        )}
        {changed > 0 && <span className="stat is-changed" {...tip(plural(changed, 'changed file'))}><Pencil size={11} /> {changed}</span>}
        {added > 0 && <span className="stat is-added" {...tip(plural(added, 'new file'))}><Plus size={12} /> {added}</span>}
        {removed > 0 && <span className="stat is-removed" {...tip(plural(removed, 'deleted file'))}>− {removed}</span>}
      </div>
    </div>
  )
}
