import { createHash } from 'node:crypto'
import { logActivity } from '../git/exec'
import type {
  Conversation,
  DiffSide,
  MergeInput,
  NewPull,
  NewThread,
  PipelineDetails,
  PipelinePage,
  PipelineQuery,
  ProviderApi,
  PullCommit,
  PullDetails,
  PullForm,
  PullPage,
  PullQuery,
  PullRef,
  PullSummary,
  ReviewInput,
  Versioned,
  Workflow
} from '../../shared/provider'
import type { GitHubClient } from './client'
import { isBusy, pipelinesPath, toJob, toPipeline, whereNow, type RawJob, type RawRun } from './pipelines'
import {
  mergeFirstPage,
  numberIn,
  searchText,
  toCommits,
  toConversation,
  toDetails,
  toForm,
  toSummary,
  type RawCommits,
  type RawConversation,
  type RawForm,
  type RawPull,
  type RawRepository,
  type RawSummary
} from './pulls'
import * as queries from './queries'

const PULLS_PAGE = 50
const RUNS_PAGE = 30
const JOBS_PAGE = 100
/** The most jobs a pipeline shows, in pages. */
const JOB_PAGES = 5
/** The most files that are looked at for the ones already viewed, in pages of 100. */
const FILE_PAGES = 20
/** The most pipelines in a list that also say which step they are at. */
const FOLLOWED = 8
/** How long the first page is good for while the ones after it are read. */
const FRESH = 30_000
/** How many lists are remembered, each for one way to filter. */
const LISTS = 12

/** Pull requests that were read for one list, and where the next page starts. */
interface Loaded {
  pulls: PullSummary[]
  total: number
  cursor: string | null
  /** When the first page was read. */
  at: number
}

interface Page {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: (RawSummary | Record<string, never> | null)[]
}

/** Part of the address of an image in a private repository, which is only good for five minutes. */
const SIGNED = /([?&]|&amp;)jwt=[\w.-]+/g
const SIGNED_FOR = 4 * 60_000

/** Leaves the value out when it is the same as what the caller has. */
function versioned<T>(value: T, known: string | null): Versioned<T> {
  const text = JSON.stringify(value)
  // Those addresses are different in every answer. They only need to be passed on before they run out.
  const steady = text.replace(SIGNED, '')
  const hash = createHash('sha1').update(steady)
  if (steady !== text) hash.update(String(Math.floor(Date.now() / SIGNED_FOR)))
  const version = hash.digest('base64url')
  return version === known ? { version } : { version, value }
}

/** Keeps a list, and forgets the one that was not used for the longest time. */
function remember<T>(lists: Map<string, T>, key: string, list: T): void {
  lists.delete(key)
  lists.set(key, list)
  if (lists.size > LISTS) lists.delete(lists.keys().next().value!)
}

const SIDE: Record<DiffSide, 'LEFT' | 'RIGHT'> = { old: 'LEFT', new: 'RIGHT' }

/** Where a new thread goes. A range of one line is just that line. */
function place({ path, range }: NewThread): Record<string, unknown> {
  const { side, line, startSide, startLine } = range
  const several = startLine !== line || startSide !== side
  return { path, side: SIDE[side], line, ...(several && { startLine, startSide: SIDE[startSide] }) }
}

/** One repository on GitHub. */
export class GitHubProject implements ProviderApi {
  private readonly lists = new Map<string, Loaded>()
  private readonly runs = new Map<string, RawRun[]>()
  private readonly variables: { owner: string; name: string }

  constructor(
    private readonly client: GitHubClient,
    private readonly slug: string,
    /** The local repository whose activity log lists the changes that are made here. */
    private readonly path: string
  ) {
    const [owner = '', name = ''] = slug.split('/')
    this.variables = { owner, name }
  }

  // ---- Pull requests -----------------------------------------------------------------------------

  async pulls(query: PullQuery, count: number, known: string | null): Promise<Versioned<PullPage>> {
    const number = numberIn(query.text)
    if (number !== null) return versioned(await this.single(number), known)

    const key = JSON.stringify(query)
    const old = this.lists.get(key)
    // Someone who scrolls down is waiting for the next page, and has just got the first one.
    const goOn = old && count > old.pulls.length && old.cursor !== null && Date.now() - old.at < FRESH
    const list = goOn ? { ...old, pulls: [...old.pulls] } : await this.firstPage(query, old)
    while (list.pulls.length < count && list.cursor !== null) {
      const next = await this.page(query, list.cursor)
      const have = new Set(list.pulls.map((pull) => pull.number))
      list.pulls.push(...next.pulls.filter((pull) => !have.has(pull.number)))
      list.cursor = next.cursor
    }
    remember(this.lists, key, list)
    return versioned({ pulls: list.pulls, total: list.total, hasMore: list.cursor !== null }, known)
  }

  private async firstPage(query: PullQuery, old: Loaded | undefined): Promise<Loaded> {
    const first = await this.page(query, null)
    // Pages further down stay as they are. Whatever changes there moves to the top.
    const pulls = mergeFirstPage(old?.pulls ?? [], first.pulls, first.cursor !== null)
    return { ...first, pulls, cursor: old && first.cursor !== null && old.pulls.length > PULLS_PAGE ? old.cursor : first.cursor }
  }

  private async page(query: PullQuery, after: string | null): Promise<Loaded> {
    const read = (page: Page, total: number): Loaded => ({
      pulls: page.nodes.flatMap((node) => (node && 'number' in node ? toSummary(node as RawSummary) : [])),
      total,
      cursor: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
      at: Date.now()
    })
    const paging = { first: PULLS_PAGE, after }
    if (query.who === 'all' && !query.text.trim()) {
      const variables = { ...this.variables, ...paging, states: [query.state.toUpperCase()] }
      const { repository } = await this.client.graphql<{ repository: { pullRequests: Page & { totalCount: number } } }>(queries.PULLS, variables)
      return read(repository.pullRequests, repository.pullRequests.totalCount)
    }
    const variables = { ...paging, query: searchText(this.slug, query) }
    const { search } = await this.client.graphql<{ search: Page & { issueCount: number } }>(queries.SEARCH_PULLS, variables)
    return read(search, search.issueCount)
  }

  private async single(number: number): Promise<PullPage> {
    try {
      const pull = await this.ask<RawSummary>(queries.PULL_SUMMARY, number)
      return { pulls: [toSummary(pull)], total: 1, hasMore: false }
    } catch (error) {
      if (error instanceof Error && /could not resolve/i.test(error.message)) return { pulls: [], total: 0, hasMore: false }
      throw error
    }
  }

  private async ask<T>(query: string, number: number, more: Record<string, unknown> = {}): Promise<T> {
    type Answer = { repository: { pullRequest: T | null } }
    const { repository } = await this.client.graphql<Answer>(query, { ...this.variables, number, ...more })
    if (!repository.pullRequest) throw new Error(`Could not resolve to pull request #${number}`)
    return repository.pullRequest
  }

  async pull(number: number, known: string | null): Promise<Versioned<PullDetails>> {
    type Answer = { repository: RawRepository & { pullRequest: RawPull | null } }
    const { repository } = await this.client.graphql<Answer>(queries.PULL, { ...this.variables, number })
    if (!repository.pullRequest) throw new Error(`There is no pull request #${number}`)
    return versioned(toDetails(repository.pullRequest, repository), known)
  }

  async conversation(number: number, known: string | null): Promise<Versioned<Conversation>> {
    return versioned(toConversation(await this.ask<RawConversation>(queries.CONVERSATION, number)), known)
  }

  async pullCommits(number: number, known: string | null): Promise<Versioned<PullCommit[]>> {
    return versioned(toCommits(await this.ask<RawCommits>(queries.COMMITS, number)), known)
  }

  async viewedFiles(number: number, known: string | null): Promise<Versioned<string[]>> {
    type Answer = { files: { pageInfo: Page['pageInfo']; nodes: { path: string; viewerViewedState: string }[] } | null }
    const viewed: string[] = []
    let after: string | null = null
    for (let page = 0; page < FILE_PAGES; page++) {
      const { files }: Answer = await this.ask<Answer>(queries.VIEWED_FILES, number, { after })
      for (const file of files?.nodes ?? []) if (file.viewerViewedState === 'VIEWED') viewed.push(file.path)
      if (!files?.pageInfo.hasNextPage) break
      after = files.pageInfo.endCursor
    }
    return versioned(viewed, known)
  }

  // ---- New pull requests -------------------------------------------------------------------------

  async pullForm(known: string | null): Promise<Versioned<PullForm>> {
    const { repository } = await this.client.graphql<{ repository: RawForm }>(queries.PULL_FORM, this.variables)
    return versioned(toForm(repository), known)
  }

  async pullsFrom(project: string, branch: string, known: string | null): Promise<Versioned<PullSummary[]>> {
    type Answer = { repository: { pullRequests: Pick<Page, 'nodes'> } }
    const { repository } = await this.client.graphql<Answer>(queries.PULLS_FROM, { ...this.variables, branch })
    const found = repository.pullRequests.nodes as (RawSummary | null)[]
    const owner = project.split('/')[0]!.toLowerCase()
    return versioned(found.flatMap((pull) => (pull && pull.headRepositoryOwner?.login.toLowerCase() === owner ? toSummary(pull) : [])), known)
  }

  async createPull({ title, body, base, head, from, draft, editable }: NewPull): Promise<number> {
    const [owner, name] = from.split('/')
    const fork = from.toLowerCase() !== this.slug.toLowerCase()
    const input = {
      title,
      body,
      base,
      draft,
      head: fork ? `${owner}:${head}` : head,
      // An organisation can have several forks, which only differ in their name.
      ...(fork && { head_repo: name, maintainer_can_modify: editable })
    }
    let number = 0
    await this.log(`open a pull request from ${input.head} into ${base}`, async () => {
      number = (await this.client.create<{ number: number }>(`repos/${this.slug}/pulls`, input)).number
    })
    return number
  }

  // ---- Changes to pull requests ------------------------------------------------------------------

  async setViewed({ id }: PullRef, path: string, viewed: boolean): Promise<void> {
    // Only the person who is signed in sees this, so it is not worth a line in the log.
    await this.client.graphql(queries.CHANGES[viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed'], { input: { pullRequestId: id, path } })
  }

  comment(pull: PullRef, body: string): Promise<void> {
    return this.change(`comment on #${pull.number}`, 'addComment', { subjectId: pull.id, body })
  }

  startThread(pull: PullRef, thread: NewThread): Promise<void> {
    const label = `add a review comment to #${pull.number}`
    const input = { ...place(thread), body: thread.body }
    if (thread.review) return this.change(label, 'addPullRequestReviewThread', { pullRequestReviewId: thread.review, ...input })
    // The review and its first comment are made together, so that a refused comment leaves no empty review.
    return this.change(label, 'addPullRequestReview', { pullRequestId: pull.id, commitOID: thread.head, threads: [input] })
  }

  reply(pull: PullRef, thread: string, body: string, review: string | null): Promise<void> {
    const input = { pullRequestReviewThreadId: thread, body, ...(review && { pullRequestReviewId: review }) }
    return this.change(`reply on #${pull.number}`, 'addPullRequestReviewThreadReply', input)
  }

  resolveThread(pull: PullRef, thread: string, resolved: boolean): Promise<void> {
    const [label, change] = resolved ? (['resolve', 'resolveReviewThread'] as const) : (['reopen', 'unresolveReviewThread'] as const)
    return this.change(`${label} a conversation on #${pull.number}`, change, { threadId: thread })
  }

  deleteReviewComment(pull: PullRef, comment: string): Promise<void> {
    return this.change(`delete a review comment on #${pull.number}`, 'deletePullRequestReviewComment', { id: comment })
  }

  sendReview(pull: PullRef, { verdict, body, head, review }: ReviewInput): Promise<void> {
    const event = { approved: 'APPROVE', changes: 'REQUEST_CHANGES', comment: 'COMMENT' }[verdict]
    const label = { approved: 'approve', changes: 'request changes on', comment: 'review' }[verdict]
    const input = { event, ...(body.trim() && { body }) }
    return review
      ? this.change(`${label} #${pull.number}`, 'submitPullRequestReview', { ...input, pullRequestReviewId: review })
      : this.change(`${label} #${pull.number}`, 'addPullRequestReview', { ...input, pullRequestId: pull.id, commitOID: head })
  }

  discardReview(pull: PullRef, review: string): Promise<void> {
    return this.change(`discard a review of #${pull.number}`, 'deletePullRequestReview', { pullRequestReviewId: review })
  }

  mergePull(pull: PullRef, { method, head }: MergeInput): Promise<void> {
    const input = { pullRequestId: pull.id, mergeMethod: method.toUpperCase(), expectedHeadOid: head }
    return this.change(`merge #${pull.number} (${method})`, 'mergePullRequest', input)
  }

  setPullState(pull: PullRef, state: 'closed' | 'open' | 'draft' | 'ready'): Promise<void> {
    const [label, change] = {
      closed: ['close', 'closePullRequest'] as const,
      open: ['reopen', 'reopenPullRequest'] as const,
      draft: ['turn into a draft:', 'convertPullRequestToDraft'] as const,
      ready: ['mark as ready:', 'markPullRequestReadyForReview'] as const
    }[state]
    return this.change(`${label} #${pull.number}`, change, { pullRequestId: pull.id })
  }

  // ---- Pipelines ---------------------------------------------------------------------------------

  async workflows(known: string | null): Promise<Versioned<Workflow[]>> {
    const { workflows } = await this.client.get<{ workflows: Workflow[] }>(`repos/${this.slug}/actions/workflows?per_page=100`)
    return versioned(workflows.map(({ id, name }) => ({ id, name })), known)
  }

  async pipelines(query: PipelineQuery, count: number, known: string | null): Promise<Versioned<PipelinePage>> {
    const key = JSON.stringify(query)
    const old = this.runs.get(key) ?? []
    const last = Math.max(1, Math.ceil(count / RUNS_PAGE))
    const pages = Array.from({ length: last }, (_, i) => i + 1).filter((page) => {
      const had = old.slice((page - 1) * RUNS_PAGE, page * RUNS_PAGE)
      // What is over does not change any more. Unless that is what the list is about, and it has to leave.
      return page === 1 || page === last || query.state !== 'all' || had.length < RUNS_PAGE || had.some(isBusy)
    })
    const read = await Promise.all(
      pages.map((page) => this.client.get<{ workflow_runs: RawRun[] }>(pipelinesPath(this.slug, query, page, RUNS_PAGE)))
    )
    const fresh = read.flatMap((page) => page.workflow_runs)
    // Runs move down when there are new ones, so one can be on two pages.
    const kept = query.state === 'all' ? old.slice(0, last * RUNS_PAGE) : []
    const runs = [...new Map([...kept, ...fresh].map((run) => [run.id, run])).values()].toSorted((a, b) => b.id - a.id)
    remember(this.runs, key, runs)

    const busy = runs.filter((run) => run.status === 'in_progress').slice(0, FOLLOWED)
    const places = new Map(
      await Promise.all(busy.map(async (run) => [run.id, await this.jobs(run.id, 1).then(whereNow, () => null)] as const))
    )
    const hasMore = read.at(-1)!.workflow_runs.length === RUNS_PAGE
    return versioned({ pipelines: runs.map((run) => toPipeline(run, places.get(run.id) ?? null)), hasMore }, known)
  }

  async pipeline(id: number, known: string | null): Promise<Versioned<PipelineDetails>> {
    const [run, jobs] = await Promise.all([this.client.get<RawRun>(`repos/${this.slug}/actions/runs/${Number(id)}`), this.jobs(id, JOB_PAGES)])
    const { now: _now, ...pipeline } = toPipeline(run)
    return versioned({ ...pipeline, jobs }, known)
  }

  private async jobs(run: number, limit: number) {
    const jobs: RawJob[] = []
    for (let page = 1; page <= limit; page++) {
      const path = `repos/${this.slug}/actions/runs/${Number(run)}/jobs?per_page=${JOBS_PAGE}&page=${page}`
      const answer = await this.client.get<{ jobs: RawJob[] }>(path)
      jobs.push(...answer.jobs)
      if (answer.jobs.length < JOBS_PAGE) break
    }
    return jobs.map(toJob)
  }

  jobLog(id: number): Promise<string> {
    return this.client.text(`repos/${this.slug}/actions/jobs/${Number(id)}/logs`)
  }

  rerun(id: number, jobs: 'all' | 'failed'): Promise<void> {
    const path = `repos/${this.slug}/actions/runs/${Number(id)}/${jobs === 'all' ? 'rerun' : 'rerun-failed-jobs'}`
    return this.log(`run ${jobs === 'all' ? '' : 'the failed jobs of '}pipeline ${Number(id)} again`, () => this.client.post(path))
  }

  cancelRun(id: number): Promise<void> {
    return this.log(`cancel pipeline ${Number(id)}`, () => this.client.post(`repos/${this.slug}/actions/runs/${Number(id)}/cancel`))
  }

  // ------------------------------------------------------------------------------------------------

  private change(label: string, change: queries.Change, input: Record<string, unknown>): Promise<void> {
    return this.log(label, async () => void (await this.client.graphql(queries.CHANGES[change], { input })))
  }

  /** Makes a change on GitHub, and lists it with the git commands that change the repository. */
  private async log(label: string, work: () => Promise<void>): Promise<void> {
    const entry = { repo: this.path, command: `github ${label}`, startedAt: Date.now() }
    try {
      await work()
      logActivity({ ...entry, exitCode: 0, output: `Done on ${this.slug}` })
    } catch (error) {
      logActivity({ ...entry, exitCode: 1, output: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }
}
