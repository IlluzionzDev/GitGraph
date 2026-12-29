/**
 * Pull requests and pipelines, in words that do not belong to one service. GitHub is the only
 * provider so far. Another one has to answer the same calls.
 */

import type { FileChange } from './types'

export type ProviderId = 'github'

/** A repository on the service that hosts it. */
export interface Project {
  provider: ProviderId
  /** For example `owner/name`. */
  slug: string
  /** The git remote that leads to it. */
  remote: string
  url: string
}
export type ProjectRef = Pick<Project, 'provider' | 'slug'>

/** The login that the app uses for a provider. */
export interface Account {
  /** Null until the provider has said whose it is. Nothing is asked only to find out. */
  login: string | null
  /** From the provider's own command line tool, or a token that was entered in the app. */
  source: 'cli' | 'token'
  /** Whether the token is still there after a restart. */
  kept: boolean
}

/** An answer with a version. The value is left out when the caller has that version already. */
export interface Versioned<T> {
  version: string
  value?: T
}

export interface Person {
  login: string
  /** An address that the interface can load, see `imageUrl`. */
  avatar: string | null
}

/** How a check, a pipeline, a job or a step is doing. */
export type RunState = 'queued' | 'waiting' | 'running' | 'passed' | 'failed' | 'cancelled' | 'skipped' | 'neutral'

export const isActive = (state: RunState): boolean => state === 'queued' || state === 'waiting' || state === 'running'

// ---- Pull requests ---------------------------------------------------------------------------------

export type PullState = 'open' | 'draft' | 'merged' | 'closed'
export type Verdict = 'approved' | 'changes'
export type MergeMethod = 'merge' | 'squash' | 'rebase'

export interface PullQuery {
  state: 'open' | 'merged' | 'closed'
  who: 'all' | 'mine' | 'review'
  text: string
}

export interface PullSummary {
  /** The provider's own id, which changes to the pull request need. */
  id: string
  number: number
  title: string
  state: PullState
  author: Person
  createdAt: number
  updatedAt: number
  base: string
  head: string
  /** Who owns the fork that it comes from. Null when it comes from the same repository. */
  fork: string | null
  labels: { name: string; color: string }[]
  comments: number
  checks: RunState | null
  verdict: Verdict | null
}

export interface PullPage {
  /** Most recently updated first. */
  pulls: PullSummary[]
  total: number
  hasMore: boolean
}

export interface Check {
  id: string
  name: string
  /** The workflow or service that it belongs to. */
  group: string | null
  state: RunState
  note: string | null
  startedAt: number | null
  finishedAt: number | null
  url: string | null
  /** The pipeline and job behind it, when those can be shown in the app. */
  run: number | null
  job: number | null
}

export interface Reviewer {
  name: string
  avatar: string | null
  state: Verdict | 'commented' | 'waiting'
}

/** Why a pull request can or cannot be merged. */
export type MergeState = 'ready' | 'conflicts' | 'blocked' | 'behind' | 'unknown'

export interface PullDetails extends PullSummary {
  url: string
  /** The description, as HTML that the provider made. Not to be trusted. */
  html: string
  additions: number
  deletions: number
  files: number
  commits: number
  /** The commits that the changes are between. */
  baseSha: string
  headSha: string
  /** The name git can fetch it by, also when it comes from a fork. */
  ref: string
  assignees: Person[]
  milestone: string | null
  reviewers: Reviewer[]
  /** Set when this repository asks for reviews and has not got them yet. */
  needsReview: boolean
  runs: Check[]
  merge: MergeState
  /** Set when the repository merges pull requests in turn, which has to be started on its website. */
  mergeQueue: boolean
  mergeMethods: MergeMethod[]
  mergedBy: Person | null
  /** What the person who is signed in can do. */
  can: { merge: boolean; edit: boolean; close: boolean; reopen: boolean; judge: boolean }
  /** The review that they have started and not sent yet. */
  pending: { id: string; comments: number } | null
}

export type DiffSide = 'old' | 'new'

export interface ReviewComment {
  id: string
  author: Person
  html: string
  at: number
  /** Written, but only sent with the review it belongs to. */
  pending: boolean
  mine: boolean
}

/** A conversation about some lines of a file. */
export interface Thread {
  id: string
  path: string
  side: DiffSide
  /** Null when the lines are no longer part of the changes, or when it is about the whole file. */
  line: number | null
  startLine: number | null
  startSide: DiffSide
  /** The end of the lines at the time of writing. */
  originalLine: number | null
  resolved: boolean
  outdated: boolean
  canReply: boolean
  canResolve: boolean
  /** The review that it was started in. */
  review: string | null
  /** The last of the lines it is about, as they are in a patch. */
  hunk: string
  comments: ReviewComment[]
}

export type PullEvent =
  | 'merged' | 'closed' | 'reopened' | 'ready' | 'draft' | 'review-requested' | 'renamed' | 'force-pushed'

export type TimelineItem =
  | { kind: 'comment'; id: string; author: Person; html: string; at: number }
  | { kind: 'review'; id: string; author: Person; html: string; at: number; state: Verdict | 'commented' | 'dismissed' }
  | { kind: 'commits'; id: string; at: number; commits: { sha: string; subject: string; author: string }[] }
  | { kind: 'event'; id: string; at: number; author: Person | null; event: PullEvent; detail: string | null }

export interface Conversation {
  /** Oldest first. */
  items: TimelineItem[]
  /** Set when there is more before the first item. */
  cut: boolean
  threads: Thread[]
}

export interface PullCommit {
  sha: string
  subject: string
  author: string
  avatar: string | null
  at: number
  checks: RunState | null
}

/** What someone needs to know to write a pull request for a project. */
export interface PullForm {
  /** Null while the project has no commits. */
  defaultBranch: string | null
  /** Texts that the project wants pull requests to start with. */
  templates: { name: string; text: string }[]
  /** The project that this one is a fork of. */
  parent: string | null
}

export interface NewPull {
  title: string
  body: string
  /** The branch that the changes go into. */
  base: string
  /** The branch with the changes, and the project that it is in. */
  head: string
  from: string
  draft: boolean
  /** Lets the people of the project push to the branch as well. Only means something for a fork. */
  editable: boolean
}

/** The pull request that a change is for. The number is for people, and the id for the provider. */
export type PullRef = Pick<PullSummary, 'id' | 'number'>

export interface LineRange {
  side: DiffSide
  line: number
  startSide: DiffSide
  startLine: number
}

export interface NewThread {
  path: string
  range: LineRange
  body: string
  /** The commit that is on screen. */
  head: string
  /** The review that has been started, if there is one. Otherwise this starts one. */
  review: string | null
}

export interface ReviewInput {
  verdict: Verdict | 'comment'
  body: string
  head: string
  review: string | null
}

export interface MergeInput {
  method: MergeMethod
  /** Refuses when the branch has moved on from what was on screen. */
  head: string
}

// ---- Pipelines -------------------------------------------------------------------------------------

export interface PipelineQuery {
  workflow: number | null
  branch: string | null
  state: 'all' | 'running' | 'failed'
}

export interface Pipeline {
  id: number
  number: number
  attempt: number
  title: string
  workflow: string
  /** What started it, for example `push`. */
  event: string
  state: RunState
  branch: string | null
  sha: string
  actor: Person
  createdAt: number
  startedAt: number
  finishedAt: number | null
  url: string
  /** Where it has got to. Only while it runs. */
  now: { job: string; step: string | null; done: number; total: number } | null
}

export interface PipelinePage {
  /** Newest first. */
  pipelines: Pipeline[]
  hasMore: boolean
}

export interface Step {
  number: number
  name: string
  state: RunState
  startedAt: number | null
  finishedAt: number | null
}

export interface Job extends Omit<Step, 'number'> {
  id: number
  url: string
  steps: Step[]
}

export interface PipelineDetails extends Omit<Pipeline, 'now'> {
  jobs: Job[]
}

export interface Workflow {
  id: number
  name: string
}

// ---- Calls -----------------------------------------------------------------------------------------

/** Calls about one project. Those with `known` leave out what the caller has already. */
export interface ProviderApi {
  /** Reads at least `count` of them, if there are that many. */
  pulls(query: PullQuery, count: number, known: string | null): Promise<Versioned<PullPage>>
  pull(number: number, known: string | null): Promise<Versioned<PullDetails>>
  conversation(number: number, known: string | null): Promise<Versioned<Conversation>>
  /** The last hundred, newest first. */
  pullCommits(number: number, known: string | null): Promise<Versioned<PullCommit[]>>
  /** Files that the person who is signed in has marked as viewed. */
  viewedFiles(number: number, known: string | null): Promise<Versioned<string[]>>
  pullForm(known: string | null): Promise<Versioned<PullForm>>
  /** The open pull requests for a branch of a project, which can be a fork of this one. */
  pullsFrom(project: string, branch: string, known: string | null): Promise<Versioned<PullSummary[]>>
  /** Opens a pull request, and returns its number. */
  createPull(pull: NewPull): Promise<number>
  setViewed(pull: PullRef, path: string, viewed: boolean): Promise<void>
  comment(pull: PullRef, body: string): Promise<void>
  /** Adds a comment on some lines to a review, which others see once it is sent. */
  startThread(pull: PullRef, thread: NewThread): Promise<void>
  /** Is part of the review that has been started, if there is one. Otherwise others see it at once. */
  reply(pull: PullRef, thread: string, body: string, review: string | null): Promise<void>
  resolveThread(pull: PullRef, thread: string, resolved: boolean): Promise<void>
  deleteReviewComment(pull: PullRef, comment: string): Promise<void>
  sendReview(pull: PullRef, review: ReviewInput): Promise<void>
  discardReview(pull: PullRef, review: string): Promise<void>
  mergePull(pull: PullRef, input: MergeInput): Promise<void>
  setPullState(pull: PullRef, state: 'closed' | 'open' | 'draft' | 'ready'): Promise<void>

  workflows(known: string | null): Promise<Versioned<Workflow[]>>
  pipelines(query: PipelineQuery, count: number, known: string | null): Promise<Versioned<PipelinePage>>
  pipeline(id: number, known: string | null): Promise<Versioned<PipelineDetails>>
  /** Everything that a job wrote. Only there once it has finished. */
  jobLog(id: number): Promise<string>
  rerun(id: number, jobs: 'all' | 'failed'): Promise<void>
  cancelRun(id: number): Promise<void>
}

// ---- Changes, which come from git --------------------------------------------------------------------

export interface PullSource {
  remote: string
  baseSha: string
  headSha: string
}

/** Where to check out a pull request that has no branch on the remote. */
export interface PullBranch {
  remote: string
  /** The name the remote has for it, see `PullDetails`. */
  ref: string
  sha: string
  /** The local branch to put it on. */
  branch: string
}

/** What a pull request changes, between two commits that are in the local repository. */
export interface PullChanges {
  from: string
  to: string
  files: FileChange[]
}

/** What a branch would bring into another one. */
export interface NewChanges extends PullChanges {
  /** Newest first. Only the last ones when there are very many. */
  commits: PullCommit[]
  total: number
  /** What the message of the last commit says below its first line. */
  message: string
}

// ---- Images ----------------------------------------------------------------------------------------

const IMAGES = 'app://gitgraph/image?from='
/** Where GitHub keeps avatars and the images in comments. It passes on images from elsewhere itself. */
const IMAGE_HOSTS = /^(?:[\w-]+\.)*githubusercontent\.com$/

/** Whether an image may be loaded. Any other address could tell its owner who is reading. */
export function isImageAllowed(address: string): boolean {
  if (!URL.canParse(address)) return false
  const { protocol, host, pathname } = new URL(address)
  if (protocol !== 'https:') return false
  return IMAGE_HOSTS.test(host) || (host === 'github.com' && pathname.startsWith('/user-attachments/assets/'))
}

/** The address the interface loads an image from. It has no network of its own, so the app fetches it. */
export const imageUrl = (address: string | null | undefined): string | null =>
  address && isImageAllowed(address) ? IMAGES + encodeURIComponent(address) : null
