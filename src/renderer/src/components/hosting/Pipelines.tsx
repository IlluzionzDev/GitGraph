import { CirclePlay, ExternalLink } from 'lucide-react'
import { memo, useEffect } from 'react'
import { isActive, type Pipeline, type PipelinePage, type PipelineQuery, type Project } from '../../../../shared/provider'
import { useRowWindow } from '../../lib/useRowWindow'
import { openLink } from '../../store/actions'
import { openPipeline, patchHosted, useHosted, useList, type Host } from '../../store/hosting'
import { useApp, useRepo, useRepoPath } from '../../store/state'
import { updateSettings } from '../../store/ui'
import { Empty, IconButton, Splitter } from '../bits'
import { Ago, Elapsed, Outdated, Problem, ProjectPicker, RefreshButton, RunIcon, Segmented, WithHost } from './parts'
import { PipelineView } from './PipelineView'
import './hosting.css'

const ROW = 56
const PAGE = 30

const setQuery = (path: string, patch: Partial<PipelineQuery>): void =>
  patchHosted(path, ({ pipelineQuery }) => ({ pipelineQuery: { ...pipelineQuery, ...patch }, pipeline: null }))

const PipelineRow = memo(function PipelineRow({ pipeline, top, selected }: { pipeline: Pipeline; top: number; selected: boolean }) {
  const path = useRepoPath()
  const { id, title, workflow, number, state, branch, startedAt, finishedAt, createdAt, now } = pipeline
  return (
    <button type="button" className={`pipeline-row ${selected ? 'is-selected' : ''}`} role="listitem" aria-current={selected ? 'true' : undefined} style={{ top, height: ROW }} onClick={() => openPipeline(path, id)}>
      <RunIcon state={state} size={17} />
      <span className="pull-text">
        <span className="ellipsis">{title}</span>
        {now ? (
          <span className="pipeline-now ellipsis">{now.job}{now.step && ` › ${now.step}`}</span>
        ) : (
          <span className="muted ellipsis">{workflow} #{number}{branch && ` · ${branch}`}</span>
        )}
      </span>
      <span className="pipeline-times muted">
        <Ago at={createdAt} />
        {now ? <span>{now.done} of {now.total} jobs</span> : state === 'queued' || state === 'waiting' ? null : <Elapsed from={startedAt} to={finishedAt} />}
      </span>
      {now && now.total > 0 && <i className="pipeline-progress" style={{ width: `${(now.done / now.total) * 100}%` }} />}
    </button>
  )
})

function List({ host, query }: { host: Host; query: PipelineQuery }) {
  const what = `pipelines:${JSON.stringify(query)}`
  const { value: page, error, readTo } = useList<PipelinePage>(host, what, (api, count, known) => api.pipelines(query, count, known), (value) =>
    value?.pipelines.some(({ state }) => isActive(state)) ? 10_000 : 30_000
  )
  const chosen = useRepo((r) => r.hosted.pipeline)
  const pipelines = page?.pipelines ?? []
  const { ref, start, end, height, onScroll } = useRowWindow(pipelines.length, ROW)
  const width = useApp((s) => s.settings.pipelineListWidth)

  const more = page?.hasMore === true && end >= pipelines.length - 6
  useEffect(() => {
    if (more) readTo(pipelines.length + PAGE)
  }, [more, readTo, pipelines.length])

  if (!page) return error ? <Problem error={error} /> : <div className="empty" role="status">Loading pipelines</div>
  const open = chosen ?? (pipelines[0] ? { id: pipelines[0].id, job: null } : null)
  if (!open) {
    return (
      <Empty title="No pipelines">
        <p>{query.workflow || query.branch || query.state !== 'all' ? 'None are like this.' : 'GitHub Actions has not run anything for this project yet.'}</p>
      </Empty>
    )
  }
  return (
    <div className="pipelines">
      <div className="pipeline-side" style={{ width }}>
        <Outdated error={error} />
        <div className="scroll pipeline-list" ref={ref} onScroll={onScroll} role="list" aria-label="Pipelines">
          <div style={{ height, position: 'relative' }}>
            {pipelines.slice(start, end).map((pipeline, i) => (
              <PipelineRow key={pipeline.id} pipeline={pipeline} top={(start + i) * ROW} selected={pipeline.id === open.id} />
            ))}
          </div>
        </div>
      </div>
      <Splitter direction="x" label="Width of the list" value={width} min={240} max={640} onChange={(value) => updateSettings({ pipelineListWidth: value })} />
      <PipelineView key={open.id} host={host} id={open.id} job={open.job} />
    </div>
  )
}

function Filters({ host, query }: { host: Host; query: PipelineQuery }) {
  const path = useRepoPath()
  const branch = useRepo((r) => r.meta.head.branch)
  const { value: workflows } = useHosted(host, 'workflows', (api, known) => api.workflows(known), () => 10 * 60_000)
  return (
    <>
      <select aria-label="Workflow" value={query.workflow ?? ''} onChange={(event) => setQuery(path, { workflow: Number(event.target.value) || null })}>
        <option value="">All workflows</option>
        {workflows?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Branch" value={query.branch ?? ''} onChange={(event) => setQuery(path, { branch: event.target.value || null })}>
        <option value="">All branches</option>
        {branch && <option value={branch}>{branch}</option>}
        {query.branch && query.branch !== branch && <option value={query.branch}>{query.branch}</option>}
      </select>
      <Segmented label="State" value={query.state} options={[['all', 'All'], ['running', 'Running'], ['failed', 'Failed']]} onChange={(state) => setQuery(path, { state })} />
    </>
  )
}

function Page({ host, projects }: { host: Host; projects: Project[] }) {
  const query = useRepo((r) => r.hosted.pipelineQuery)
  return (
    <div className="hosted">
      <header className="hosted-head">
        <CirclePlay size={17} />
        <h1>Pipelines</h1>
        <ProjectPicker host={host} projects={projects} />
        <span className="spacer" />
        <Filters key={host.key} host={host} query={query} />
        <RefreshButton />
        <IconButton label="Open on GitHub" onClick={() => openLink(`${host.project.url}/actions`)}><ExternalLink size={15} /></IconButton>
      </header>
      <List key={host.key} host={host} query={query} />
    </div>
  )
}

/** What GitHub Actions has run for a repository. */
export default function Pipelines() {
  return <WithHost>{(host, projects) => <Page host={host} projects={projects} />}</WithHost>
}
