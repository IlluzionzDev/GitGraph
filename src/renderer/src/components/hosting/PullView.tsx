import { ArrowLeft, ArrowRight, Copy, EllipsisVertical, ExternalLink, MonitorDown } from 'lucide-react'
import type { PullDetails, PullPage, PullSummary } from '../../../../shared/provider'
import { live } from '../../lib/live'
import { checkoutPull, openLink, sendReview, setPullState } from '../../store/actions'
import { patchHosted, usePull, type Host } from '../../store/hosting'
import { useRepo, type MenuItem, type PullPlace } from '../../store/state'
import { copy, openMenuBelow } from '../../store/ui'
import { IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Commits } from './Commits'
import { Files } from './Files'
import { Overview } from './Overview'
import { Ago, Outdated, Problem, PullBadge, RefreshButton } from './parts'
import { Tabs } from './Tabs'

const moreItems = (host: Host, pull: PullDetails): MenuItem[] => {
  const { state, can, url, head, number } = pull
  const items: MenuItem[] = [
    { label: 'Open on GitHub', icon: <ExternalLink size={14} />, run: () => openLink(url) },
    { label: 'Copy link', icon: <Copy size={14} />, run: () => void copy(url, `link to #${number}`) },
    { label: 'Copy branch name', icon: <Copy size={14} />, run: () => void copy(head, 'branch name') }
  ]
  const changes: MenuItem[] = [
    ...(state === 'open' && can.edit ? [{ label: 'Turn into a draft…', run: () => void setPullState(host, pull, 'draft') }] : []),
    ...(state === 'draft' && can.edit ? [{ label: 'Mark as ready…', run: () => void setPullState(host, pull, 'ready') }] : []),
    ...(can.close && (state === 'open' || state === 'draft') ? [{ label: 'Close…', danger: true, run: () => void setPullState(host, pull, 'closed') }] : []),
    ...(can.reopen && state === 'closed' ? [{ label: 'Reopen…', run: () => void setPullState(host, pull, 'open') }] : [])
  ]
  return changes.length ? [...items, 'separator', ...changes] : items
}

/** What the list knows about it, which is enough for the header until the rest is there. */
function useSummary(host: Host, number: number): PullSummary | null {
  const query = useRepo((r) => r.hosted.pullQuery)
  return live.get<PullPage>(`${host.key}pulls:${JSON.stringify(query)}`).value?.pulls.find((pull) => pull.number === number) ?? null
}

export function PullView({ host, place }: { host: Host; place: PullPlace }) {
  const { path } = host
  const { number, tab } = place
  const { value: pull, error } = usePull(host, number)
  const summary = useSummary(host, number)
  const known = pull ?? summary
  const back = (): void => patchHosted(path, { pull: null })

  return (
    <div className="hosted pull">
      <header className="pull-head">
        <IconButton label="Back to the list" command="pull.close" onClick={back}><ArrowLeft size={16} /></IconButton>
        <div className="pull-heading">
          <h1>{known ? known.title : `Pull request #${number}`} {known && <span className="muted">#{number}</span>}</h1>
          {known && (
            <div className="pull-meta">
              <PullBadge state={known.state} />
              <span className="branch-pair">
                <code className="ellipsis">{known.fork ? `${known.fork}:${known.head}` : known.head}</code>
                <ArrowRight size={13} aria-label="into" />
                <code className="ellipsis">{known.base}</code>
              </span>
              <span className="muted ellipsis">{known.author.login} · updated <Ago at={known.updatedAt} /></span>
            </div>
          )}
        </div>
        <RefreshButton />
        <button type="button" className="button" disabled={!pull} {...tip('Check out', { text: 'Puts the branch of this pull request in your working tree, so you can run it.' })} onClick={() => pull && void checkoutPull(host, pull)}>
          <MonitorDown size={14} /> Check out
        </button>
        <button type="button" className="button is-primary" disabled={!pull} {...tip('Review', { text: 'Approve it, ask for changes or only comment.' })} onClick={() => pull && void sendReview(host, pull)}>
          Review{pull?.pending ? ` (${pull.pending.comments})` : ''}
        </button>
        <IconButton label="More" disabled={!pull} onClick={(event) => pull && openMenuBelow(event.currentTarget, moreItems(host, pull))}><EllipsisVertical size={16} /></IconButton>
      </header>
      <Tabs tab={tab} onTab={(next) => patchHosted(path, { pull: { ...place, tab: next, thread: null } })} first="Overview" size={pull} />
      {pull && <Outdated error={error} />}
      {!pull ? (
        error ? <Problem error={error} /> : <div className="empty" role="status">Loading the pull request</div>
      ) : tab === 'files' ? (
        <Files host={host} pull={pull} place={place} />
      ) : tab === 'commits' ? (
        <Commits host={host} pull={pull} />
      ) : (
        <Overview host={host} pull={pull} />
      )}
    </div>
  )
}
