import { useEffect, useLayoutEffect, useMemo, type MouseEvent } from 'react'
import { useRowWindow } from '../../lib/useRowWindow'
import { commitMenu, wipMenu } from '../../store/menus'
import { registerReveal, select } from '../../store/navigate'
import { loadMore } from '../../store/refresh'
import { WIP, getRepo, hasWipRow, useApp, useRepo, useRepoPath } from '../../store/state'
import { onTabClosed } from '../../store/tabs'
import { openMenu, updateSettings } from '../../store/ui'
import { Empty, Splitter } from '../bits'
import { buildLabels } from './labels'
import { ROW } from './Lines'
import { CommitRow, WipRow } from './rows'

/** Where each repository was scrolled to, for coming back from a diff or another tab. */
const scrollPositions = new Map<string, number>()
onTabClosed((path) => scrollPositions.delete(path))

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
            const row = layout.rowAt(index)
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
