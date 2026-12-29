import { Check, CircleAlert, CircleCheck, CircleX, Clock, ExternalLink, GitCommitHorizontal, GitMerge, MessageSquare, TriangleAlert } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { isActive, type Check as CheckRun, type Conversation, type Person, type PullDetails, type PullEvent, type Reviewer, type Thread, type TimelineItem } from '../../../../shared/provider'
import { plural, shortSha } from '../../lib/format'
import { commentOn, discardReview, mergePull, openLink, sendReview, setPullState } from '../../store/actions'
import { openPipeline, openPull, useConversation, type Host } from '../../store/hosting'
import { tip } from '../Tooltip'
import { Composer } from './Composer'
import { Ago, Elapsed, Face, Label, Outdated, Problem, RunIcon, runLabel } from './parts'
import { RichText } from './RichText'
import { ThreadView } from './ThreadView'

// ---- Timeline --------------------------------------------------------------------------------------

function Card({ author, verb, at, html, host, tone = '' }: { author: Person; verb: string; at: number; html: string; host: Host; tone?: string }) {
  return (
    <article className={`card ${tone}`}>
      <header>
        <Face person={author} size={22} />
        <span className="ellipsis"><b>{author.login}</b> {verb} <span className="muted"><Ago at={at} /></span></span>
      </header>
      {html && <RichText html={html} host={host} />}
    </article>
  )
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <div className="timeline-line"><span className="timeline-icon">{icon}</span><span className="timeline-text">{children}</span></div>
}

const REVIEWS = {
  approved: { verb: 'approved this', tone: 'is-good' },
  changes: { verb: 'asked for changes', tone: 'is-bad' },
  commented: { verb: 'reviewed this', tone: '' },
  dismissed: { verb: 'reviewed this, which was dismissed since,', tone: '' }
} as const

const EVENTS: Record<PullEvent, (detail: string | null) => string> = {
  merged: (into) => `merged this${into ? ` into ${into}` : ''}`,
  closed: () => 'closed this',
  reopened: () => 'reopened this',
  ready: () => 'marked this as ready for review',
  draft: () => 'turned this into a draft',
  'review-requested': (who) => `asked ${who ?? 'someone'} for a review`,
  renamed: (title) => `changed the title to “${title}”`,
  'force-pushed': (sha) => `force-pushed${sha ? ` to ${sha}` : ''}`
}

function Item({ item, host, pull }: { item: TimelineItem; host: Host; pull: PullDetails }) {
  if (item.kind === 'comment') return <Card {...item} host={host} verb="commented" />
  if (item.kind === 'review') return <Card {...item} host={host} {...REVIEWS[item.state]} />
  if (item.kind === 'event') {
    return (
      <Line icon={item.event === 'merged' ? <GitMerge size={13} /> : <i />}>
        {item.author && <b>{item.author.login}</b>} {EVENTS[item.event](item.detail)} <span className="muted"><Ago at={item.at} /></span>
      </Line>
    )
  }
  return (
    <div className="timeline-commits">
      {item.commits.map(({ sha, subject, author }) => (
        <Line key={sha} icon={<GitCommitHorizontal size={13} />}>
          <button type="button" className="timeline-commit" onClick={() => openPull(host.path, pull.number, { tab: 'files', commit: sha, file: null })}>
            <span className="ellipsis">{subject}</span>
            <span className="muted">{author}</span>
            <code className="muted">{shortSha(sha)}</code>
          </button>
        </Line>
      ))}
    </div>
  )
}

/** Puts every conversation about lines below the review it was started in. */
function groupThreads({ items, threads }: Conversation): { byReview: Map<string, Thread[]>; pending: Thread[]; earlier: Thread[] } {
  const reviews = new Set(items.flatMap((item) => (item.kind === 'review' ? [item.id] : [])))
  const byReview = new Map<string, Thread[]>()
  const pending: Thread[] = []
  const earlier: Thread[] = []
  for (const thread of threads) {
    if (thread.comments[0]?.pending) pending.push(thread)
    else if (thread.review && reviews.has(thread.review)) byReview.set(thread.review, [...(byReview.get(thread.review) ?? []), thread])
    else earlier.push(thread)
  }
  return { byReview, pending, earlier }
}

function Timeline({ host, pull }: { host: Host; pull: PullDetails }) {
  const { value: talk, error } = useConversation(host, pull.number)
  const groups = useMemo(() => talk && groupThreads(talk), [talk])
  const show = (threads: Thread[]): ReactNode => threads.map((thread) => <ThreadView key={thread.id} host={host} pull={pull} thread={thread} standalone />)
  return (
    <>
      <Card author={pull.author} verb="opened this" at={pull.createdAt} html={pull.html || '<p><em>There is no description.</em></p>'} host={host} />
      {!talk && (error ? <Problem error={error} /> : <p className="muted timeline-note" role="status">Loading the conversation</p>)}
      {talk && groups && (
        <>
          <Outdated error={error} />
          {talk.cut && (
            <p className="muted timeline-note">
              Only the last part is shown here. <button type="button" className="text-button" onClick={() => openLink(pull.url)}>See all of it on GitHub</button>
            </p>
          )}
          {show(groups.earlier)}
          {talk.items.map((item) => (
            <div key={item.id} className="timeline-item">
              <Item item={item} host={host} pull={pull} />
              {item.kind === 'review' && show(groups.byReview.get(item.id) ?? [])}
            </div>
          ))}
          {pull.pending && (
            <section className="pending" aria-label="Your review">
              <header>
                <MessageSquare size={15} />
                <span><b>Your review has not been sent.</b> <span className="muted">Only you can see {plural(pull.pending.comments, 'comment')}.</span></span>
                <span className="spacer" />
                <button type="button" className="button is-small" onClick={() => void discardReview(host, pull)}>Discard</button>
                <button type="button" className="button is-small is-primary" onClick={() => void sendReview(host, pull)}>Send review</button>
              </header>
              {show(groups.pending)}
            </section>
          )}
          <Composer
            id={`${host.key}${pull.number}`}
            label="Write a comment"
            placeholder="Write a comment"
            submit="Comment"
            onSend={(text) => commentOn(host, pull, text)}
          />
        </>
      )}
    </>
  )
}

// ---- State -----------------------------------------------------------------------------------------

interface Verdict {
  icon: ReactNode
  tone: string
  title: string
  text: string
}

/** Says whether this can be merged, and if not, what is in the way. */
function mergeVerdict(pull: PullDetails): Verdict {
  const { merge, needsReview, verdict, checks, state } = pull
  const wait = { icon: <Clock size={16} />, tone: 'is-waiting' }
  const stop = { icon: <CircleX size={16} />, tone: 'is-bad' }
  if (state === 'draft') return { ...wait, title: 'Still a draft', text: 'Mark it as ready once others can review it.' }
  if (merge === 'conflicts') return { ...stop, title: 'Has conflicts', text: `Merge ${pull.base} into ${pull.head} and resolve them first.` }
  if (merge === 'unknown') return { ...wait, title: 'Checking for conflicts', text: 'GitHub is working this out.' }
  if (merge === 'behind') return { ...stop, title: 'Out of date', text: `${pull.base} has moved on, and has to be merged into ${pull.head} first.` }
  if (merge === 'blocked') {
    const reasons = [
      verdict === 'changes' && 'Someone asked for changes.',
      needsReview && 'It needs a review.',
      checks === 'failed' && 'Some checks failed.',
      checks && isActive(checks) && 'Checks are not done yet.'
    ].filter(Boolean)
    return { ...stop, title: 'Cannot be merged yet', text: reasons.join(' ') || 'A rule of this repository is in the way.' }
  }
  if (checks === 'failed') return { icon: <TriangleAlert size={16} />, tone: 'is-warning', title: 'Can be merged', text: 'Although some checks failed.' }
  return { icon: <CircleCheck size={16} />, tone: 'is-good', title: 'Ready to merge', text: `No conflicts with ${pull.base}.` }
}

function MergeBox({ host, pull }: { host: Host; pull: PullDetails }) {
  const { state, can, mergedBy, base } = pull
  if (state === 'merged') return <div className="merge-box is-merged"><GitMerge size={16} /><div><b>Merged</b><p className="muted">{mergedBy ? `By ${mergedBy.login} into ${base}` : `Into ${base}`}</p></div></div>
  if (state === 'closed') return <div className="merge-box is-bad"><CircleX size={16} /><div><b>Closed</b><p className="muted">It was not merged.</p></div></div>
  const { icon, tone, title, text } = mergeVerdict(pull)
  const ready = pull.merge === 'ready' && state === 'open'
  return (
    <div className={`merge-box ${tone}`}>
      {icon}
      <div>
        <b>{title}</b>
        <p className="muted">{text}</p>
        {state === 'draft' && can.edit && <button type="button" className="button is-wide" onClick={() => void setPullState(host, pull, 'ready')}>Mark as ready</button>}
        {can.merge && state === 'open' && (pull.mergeQueue ? (
          <button type="button" className="button is-wide" onClick={() => openLink(pull.url)}><ExternalLink size={14} /> Add to the queue on GitHub</button>
        ) : (
          <button type="button" className="button is-primary is-wide" disabled={!ready} onClick={() => void mergePull(host, pull)}><GitMerge size={15} /> Merge</button>
        ))}
      </div>
    </div>
  )
}

function CheckRow({ host, check }: { host: Host; check: CheckRun }) {
  const { name, group, state, note, startedAt, finishedAt, url, run, job } = check
  const open = (): void => {
    if (run !== null) openPipeline(host.path, run, job)
    else if (url) openLink(url)
  }
  return (
    <button type="button" className="check-row" disabled={run === null && !url} {...tip(name, { text: [note, run === null ? 'Opens in your browser.' : 'Shows its steps and log.'].filter(Boolean).join('\n'), slow: true })} onClick={open}>
      <RunIcon state={state} size={14} />
      <span className="ellipsis">{name}{group && <span className="muted"> · {group}</span>}</span>
      <span className="count">{startedAt ? <Elapsed from={startedAt} to={finishedAt} /> : null}</span>
      {run === null && url && <ExternalLink size={11} />}
    </button>
  )
}

/** Sums up checks, for example "1 failed, 10 passed". */
function sumUp(runs: CheckRun[]): string {
  const counts = new Map<string, number>()
  for (const { state } of runs) {
    const label = runLabel(state).toLowerCase()
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].map(([label, count]) => `${count} ${label}`).join(', ')
}

const REVIEWER: Record<Reviewer['state'], { icon: ReactNode; label: string }> = {
  approved: { icon: <Check size={14} className="is-added" />, label: 'Approved' },
  changes: { icon: <CircleAlert size={14} className="is-removed" />, label: 'Asked for changes' },
  commented: { icon: <MessageSquare size={13} className="muted" />, label: 'Commented' },
  waiting: { icon: <Clock size={13} className="is-conflict" />, label: 'Has not reviewed yet' }
}

function Side({ host, pull }: { host: Host; pull: PullDetails }) {
  const { runs, reviewers, assignees, labels, milestone } = pull
  return (
    <aside className="pull-side">
      <MergeBox host={host} pull={pull} />
      {runs.length > 0 && (
        <section>
          <h3>Checks <span className="count">{sumUp(runs)}</span></h3>
          <div className="check-list">{runs.map((check) => <CheckRow key={check.id} host={host} check={check} />)}</div>
        </section>
      )}
      <section>
        <h3>Reviewers</h3>
        {reviewers.length === 0 && <p className="muted">Nobody yet</p>}
        {reviewers.map(({ name, avatar, state }) => (
          <div key={name} className="side-person" {...tip(REVIEWER[state].label)}>
            <Face person={{ login: name, avatar }} />
            <span className="ellipsis">{name}</span>
            <span role="img" aria-label={REVIEWER[state].label}>{REVIEWER[state].icon}</span>
          </div>
        ))}
      </section>
      {assignees.length > 0 && (
        <section>
          <h3>Assigned to</h3>
          {assignees.map((person) => <div key={person.login} className="side-person"><Face person={person} /><span className="ellipsis">{person.login}</span></div>)}
        </section>
      )}
      {labels.length > 0 && <section><h3>Labels</h3><div className="label-list">{labels.map((label) => <Label key={label.name} {...label} />)}</div></section>}
      {milestone && <section><h3>Milestone</h3><p>{milestone}</p></section>}
    </aside>
  )
}

export function Overview({ host, pull }: { host: Host; pull: PullDetails }) {
  return (
    <div className="scroll pull-overview">
      <div className="pull-columns">
        <div className="timeline"><Timeline host={host} pull={pull} /></div>
        <Side host={host} pull={pull} />
      </div>
    </div>
  )
}
