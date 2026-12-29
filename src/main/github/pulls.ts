import {
  imageUrl,
  type Check,
  type Conversation,
  type DiffSide,
  type MergeMethod,
  type MergeState,
  type Person,
  type PullCommit,
  type PullDetails,
  type PullEvent,
  type PullForm,
  type PullQuery,
  type PullSummary,
  type Reviewer,
  type RunState,
  type Thread,
  type TimelineItem,
  type Verdict
} from '../../shared/provider'
import { runState } from './state'

// ---- What GitHub sends -----------------------------------------------------------------------------

type Nodes<T> = { nodes: (T | null)[] | null } | null
/** Null for people who have deleted their account. */
type Actor = { login: string; avatarUrl: string } | null
type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'
type Requested = { login?: string; name?: string; avatarUrl?: string; teamAvatar?: string | null } | null

export interface RawSummary {
  id: string
  number: number
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  createdAt: string
  updatedAt: string
  baseRefName: string
  headRefName: string
  isCrossRepository: boolean
  totalCommentsCount: number | null
  author: Actor
  headRepositoryOwner: { login: string } | null
  labels: Nodes<{ name: string; color: string }>
  statusCheckRollup: { state: string } | null
  latestOpinionatedReviews: Nodes<{ state: ReviewState; author: Actor }>
}

interface RawCheckRun {
  type: 'CheckRun'
  id: string
  databaseId: number | null
  name: string
  status: string
  conclusion: string | null
  title: string | null
  startedAt: string | null
  completedAt: string | null
  detailsUrl: string | null
  checkSuite: { app: { name: string } | null; workflowRun: { databaseId: number | null; workflow: { name: string } } | null } | null
}
interface RawStatus {
  type: 'StatusContext'
  id: string
  context: string
  state: string
  description: string | null
  targetUrl: string | null
  createdAt: string
}

export interface RawPull extends RawSummary {
  url: string
  bodyHTML: string
  additions: number
  deletions: number
  changedFiles: number
  baseRefOid: string
  headRefOid: string
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus: string
  isMergeQueueEnabled: boolean
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  viewerCanUpdate: boolean
  viewerCanClose: boolean
  viewerCanReopen: boolean
  viewerDidAuthor: boolean
  mergedBy: Actor
  milestone: { title: string } | null
  assignees: Nodes<NonNullable<Actor>>
  commits: { totalCount: number }
  latestReviews: Nodes<{ state: ReviewState; author: Actor }>
  reviewRequests: Nodes<{ requestedReviewer: Requested }>
  reviews: Nodes<{ id: string; comments: { totalCount: number } }>
  checks: { contexts: Nodes<RawCheckRun | RawStatus> } | null
}

export interface RawRepository {
  viewerPermission: string | null
  mergeCommitAllowed: boolean
  squashMergeAllowed: boolean
  rebaseMergeAllowed: boolean
  viewerDefaultMergeMethod: 'MERGE' | 'SQUASH' | 'REBASE'
}

type RawItem = {
  type: string
  id: string
  author?: Actor
  actor?: Actor
  bodyHTML?: string
  createdAt?: string
  submittedAt?: string | null
  state?: ReviewState
  commit?: { oid: string; messageHeadline: string; committedDate: string; author: { name: string | null; user: { login: string } | null } | null }
  afterCommit?: { abbreviatedOid: string } | null
  mergeRefName?: string
  requestedReviewer?: Requested
  currentTitle?: string
}

interface RawThread {
  id: string
  path: string
  isResolved: boolean
  isOutdated: boolean
  line: number | null
  startLine: number | null
  diffSide: 'LEFT' | 'RIGHT'
  startDiffSide: 'LEFT' | 'RIGHT' | null
  originalLine: number | null
  viewerCanReply: boolean
  viewerCanResolve: boolean
  viewerCanUnresolve: boolean
  comments: Nodes<{
    id: string
    bodyHTML: string
    createdAt: string
    state: 'PENDING' | 'SUBMITTED'
    diffHunk: string
    viewerDidAuthor: boolean
    author: Actor
    pullRequestReview: { id: string } | null
  }>
}

export interface RawConversation {
  timelineItems: { pageInfo: { hasPreviousPage: boolean }; nodes: (RawItem | null)[] | null }
  reviewThreads: Nodes<RawThread>
}

export interface RawCommits {
  commits: Nodes<{
    commit: {
      oid: string
      messageHeadline: string
      committedDate: string
      author: { name: string | null; avatarUrl: string } | null
      statusCheckRollup: { state: string } | null
    }
  }>
}

// ---- What the interface gets -----------------------------------------------------------------------

const list = <T>(nodes: Nodes<T>): T[] => (nodes?.nodes ?? []).filter((node) => node !== null)
export const seconds = (date: string): number => Date.parse(date) / 1000
const maybeSeconds = (date: string | null): number | null => (date ? seconds(date) : null)

export const person = (actor: Actor | undefined): Person =>
  actor ? { login: actor.login, avatar: imageUrl(actor.avatarUrl) } : { login: 'ghost', avatar: null }

/** Someone who asks for changes stands in the way, whoever else approves. */
function verdictOf(states: ReviewState[]): Verdict | null {
  if (states.includes('CHANGES_REQUESTED')) return 'changes'
  return states.includes('APPROVED') ? 'approved' : null
}

/** What a user types to search with. Naming other repositories would add their pull requests to the list. */
export function searchText(slug: string, { state, who, text }: PullQuery): string {
  const words = text.replace(/(^|\s)-?(repo|org|user|is|type|sort):\S*/gi, ' ').replace(/\s+/g, ' ').trim()
  const states = { open: 'is:open', merged: 'is:merged', closed: 'is:closed is:unmerged' }[state]
  const people = { all: '', mine: 'author:@me', review: 'review-requested:@me' }[who]
  return ['is:pr', states, people, 'sort:updated-desc', words, `repo:${slug}`].filter(Boolean).join(' ')
}

/** The number of a pull request, if that is all that was typed. */
export const numberIn = (text: string): number | null => {
  const digits = /^#?(\d{1,9})$/.exec(text.trim())?.[1]
  return digits ? Number(digits) : null
}

export function toSummary(raw: RawSummary): PullSummary {
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : raw.isDraft ? 'draft' : 'open',
    author: person(raw.author),
    createdAt: seconds(raw.createdAt),
    updatedAt: seconds(raw.updatedAt),
    base: raw.baseRefName,
    head: raw.headRefName,
    fork: raw.isCrossRepository ? (raw.headRepositoryOwner?.login ?? 'unknown') : null,
    labels: list(raw.labels),
    comments: raw.totalCommentsCount ?? 0,
    checks: raw.statusCheckRollup && runState(raw.statusCheckRollup.state),
    verdict: verdictOf(list(raw.latestOpinionatedReviews).map((review) => review.state))
  }
}

/**
 * Updates a list with a fresh first page, which is sorted by when things changed. Whatever is not on
 * it any more has either moved down, or no longer belongs in the list.
 */
export function mergeFirstPage(known: PullSummary[], fresh: PullSummary[], hasMore: boolean): PullSummary[] {
  const last = fresh.at(-1)
  if (!hasMore || !last) return fresh
  const numbers = new Set(fresh.map((pull) => pull.number))
  return [...fresh, ...known.filter((pull) => !numbers.has(pull.number) && pull.updatedAt <= last.updatedAt)]
}

const WORST_FIRST: RunState[] = ['failed', 'cancelled', 'running', 'waiting', 'queued', 'passed', 'neutral', 'skipped']

function toCheck(raw: RawCheckRun | RawStatus): Check {
  if (raw.type === 'StatusContext') {
    const state = runState(raw.state)
    const at = seconds(raw.createdAt)
    return { id: raw.id, name: raw.context, group: null, state, note: raw.description, startedAt: null, finishedAt: at, url: raw.targetUrl, run: null, job: null }
  }
  const run = raw.checkSuite?.workflowRun
  return {
    id: raw.id,
    name: raw.name,
    group: run?.workflow.name ?? raw.checkSuite?.app?.name ?? null,
    state: runState(raw.status, raw.conclusion),
    note: raw.title,
    startedAt: maybeSeconds(raw.startedAt),
    finishedAt: maybeSeconds(raw.completedAt),
    url: raw.detailsUrl,
    run: run?.databaseId ?? null,
    job: run ? raw.databaseId : null
  }
}

function toReviewers(raw: RawPull): Reviewer[] {
  const people = new Map<string, Reviewer>()
  for (const { requestedReviewer: who } of list(raw.reviewRequests)) {
    const name = who?.login ?? who?.name
    if (name) people.set(name, { name, avatar: imageUrl(who?.avatarUrl ?? who?.teamAvatar), state: 'waiting' })
  }
  const opinions = new Map(list(raw.latestOpinionatedReviews).map((review) => [review.author?.login, review.state]))
  for (const { author, state } of list(raw.latestReviews)) {
    const { login: name, avatar } = person(author)
    // They wrote a description and comments of their own, which is not a review. Anyone asked again still has to look.
    if (name === raw.author?.login || people.has(name) || state === 'PENDING') continue
    people.set(name, { name, avatar, state: verdictOf([opinions.get(name) ?? state]) ?? 'commented' })
  }
  return [...people.values()]
}

function mergeState({ mergeable, mergeStateStatus: status }: RawPull): MergeState {
  if (mergeable === 'CONFLICTING' || status === 'DIRTY') return 'conflicts'
  // GitHub works this out when it is asked, and has the answer a moment later.
  if (mergeable === 'UNKNOWN' || status === 'UNKNOWN') return 'unknown'
  if (status === 'BLOCKED') return 'blocked'
  return status === 'BEHIND' ? 'behind' : 'ready'
}

function mergeMethods(repository: RawRepository): MergeMethod[] {
  const allowed: [MergeMethod, boolean][] = [
    ['merge', repository.mergeCommitAllowed],
    ['squash', repository.squashMergeAllowed],
    ['rebase', repository.rebaseMergeAllowed]
  ]
  const methods = allowed.filter(([, on]) => on).map(([method]) => method)
  const usual = repository.viewerDefaultMergeMethod.toLowerCase()
  return methods.toSorted((a, b) => Number(b === usual) - Number(a === usual))
}

export function toDetails(raw: RawPull, repository: RawRepository): PullDetails {
  const pending = list(raw.reviews)[0]
  const checks = list(raw.checks?.contexts ?? null).map(toCheck)
  return {
    ...toSummary(raw),
    url: raw.url,
    html: raw.bodyHTML,
    additions: raw.additions,
    deletions: raw.deletions,
    files: raw.changedFiles,
    commits: raw.commits.totalCount,
    baseSha: raw.baseRefOid,
    headSha: raw.headRefOid,
    ref: `refs/pull/${raw.number}/head`,
    assignees: list(raw.assignees).map(person),
    milestone: raw.milestone?.title ?? null,
    reviewers: toReviewers(raw),
    needsReview: raw.reviewDecision === 'REVIEW_REQUIRED',
    runs: checks.toSorted((a, b) => WORST_FIRST.indexOf(a.state) - WORST_FIRST.indexOf(b.state)),
    merge: mergeState(raw),
    mergeQueue: raw.isMergeQueueEnabled,
    mergeMethods: mergeMethods(repository),
    mergedBy: raw.mergedBy && person(raw.mergedBy),
    can: {
      merge: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(repository.viewerPermission ?? ''),
      edit: raw.viewerCanUpdate,
      close: raw.viewerCanClose,
      reopen: raw.viewerCanReopen,
      judge: !raw.viewerDidAuthor
    },
    pending: pending ? { id: pending.id, comments: pending.comments.totalCount } : null
  }
}

const EVENTS: Record<string, PullEvent> = {
  HeadRefForcePushedEvent: 'force-pushed',
  MergedEvent: 'merged',
  ClosedEvent: 'closed',
  ReopenedEvent: 'reopened',
  ReadyForReviewEvent: 'ready',
  ConvertToDraftEvent: 'draft',
  ReviewRequestedEvent: 'review-requested',
  RenamedTitleEvent: 'renamed'
}

const REVIEWS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented', DISMISSED: 'dismissed' } as const

function toItem(raw: RawItem): TimelineItem | null {
  const { id } = raw
  const at = seconds(raw.submittedAt ?? raw.createdAt ?? '')
  switch (raw.type) {
    case 'IssueComment':
      return { kind: 'comment', id, at, author: person(raw.author), html: raw.bodyHTML ?? '' }
    case 'PullRequestReview':
      if (!raw.state || raw.state === 'PENDING') return null
      return { kind: 'review', id, at, author: person(raw.author), html: raw.bodyHTML ?? '', state: REVIEWS[raw.state] }
    case 'PullRequestCommit': {
      const { oid: sha, messageHeadline: subject, committedDate, author } = raw.commit!
      return { kind: 'commits', id, at: seconds(committedDate), commits: [{ sha, subject, author: author?.user?.login ?? author?.name ?? 'unknown' }] }
    }
    default: {
      const event = EVENTS[raw.type]
      if (!event) return null
      const who = raw.requestedReviewer?.login ?? raw.requestedReviewer?.name
      const detail = raw.afterCommit?.abbreviatedOid ?? raw.mergeRefName ?? who ?? raw.currentTitle ?? null
      return { kind: 'event', id, at, author: raw.actor ? person(raw.actor) : null, event, detail }
    }
  }
}

const SIDES: Record<'LEFT' | 'RIGHT', DiffSide> = { LEFT: 'old', RIGHT: 'new' }

/** The end of a piece of a patch. All of it can be the whole file, and the last lines are what a comment is about. */
const HUNK_LINES = 10
const endOf = (hunk: string): string => hunk.replace(/^@@.*\n?/, '').split('\n').slice(-HUNK_LINES).join('\n')

function toThread(raw: RawThread): Thread | null {
  const comments = list(raw.comments)
  const first = comments[0]
  if (!first) return null
  return {
    id: raw.id,
    path: raw.path,
    side: SIDES[raw.diffSide],
    line: raw.line,
    startLine: raw.startLine,
    startSide: SIDES[raw.startDiffSide ?? raw.diffSide],
    originalLine: raw.originalLine,
    resolved: raw.isResolved,
    outdated: raw.isOutdated,
    canReply: raw.viewerCanReply,
    canResolve: raw.isResolved ? raw.viewerCanUnresolve : raw.viewerCanResolve,
    review: first.pullRequestReview?.id ?? null,
    hunk: endOf(first.diffHunk),
    comments: comments.map((comment) => ({
      id: comment.id,
      author: person(comment.author),
      html: comment.bodyHTML,
      at: seconds(comment.createdAt),
      pending: comment.state === 'PENDING',
      mine: comment.viewerDidAuthor
    }))
  }
}

export function toConversation(raw: RawConversation): Conversation {
  const threads = list(raw.reviewThreads).flatMap((thread) => toThread(thread) ?? [])
  // Every answer to a thread is a review of its own on GitHub. Those would only be empty lines here.
  const started = new Set(threads.map((thread) => thread.review))
  const items: TimelineItem[] = []
  for (const node of raw.timelineItems.nodes ?? []) {
    const item = node && toItem(node)
    if (!item || (item.kind === 'review' && item.state === 'commented' && !item.html && !started.has(item.id))) continue
    const last = items.at(-1)
    if (item.kind === 'commits' && last?.kind === 'commits') {
      last.commits.push(...item.commits)
      last.at = item.at
    } else items.push(item)
  }
  return { items, cut: raw.timelineItems.pageInfo.hasPreviousPage, threads }
}

export interface RawForm {
  defaultBranchRef: { name: string } | null
  pullRequestTemplates: { filename: string | null; body: string | null }[] | null
  parent: { nameWithOwner: string } | null
}

export const toForm = ({ defaultBranchRef, pullRequestTemplates, parent }: RawForm): PullForm => ({
  defaultBranch: defaultBranchRef?.name ?? null,
  // Comments in a template can have the line ends of Windows, which would look like changes to it.
  templates: (pullRequestTemplates ?? []).flatMap(({ filename, body }) =>
    body?.trim() ? { name: filename ?? 'Template', text: body.replaceAll('\r\n', '\n').trim() } : []
  ),
  parent: parent?.nameWithOwner ?? null
})

export const toCommits = (raw: RawCommits): PullCommit[] =>
  list(raw.commits)
    .map(({ commit }) => ({
      sha: commit.oid,
      subject: commit.messageHeadline,
      author: commit.author?.name ?? 'unknown',
      avatar: imageUrl(commit.author?.avatarUrl),
      at: seconds(commit.committedDate),
      checks: commit.statusCheckRollup && runState(commit.statusCheckRollup.state)
    }))
    .toReversed()
