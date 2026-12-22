import { Archive, Check, Cloud, Laptop, Pencil, Plus, Tag, TriangleAlert } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, type MouseEvent } from 'react'
import type { GraphEdge, GraphRow } from '../../../shared/graph'
import type { Commit, RefInfo } from '../../../shared/types'
import { formatDate, fullDate, initials, laneColor, plural, shortSha } from '../lib/format'
import { refHint } from '../lib/hints'
import { useRowWindow } from '../lib/useRowWindow'
import { checkoutRef } from '../store/actions'
import { commitMenu, refMenu, wipMenu } from '../store/menus'
import { loadMore, registerReveal, select } from '../store/repos'
import { WIP, getRepo, hasWipRow, useApp, useRepo, useRepoPath } from '../store/state'
import { openMenu, updateSettings } from '../store/ui'
import { Empty, Splitter } from './bits'
import { refDragProps } from './Sidebar'
import { tip } from './Tooltip'

const ROW = 28
const LANE = 16
const PAD = 16
const MID = ROW / 2
const scrollPositions = new Map<string, number>()

/** One label in the graph. A local branch and its remote copy share a label when they match. */
interface Label {
  key: string
  name: string
  refs: RefInfo[]
  isHead: boolean
}

function buildLabels(refs: RefInfo[], head: string | null, hidden: string[], solo: string[]): Map<string, Label[]> {
  const bySha = new Map<string, Label[]>()
  const order = { local: 0, remote: 1, tag: 2 }
  const visible = refs.filter((r) => (solo.length > 0 ? solo.includes(r.full) : !hidden.includes(r.full)))
  for (const ref of visible.toSorted((a, b) => order[a.kind] - order[b.kind])) {
    const labels = bySha.get(ref.sha) ?? []
    bySha.set(ref.sha, labels)
    if (ref.kind === 'remote') {
      const local = labels.find((l) => l.refs[0]?.kind === 'local' && l.refs[0].upstream === ref.name)
      if (local) {
        local.refs.push(ref)
        continue
      }
    }
    const isHead = ref.kind === 'local' && ref.name === head
    const label = { key: ref.full, name: ref.name, refs: [ref], isHead }
    if (isHead) labels.unshift(label)
    else labels.push(label)
  }
  return bySha
}

const KIND_ICON = { local: Laptop, remote: Cloud, tag: Tag }

function Pill({ label, path }: { label: Label; path: string }) {
  const ref = label.refs[0]!
  return (
    <span
      className={`pill ${label.isHead ? 'is-head' : ''} is-${ref.kind}`}
      {...tip(ref.name, { text: refHint(ref, label.isHead), slow: true })}
      onContextMenu={(event) => {
        event.stopPropagation()
        openMenu(event, refMenu(path, ref))
      }}
      onDoubleClick={(event) => {
        event.stopPropagation()
        void checkoutRef(path, ref)
      }}
      {...refDragProps(path, ref)}
    >
      {label.isHead && <Check size={12} strokeWidth={3} />}
      <span className="ellipsis">{label.name}</span>
      {label.refs.map((r) => {
        const Icon = KIND_ICON[r.kind]
        return <Icon key={r.full} size={11} />
      })}
    </span>
  )
}

function edgePath(edge: GraphEdge, node: number, x: (lane: number) => number): string {
  const lane = x(edge.lane)
  if (edge.kind === 'pass') return `M${lane} 0V${ROW}`
  const from = x(node)
  const down = edge.kind === 'out'
  if (lane === from) return down ? `M${lane} ${MID}V${ROW}` : `M${lane} 0V${MID}`
  const radius = Math.min(9, Math.abs(lane - from))
  const side = lane > from ? 1 : -1
  return down
    ? `M${from} ${MID}H${lane - side * radius}Q${lane} ${MID} ${lane} ${MID + radius}V${ROW}`
    : `M${lane} 0V${MID - radius}Q${lane} ${MID} ${lane - side * radius} ${MID}H${from}`
}

interface LinesProps {
  row: GraphRow
  width: number
  labelled?: boolean
  node: 'commit' | 'merge' | 'stash' | 'wip'
  text?: string
}

const Lines = memo(function Lines({ row, width, labelled, node, text }: LinesProps) {
  // Lanes that do not fit are drawn on top of each other at the right edge.
  const x = (lane: number): number => Math.min(PAD + lane * LANE, width - PAD)
  const cx = x(row.lane)
  const color = laneColor(row.lane)
  const order = { pass: 0, in: 1, out: 2 }
  return (
    <svg className="lines" width={width} height={ROW} aria-hidden="true">
      {labelled && <path d={`M0 ${MID}H${cx}`} stroke={color} className="label-line" />}
      {row.edges
        .toSorted((a, b) => order[a.kind] - order[b.kind] || b.lane - a.lane)
        .map((edge) => (
          <path
            key={`${edge.kind}${edge.lane}`}
            d={edgePath(edge, row.lane, x)}
            stroke={laneColor(edge.kind === 'pass' ? edge.lane : Math.max(edge.lane, row.lane))}
            strokeDasharray={edge.dashed ? '3 3' : undefined}
          />
        ))}
      {node === 'commit' && (
        <>
          <circle cx={cx} cy={MID} r={9.5} className="node" stroke={color} style={{ fill: `color-mix(in oklab, ${color} 26%, var(--bg))` }} />
          <text x={cx} y={MID + 3} textAnchor="middle">
            {text}
          </text>
        </>
      )}
      {node === 'merge' && <circle cx={cx} cy={MID} r={4.5} fill={color} stroke="var(--bg)" strokeWidth={1.5} />}
      {node === 'stash' && <rect x={cx - 7} y={MID - 7} width={14} height={14} rx={3} className="node" stroke={color} strokeDasharray="3 2" />}
      {node === 'wip' && <circle cx={cx} cy={MID} r={8} className="node" stroke={color} strokeDasharray="3 3" />}
    </svg>
  )
})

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

const CommitRow = memo(function CommitRow(props: CommitRowProps) {
  const { commit, row, top, labels, selected, dim, match, isHead, path, graphWidth, refWidth } = props
  const columns = useApp((s) => s.settings.graphColumns)
  const relative = useApp((s) => s.settings.relativeDates)
  const node = commit.stash !== undefined ? 'stash' : commit.parents.length > 1 ? 'merge' : 'commit'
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
        {commit.stash !== undefined && <Archive size={13} />}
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

function WipRow({ selected, dashed, graphWidth, refWidth }: { selected: boolean; dashed: boolean; graphWidth: number; refWidth: number }) {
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
        <span>{operation ? `${operation.kind[0]!.toUpperCase()}${operation.kind.slice(1)} in progress` : 'Uncommitted changes'}</span>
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

export function Graph() {
  const path = useRepoPath()
  const commits = useRepo((r) => r.commits)
  const layout = useRepo((r) => r.layout)
  const rowOf = useRepo((r) => r.rowOf)
  const meta = useRepo((r) => r.meta)
  const hidden = useRepo((r) => r.hidden)
  const solo = useRepo((r) => r.solo)
  const hasMore = useRepo((r) => r.hasMore)
  const loading = useRepo((r) => r.loading)
  const selection = useRepo((r) => r.selection)
  const search = useRepo((r) => r.search)
  const wip = useRepo(hasWipRow)
  const refWidth = useApp((s) => s.settings.refColumnWidth)
  const graphWidth = useApp((s) => s.settings.graphColumnWidth)
  const columns = useApp((s) => s.settings.graphColumns)

  const offset = wip ? 1 : 0
  const total = commits.length + offset
  const { ref, start, end, onScroll, reveal } = useRowWindow(total, ROW)
  const labels = useMemo(() => buildLabels(meta.refs, meta.head.branch, hidden, solo), [meta, hidden, solo])
  const selected = useMemo(() => new Set(selection), [selection])

  useEffect(
    () => registerReveal(path, (sha, align) => reveal(sha === WIP ? 0 : (rowOf.get(sha) ?? -1 - offset) + offset, align)),
    [path, reveal, rowOf, offset]
  )

  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = scrollPositions.get(path) ?? 0
    onScroll()
    // Only restore the position when this repository's graph first appears.
    // eslint-disable-next-line react/exhaustive-deps
  }, [path])

  const handleScroll = (): void => {
    onScroll()
    if (ref.current) scrollPositions.set(path, ref.current.scrollTop)
  }
  useEffect(() => {
    if (hasMore && end > total - 300) void loadMore(path)
  }, [hasMore, end, total, path])

  const shaAt = (event: MouseEvent): string | null =>
    (event.target as HTMLElement).closest<HTMLElement>('[data-sha]')?.dataset.sha ?? null

  if (commits.length === 0 && !wip) {
    return loading ? <div className="empty" /> : <Empty title="No commits yet"><p>Add some files, then make the first commit.</p></Empty>
  }

  const first = Math.max(0, start - offset)
  return (
    <div className="graph">
      <div className="graph-head">
        <div style={{ width: refWidth }}>
          Branch / tag
          <Splitter direction="x" label="Branch column width" value={refWidth} min={90} max={420} onChange={(v) => updateSettings({ refColumnWidth: v })} />
        </div>
        <div style={{ width: graphWidth }}>
          Graph
          <Splitter direction="x" label="Graph column width" value={graphWidth} min={56} max={700} onChange={(v) => updateSettings({ graphColumnWidth: v })} />
        </div>
        <div className="cell-message">Message</div>
        {columns.author && <div className="cell-author">Author</div>}
        {columns.date && <div className="cell-date">Date</div>}
        {columns.sha && <div className="cell-sha">SHA</div>}
      </div>
      <div
        className="scroll graph-rows"
        ref={ref}
        role="listbox"
        aria-label="Commits"
        aria-multiselectable="true"
        tabIndex={0}
        onScroll={handleScroll}
        onClick={(event) => {
          const sha = shaAt(event)
          if (sha) select(path, sha, event.shiftKey ? 'range' : event.metaKey || event.ctrlKey ? 'toggle' : 'replace')
        }}
        onContextMenu={(event) => {
          const sha = shaAt(event)
          if (!sha) return
          if (!selected.has(sha)) select(path, sha)
          if (sha === WIP) return openMenu(event, wipMenu(path))
          const shas = selected.has(sha) ? selection : [sha]
          const repo = getRepo(path)
          openMenu(event, commitMenu(path, shas.flatMap((s) => repo?.commits[repo.rowOf.get(s) ?? -1] ?? [])))
        }}
      >
        <div style={{ height: total * ROW, position: 'relative' }}>
          {wip && start === 0 && (
            <WipRow selected={selected.has(WIP)} dashed={meta.head.sha !== null && rowOf.has(meta.head.sha)} graphWidth={graphWidth} refWidth={refWidth} />
          )}
          {commits.slice(first, Math.max(first, end - offset)).map((commit, i) => {
            const index = first + i
            const row = layout.rows[index]
            if (!row) return null
            const match = search.matches.has(commit.sha)
            return (
              <CommitRow
                key={commit.sha}
                commit={commit}
                row={row}
                top={(index + offset) * ROW}
                labels={labels.get(commit.sha)}
                selected={selected.has(commit.sha)}
                match={match}
                dim={search.results !== null && !match}
                isHead={commit.sha === meta.head.sha}
                path={path}
                graphWidth={graphWidth}
                refWidth={refWidth}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}
