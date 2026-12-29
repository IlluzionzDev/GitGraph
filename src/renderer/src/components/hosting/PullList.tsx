import { ExternalLink, GitPullRequest, MessageSquare, Plus, Search, X } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import type { Project, PullPage, PullQuery, PullSummary } from '../../../../shared/provider'
import { plural } from '../../lib/format'
import { useRowWindow } from '../../lib/useRowWindow'
import { openLink } from '../../store/actions'
import { commandKeys } from '../../store/commands'
import { openPull, patchHosted, useList, writePull, type Host } from '../../store/hosting'
import { useRepo, useRepoPath } from '../../store/state'
import { Empty, IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Ago, Face, Label, Outdated, Problem, ProjectPicker, PullIcon, RefreshButton, RunIcon, Segmented, VerdictBadge } from './parts'

const ROW = 58
const PAGE = 50
/** A pause in typing before GitHub is asked. It allows 30 searches a minute. */
const PAUSE = 350

const setQuery = (path: string, patch: Partial<PullQuery>): void => patchHosted(path, ({ pullQuery }) => ({ pullQuery: { ...pullQuery, ...patch } }))

const PullRow = memo(function PullRow({ pull, top }: { pull: PullSummary; top: number }) {
  const path = useRepoPath()
  const { number, title, state, author, createdAt, updatedAt, base, head, fork, labels, comments, checks, verdict } = pull
  return (
    <button type="button" className="pull-row" role="listitem" style={{ top, height: ROW }} onClick={() => openPull(path, number, { tab: 'overview' })}>
      <PullIcon state={state} />
      <span className="pull-text">
        <span className="pull-title">
          <span className="ellipsis">{title}</span>
          {labels.map((label) => <Label key={label.name} {...label} />)}
        </span>
        <span className="pull-sub muted">
          <span>#{number}</span>
          <Face person={author} size={15} />
          <span className="ellipsis">{author.login} opened it <Ago at={createdAt} /></span>
          <span className="pull-branches ellipsis">{fork ? `${fork}:${head}` : head} → {base}</span>
        </span>
      </span>
      <span className="pull-verdict">{verdict && <VerdictBadge verdict={verdict} />}</span>
      <span className="pull-checks">{checks && <RunIcon state={checks} />}</span>
      <span className="pull-comments count">{comments > 0 && <><MessageSquare size={13} /> {comments}</>}</span>
      <span className="pull-updated muted"><Ago at={updatedAt} /></span>
    </button>
  )
})

function SearchPulls({ query }: { query: PullQuery }) {
  const path = useRepoPath()
  const [text, setText] = useState(query.text)
  useEffect(() => {
    if (text === query.text) return
    const timer = setTimeout(() => setQuery(path, { text }), PAUSE)
    return () => clearTimeout(timer)
  }, [text, query.text, path])
  const clear = (): void => {
    setText('')
    setQuery(path, { text: '' })
  }
  return (
    <div className="search" role="search">
      <Search size={14} />
      <input
        data-search
        value={text}
        placeholder="Find pull requests"
        aria-label="Find pull requests"
        spellCheck={false}
        {...tip('Find pull requests', { text: 'Words, a number, or anything GitHub understands, such as:\nauthor:mia\nlabel:bug\nbase:main', keys: commandKeys('hosted.search') })}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') setQuery(path, { text })
          if (event.key !== 'Escape') return
          event.stopPropagation()
          clear()
          event.currentTarget.blur()
        }}
      />
      {text && <IconButton label="Clear search" onClick={clear}><X size={14} /></IconButton>}
    </div>
  )
}

const NOTHING: Record<PullQuery['who'], string> = {
  all: 'There are no pull requests like this.',
  mine: 'You have not opened any like this.',
  review: 'Nobody is waiting for your review.'
}

function NewButton() {
  const path = useRepoPath()
  return (
    <button type="button" className="button is-primary" {...tip('New pull request', { text: 'Asks for a branch to be merged into another one.', keys: commandKeys('pull.new') })} onClick={() => writePull(path)}>
      <Plus size={14} /> New
    </button>
  )
}

function Pulls({ host, query }: { host: Host; query: PullQuery }) {
  const what = `pulls:${JSON.stringify(query)}`
  const { value: current, error, readTo } = useList<PullPage>(host, what, (api, count, known) => api.pulls(query, count, known), () => 30_000)
  // While another list is on its way, the one before it stays.
  const [last, setLast] = useState(current)
  if (current && current !== last) setLast(current)
  const value = current ?? last
  const pulls = value?.pulls ?? []
  const { ref, start, end, height, onScroll } = useRowWindow(pulls.length, ROW)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [what, ref])

  // Reads the next page just before it is needed.
  const more = current?.hasMore === true && end >= pulls.length - 10
  useEffect(() => {
    if (more) readTo(pulls.length + PAGE)
  }, [more, readTo, pulls.length])

  if (!current && error) return <Problem error={error} />
  if (!value) return <div className="empty" role="status">Loading pull requests</div>
  if (pulls.length === 0) {
    return (
      <Empty title="No pull requests">
        <p>{query.text ? 'Nothing matches this search.' : NOTHING[query.who]}</p>
      </Empty>
    )
  }
  return (
    <>
      <Outdated error={error} />
      <div className={`scroll pull-list ${current ? '' : 'is-stale'}`} ref={ref} onScroll={onScroll} role="list" aria-label="Pull requests">
        <div style={{ height, position: 'relative' }}>
          {pulls.slice(start, end).map((pull, i) => <PullRow key={pull.number} pull={pull} top={(start + i) * ROW} />)}
        </div>
      </div>
      <footer className="list-foot muted">
        {plural(value.total, 'pull request')}
        {value.hasMore && ` · ${pulls.length} loaded`}
      </footer>
    </>
  )
}

export function PullList({ host, projects }: { host: Host; projects: Project[] }) {
  const path = useRepoPath()
  const query = useRepo((r) => r.hosted.pullQuery)
  return (
    <div className="hosted">
      <header className="hosted-head">
        <GitPullRequest size={17} />
        <h1>Pull requests</h1>
        <ProjectPicker host={host} projects={projects} />
        <span className="spacer" />
        <Segmented label="State" value={query.state} options={[['open', 'Open'], ['merged', 'Merged'], ['closed', 'Closed']]} onChange={(state) => setQuery(path, { state })} />
        <Segmented label="Whose" value={query.who} options={[['all', 'All'], ['mine', 'Mine'], ['review', 'To review']]} onChange={(who) => setQuery(path, { who })} />
        <SearchPulls key={host.key} query={query} />
        <RefreshButton />
        <IconButton label="Open on GitHub" onClick={() => openLink(`${host.project.url}/pulls`)}><ExternalLink size={15} /></IconButton>
        <NewButton />
      </header>
      <Pulls key={host.key} host={host} query={query} />
    </div>
  )
}
