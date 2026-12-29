import type { Job, Pipeline, PipelineQuery, RunState, Step } from '../../shared/provider'
import { isActive } from '../../shared/provider'
import { person, seconds } from './pulls'
import { runState } from './state'

type RawActor = { login: string; avatar_url: string } | null

export interface RawRun {
  id: number
  name: string | null
  display_title: string
  event: string
  status: string
  conclusion: string | null
  head_branch: string | null
  head_sha: string
  run_number: number
  run_attempt?: number
  created_at: string
  updated_at: string
  run_started_at?: string
  html_url: string
  actor: RawActor
  triggering_actor?: RawActor
}

interface RawStep {
  number: number
  name: string
  status: string
  conclusion: string | null
  started_at?: string | null
  completed_at?: string | null
}

export interface RawJob extends Omit<RawStep, 'number'> {
  id: number
  html_url: string | null
  steps?: RawStep[]
}

const time = (date: string | null | undefined): number | null => (date ? seconds(date) : null)

function toStep(raw: RawStep): Step {
  const state = runState(raw.status, raw.conclusion)
  return { number: raw.number, name: raw.name, state, startedAt: time(raw.started_at), finishedAt: time(raw.completed_at) }
}

export function toJob(raw: RawJob): Job {
  const { number: _none, ...rest } = toStep({ ...raw, number: 0 })
  return {
    ...rest,
    // Until it has a machine to run on, GitHub gives the time it was added.
    startedAt: rest.state === 'queued' || rest.state === 'waiting' ? null : rest.startedAt,
    id: raw.id,
    url: raw.html_url ?? '',
    steps: (raw.steps ?? []).map(toStep)
  }
}

export const isBusy = (run: RawRun): boolean => isActive(runState(run.status, run.conclusion))

/** Says where a pipeline has got to, from the job that is busy. */
export function whereNow(jobs: Job[]): Pipeline['now'] {
  const job = jobs.find((one) => one.state === 'running')
  if (!job) return null
  const step = job.steps.find((one) => one.state === 'running')
  return { job: job.name, step: step?.name ?? null, done: jobs.filter((one) => !isActive(one.state)).length, total: jobs.length }
}

export function toPipeline(raw: RawRun, now: Pipeline['now'] = null): Pipeline {
  const state: RunState = runState(raw.status, raw.conclusion)
  const actor = raw.triggering_actor ?? raw.actor
  return {
    id: raw.id,
    number: raw.run_number,
    attempt: raw.run_attempt ?? 1,
    title: raw.display_title,
    workflow: raw.name ?? 'Workflow',
    event: raw.event,
    state,
    branch: raw.head_branch,
    sha: raw.head_sha,
    actor: person(actor && { login: actor.login, avatarUrl: actor.avatar_url }),
    createdAt: seconds(raw.created_at),
    startedAt: seconds(raw.run_started_at ?? raw.created_at),
    finishedAt: isActive(state) ? null : seconds(raw.updated_at),
    url: raw.html_url,
    now
  }
}

/** The address of one page of pipelines. */
export function pipelinesPath(slug: string, { workflow, branch, state }: PipelineQuery, page: number, size: number): string {
  const query = new URLSearchParams({ per_page: String(size), page: String(page), exclude_pull_requests: 'true' })
  if (branch) query.set('branch', branch)
  if (state !== 'all') query.set('status', state === 'running' ? 'in_progress' : 'failure')
  return `repos/${slug}/actions/${workflow === null ? '' : `workflows/${workflow}/`}runs?${query}`
}
