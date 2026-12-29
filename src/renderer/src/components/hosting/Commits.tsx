import type { PullCommit, PullDetails } from '../../../../shared/provider'
import { shortSha } from '../../lib/format'
import { openPull, useHosted, type Host } from '../../store/hosting'
import { Ago, Face, Outdated, Problem, RunIcon } from './parts'

/** The commits of a pull request, newest first. */
export function CommitList({ commits, total, onOpen }: { commits: PullCommit[]; total: number; onOpen: (sha: string) => void }) {
  return (
    <>
      {commits.map(({ sha, subject, author, avatar, at, checks }) => (
        <button key={sha} type="button" className="pull-commit" onClick={() => onOpen(sha)}>
          <Face person={{ login: author, avatar }} size={26} />
          <span className="pull-text">
            <span className="ellipsis">{subject}</span>
            <span className="muted">{author} · <Ago at={at} /></span>
          </span>
          {checks && <RunIcon state={checks} />}
          <code className="muted">{shortSha(sha)}</code>
        </button>
      ))}
      {total > commits.length && <p className="muted timeline-note">These are the last {commits.length} of {total} commits.</p>}
    </>
  )
}

export function Commits({ host, pull }: { host: Host; pull: PullDetails }) {
  const { number, commits: total } = pull
  const { value: commits, error } = useHosted(host, `pull:${number}:commits`, (api, known) => api.pullCommits(number, known), () => 30_000)
  if (!commits) return error ? <Problem error={error} /> : <div className="empty" role="status">Loading commits</div>
  return (
    <div className="scroll pull-commits">
      <Outdated error={error} />
      <CommitList commits={commits} total={total} onOpen={(commit) => openPull(host.path, number, { tab: 'files', commit, file: null })} />
    </div>
  )
}
