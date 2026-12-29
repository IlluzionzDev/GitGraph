import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CirclePause,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  RefreshCw,
  type LucideIcon
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Person, Project, PullState, RunState, Verdict } from '../../../../shared/provider'
import type { GitErrorInfo } from '../../../../shared/types'
import { duration, formatDate, fullDate } from '../../lib/format'
import { useNow } from '../../lib/live'
import { addRemote } from '../../store/actions'
import { patchHosted, refreshHosted, useHost, useProjects, type Host } from '../../store/hosting'
import { useApp, useRepoPath } from '../../store/state'
import { Avatar, Empty, IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Connect } from './Connect'

// ---- States ----------------------------------------------------------------------------------------

const RUNS: Record<RunState, { icon: LucideIcon; label: string }> = {
  passed: { icon: CircleCheck, label: 'Passed' },
  failed: { icon: CircleX, label: 'Failed' },
  running: { icon: LoaderCircle, label: 'Running' },
  waiting: { icon: CirclePause, label: 'Waiting for approval' },
  queued: { icon: CircleDashed, label: 'Queued' },
  cancelled: { icon: Ban, label: 'Cancelled' },
  skipped: { icon: CircleMinus, label: 'Skipped' },
  neutral: { icon: CircleMinus, label: 'Finished without a result' }
}

export const runLabel = (state: RunState): string => RUNS[state].label

export function RunIcon({ state, size = 15, label = RUNS[state].label }: { state: RunState; size?: number; label?: string }) {
  const { icon: Icon } = RUNS[state]
  // The graphics card can turn the box on its own. The drawing inside would be drawn again for every frame.
  return <span className={`run-icon is-${state} ${state === 'running' ? 'spin' : ''}`} role="img" aria-label={label} {...tip(label)}><Icon size={size} /></span>
}

const PULLS: Record<PullState, { icon: LucideIcon; label: string }> = {
  open: { icon: GitPullRequest, label: 'Open' },
  draft: { icon: GitPullRequestDraft, label: 'Draft' },
  merged: { icon: GitMerge, label: 'Merged' },
  closed: { icon: GitPullRequestClosed, label: 'Closed' }
}

export function PullIcon({ state, size = 16 }: { state: PullState; size?: number }) {
  const { icon: Icon, label } = PULLS[state]
  return <span className={`pull-icon is-${state}`} role="img" aria-label={label}><Icon size={size} /></span>
}

export function PullBadge({ state }: { state: PullState }) {
  const { icon: Icon, label } = PULLS[state]
  return <span className={`pull-badge is-${state}`}><Icon size={14} /> {label}</span>
}

const VERDICTS: Record<Verdict, string> = { approved: 'Approved', changes: 'Changes requested' }

export const VerdictBadge = ({ verdict }: { verdict: Verdict }) => <span className={`verdict is-${verdict}`}>{VERDICTS[verdict]}</span>

export function Label({ name, color }: { name: string; color: string }) {
  return <span className="label" style={{ ['--label' as string]: `#${color}` }}>{name}</span>
}

// ---- People and time -------------------------------------------------------------------------------

/** Someone's picture, or their initials when there is none. */
export function Face({ person: { login, avatar }, size = 20 }: { person: Person; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null)
  if (!avatar || broken === avatar) return <Avatar name={login} email={login} size={size} />
  return <img className="face" src={avatar} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(avatar)} />
}

/** When something happened, which stays right while it is on screen. */
export function Ago({ at }: { at: number }) {
  const relative = useApp((s) => s.settings.relativeDates)
  useNow(30_000, relative)
  return <time {...(relative && tip(fullDate(at), { slow: true }))}>{formatDate(at, relative)}</time>
}

/** How long something took, or has been running until now. */
export function Elapsed({ from, to }: { from: number | null; to: number | null }) {
  const now = useNow(1000, from !== null && to === null)
  return from === null ? null : <span className="elapsed">{duration((to ?? now) - from)}</span>
}

// ---- Controls --------------------------------------------------------------------------------------

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>{text}</button>
      ))}
    </div>
  )
}

/** Reads everything on screen again. */
export function RefreshButton() {
  const path = useRepoPath()
  const [busy, setBusy] = useState(false)
  return (
    <IconButton
      label="Refresh"
      hint="This also happens by itself while you are looking."
      command="repo.refresh"
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void refreshHosted(path).finally(() => setBusy(false))
      }}
    >
      <RefreshCw size={15} className={busy ? 'spin' : ''} />
    </IconButton>
  )
}

/** The name of the project, or a choice between them when there are several remotes. */
export function ProjectPicker({ host, projects }: { host: Host; projects: Project[] }) {
  const { slug } = host.project
  if (projects.length < 2) return <span className="muted ellipsis">{slug}</span>
  return (
    <select
      className="is-quiet"
      aria-label="Project"
      value={slug}
      onChange={(event) => patchHosted(host.path, { slug: event.target.value, pull: null, pipeline: null })}
    >
      {projects.map((project) => <option key={project.slug} value={project.slug}>{project.slug} ({project.remote})</option>)}
    </select>
  )
}

// ---- Problems --------------------------------------------------------------------------------------

/** Shown when there is nothing to show because of a problem. */
export function Problem({ error }: { error: GitErrorInfo }) {
  const path = useRepoPath()
  if (error.code === 'signed-out') return <Connect message={error.message} />
  return (
    <Empty title={error.code === 'offline' ? 'GitHub cannot be reached' : 'This could not be loaded'}>
      <p>{error.message}</p>
      <button type="button" className="button" onClick={() => void refreshHosted(path)}>Try again</button>
    </Empty>
  )
}

/** Shown above what was there before a problem. */
export function Outdated({ error }: { error: GitErrorInfo | null }) {
  const path = useRepoPath()
  if (!error) return null
  return (
    <div className="outdated" role="status">
      <CircleAlert size={14} />
      <span className="ellipsis">{error.message}</span>
      <span className="muted">This may be out of date.</span>
      <button type="button" className="text-button" onClick={() => void refreshHosted(path)}>Try again</button>
    </div>
  )
}

/** Finds the project that this repository belongs to, and says so when there is none. */
export function WithHost({ children }: { children: (host: Host, projects: Project[]) => ReactNode }) {
  const path = useRepoPath()
  const projects = useProjects()
  const host = useHost(projects)
  if (host) return children(host, projects!)
  if (!projects) return <div className="empty" />
  return (
    <Empty title="This repository is not on GitHub">
      <p>None of its remotes lead to GitHub, which is the only service that GitGraph can show pull requests and pipelines of so far.</p>
      <button type="button" className="button" onClick={() => void addRemote(path)}>Add a remote</button>
    </Empty>
  )
}
