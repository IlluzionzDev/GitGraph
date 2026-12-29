import { Ban, ExternalLink, GitBranch, GitCommitHorizontal, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { isActive, type Job, type PipelineDetails, type Step } from '../../../../shared/provider'
import { plural, shortSha } from '../../lib/format'
import { cancelRun, openLink, rerun } from '../../store/actions'
import { openPipeline, useHosted, type Host } from '../../store/hosting'
import { goToCommit } from '../../store/navigate'
import { Empty, IconButton } from '../bits'
import { tip } from '../Tooltip'
import { LogView } from './LogView'
import { Ago, Elapsed, Face, Outdated, Problem, RunIcon, runLabel } from './parts'

/** The job that says the most: the one that failed, or the one that is busy. */
const firstToShow = (jobs: Job[]): Job | undefined =>
  jobs.find((job) => job.state === 'failed') ?? jobs.find((job) => job.state === 'running') ?? jobs[0]

function JobLog({ host, job, target }: { host: Host; job: Job; target: { at: number } | null }) {
  // A log does not change any more once it is there.
  const { value: log, error } = useHosted(host, `log:${job.id}`, async (api) => ({ version: '', value: await api.jobLog(job.id) }), () => Infinity)
  if (log === null) return error ? <Problem error={error} /> : <div className="empty" role="status">Loading the log</div>
  return log.trim() ? <LogView text={log} target={target} /> : <Empty title="This job wrote nothing" />
}

function StepRow({ step, onOpen }: { step: Step; onOpen: (() => void) | null }) {
  const { name, state, startedAt, finishedAt } = step
  return (
    <button type="button" className={`step-row is-${state}`} disabled={!onOpen} onClick={onOpen ?? undefined}>
      <RunIcon state={state} size={14} />
      <span className="ellipsis">{name}</span>
      {state !== 'skipped' && <Elapsed from={startedAt} to={finishedAt} />}
    </button>
  )
}

function JobView({ host, job }: { host: Host; job: Job }) {
  const [target, setTarget] = useState<{ at: number } | null>(null)
  const active = isActive(job.state)
  const showLog = !active && job.state !== 'skipped'
  return (
    <section className="job" aria-label={job.name}>
      <header className="view-head">
        <RunIcon state={job.state} />
        <div className="view-title"><span className="ellipsis">{job.name}</span></div>
        <span className="spacer" />
        <Elapsed from={job.startedAt} to={job.finishedAt} />
        {job.url && <IconButton label="Open on GitHub" onClick={() => openLink(job.url)}><ExternalLink size={14} /></IconButton>}
      </header>
      {job.steps.length > 0 && (
        <div className={`scroll steps ${showLog ? 'is-short' : ''}`} role="list" aria-label="Steps">
          {job.steps.map((step) => (
            <StepRow key={step.number} step={step} onOpen={showLog && step.startedAt !== null ? () => setTarget({ at: step.startedAt! }) : null} />
          ))}
        </div>
      )}
      {active && (
        <p className="job-note muted">
          {job.steps.length === 0 && `${runLabel(job.state)}. `}The log is there once the job is done. <button type="button" className="text-button" onClick={() => openLink(job.url)}>Follow it on GitHub</button>
        </p>
      )}
      {showLog && <JobLog key={job.id} host={host} job={job} target={target} />}
      {job.state === 'skipped' && <Empty title="This job was skipped" />}
    </section>
  )
}

function Head({ host, pipeline }: { host: Host; pipeline: PipelineDetails }) {
  const { state, title, workflow, number, attempt, branch, sha, actor, event, startedAt, finishedAt, url, jobs } = pipeline
  const active = isActive(state)
  const failed = jobs.some((job) => job.state === 'failed' || job.state === 'cancelled')
  return (
    <header className="pull-head">
      <RunIcon state={state} size={20} />
      <div className="pull-heading">
        <h1>{title}</h1>
        <div className="pull-meta muted">
          <span className="ellipsis">{workflow} #{number}{attempt > 1 && `, attempt ${attempt}`}</span>
          {branch && <span className="meta-item"><GitBranch size={12} /> <span className="ellipsis">{branch}</span></span>}
          <button type="button" className="sha-button" {...tip('Show this commit in the graph')} onClick={() => void goToCommit(host.path, sha)}><GitCommitHorizontal size={12} /> {shortSha(sha)}</button>
          <span className="meta-item"><Face person={actor} size={15} /> <span className="ellipsis">{actor.login}, on {event.replaceAll('_', ' ')}</span></span>
          <Ago at={startedAt} />
          <Elapsed from={startedAt} to={finishedAt} />
        </div>
      </div>
      {active ? (
        <button type="button" className="button" onClick={() => void cancelRun(host, pipeline)}><Ban size={14} /> Cancel</button>
      ) : (
        <>
          {failed && <button type="button" className="button is-primary" onClick={() => void rerun(host, pipeline, 'failed')}><RotateCcw size={14} /> Run failed jobs again</button>}
          <button type="button" className="button" onClick={() => void rerun(host, pipeline, 'all')}><RotateCcw size={14} /> Run all again</button>
        </>
      )}
      <IconButton label="Open on GitHub" onClick={() => openLink(url)}><ExternalLink size={15} /></IconButton>
    </header>
  )
}

export function PipelineView({ host, id, job: chosen }: { host: Host; id: number; job: number | null }) {
  const { value: pipeline, error } = useHosted(host, `pipeline:${id}`, (api, known) => api.pipeline(id, known), (value) => (value && isActive(value.state) ? 5000 : 30_000))
  if (!pipeline) return error ? <Problem error={error} /> : <div className="empty" role="status">Loading the pipeline</div>
  const { jobs, state } = pipeline
  const job = jobs.find((one) => one.id === chosen) ?? firstToShow(jobs)
  const done = jobs.filter((one) => !isActive(one.state)).length
  return (
    <div className="pipeline">
      <Head host={host} pipeline={pipeline} />
      <Outdated error={error} />
      {!job ? (
        <Empty title={isActive(state) ? 'Waiting to start' : 'This pipeline has no jobs'}>
          {state === 'failed' && <p>GitHub could not start it. This usually means that there is a mistake in the workflow file.</p>}
        </Empty>
      ) : (
        <div className="jobs">
          <nav className="scroll job-list" aria-label="Jobs">
            <p className="muted">{isActive(state) ? `${done} of ${plural(jobs.length, 'job')} done` : plural(jobs.length, 'job')}</p>
            {jobs.map((one) => {
              const step = one.state === 'running' ? one.steps.find((it) => it.state === 'running') : undefined
              return (
                <button key={one.id} type="button" className={`job-row ${one === job ? 'is-selected' : ''}`} aria-current={one === job ? 'true' : undefined} onClick={() => openPipeline(host.path, id, one.id)}>
                  <RunIcon state={one.state} />
                  <span className="pull-text">
                    <span className="ellipsis">{one.name}</span>
                    {step && <span className="muted ellipsis">{step.name}</span>}
                  </span>
                  <Elapsed from={one.startedAt} to={one.finishedAt} />
                </button>
              )
            })}
          </nav>
          <JobView key={job.id} host={host} job={job} />
        </div>
      )}
    </div>
  )
}
