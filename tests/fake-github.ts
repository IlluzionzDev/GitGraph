import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { RawCommits, RawConversation, RawForm, RawPull } from '../src/main/github/pulls'
import type { RawJob, RawRun } from '../src/main/github/pipelines'

type Timeline = NonNullable<RawConversation['timelineItems']['nodes']>
type Threads = NonNullable<NonNullable<RawConversation['reviewThreads']>['nodes']>
type RawThread = NonNullable<Threads[number]>
type RawCommit = NonNullable<NonNullable<NonNullable<RawCommits['commits']>['nodes']>[number]>

export interface FakePull {
  raw: RawPull
  timeline: Timeline
  threads: RawThread[]
  commits: RawCommit[]
  viewed: Set<string>
  files: string[]
}

export interface Asked {
  method: string
  path: string
  /** The name of the query or change, for GraphQL. */
  operation: string | null
  token: string | undefined
  /** Whether the answer was that nothing had changed. */
  unchanged: boolean
}

/** What is sent along to open a pull request. */
interface Opened {
  title: string
  body: string
  head: string
  base: string
  draft: boolean
}

export const TOKEN = 'fake-token'
export const VIEWER = 'alex'

const nodes = <T>(list: T[]) => ({ nodes: list })
export const actor = (login: string) => ({ login, avatarUrl: `https://avatars.githubusercontent.com/${login}` })
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()

type Changed = Partial<Omit<RawPull, 'number' | 'title'>>

/**
 * Makes a remote look like it is on GitHub, while git gets its commits from a folder. Git runs this
 * in place of ssh, and adds what it wants to do there. The name of the repository in that is ignored.
 */
export const remoteConfig = (slug: string, bare: string): [key: string, value: string][] => [
  ['remote.origin.url', `git@github.com:${slug}.git`],
  ['core.sshCommand', `f() { case "$*" in *receive-pack*) git receive-pack '${bare}';; *) git upload-pack '${bare}';; esac; }; f`]
]

/** Stands in for GitHub, with only what the app asks for. Nothing here leaves the computer. */
export class FakeGitHub {
  readonly asked: Asked[] = []
  readonly pulls = new Map<number, FakePull>()
  readonly runs: RawRun[] = []
  readonly jobs = new Map<number, RawJob[]>()
  readonly logs = new Map<number, string>()
  readonly workflows: { id: number; name: string }[] = []
  /** Changes that were made, with what was sent along. */
  readonly changes: { name: string; input: Record<string, unknown> }[] = []
  /** Answers every request with this status instead. */
  failWith: { status: number; message: string; headers?: Record<string, string>; errors?: Record<string, string>[] } | null = null
  /** What someone who writes a pull request is told about the project. */
  form: RawForm = { defaultBranchRef: { name: 'main' }, pullRequestTemplates: [], parent: null }
  /** Finds the last commit of a branch, for pull requests that are opened here. Null when it was never pushed. */
  tipOf: (branch: string) => string | null = () => '0'.repeat(40)
  /** The name of the only project there is. */
  readonly slug: string
  private server: Server | null = null
  private nextId = 1

  constructor(slug = 'acme/project') {
    this.slug = slug
  }

  async start(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response))
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop(): void {
    this.server?.close()
    this.server?.closeAllConnections()
  }

  /** How often something was asked for. */
  count(what: string): number {
    return this.asked.filter(({ operation, path }) => operation === what || path.includes(what)).length
  }

  id(prefix: string): string {
    return `${prefix}_${this.nextId++}`
  }

  addPull(number: number, title: string, minutes: number, raw: Changed = {}): FakePull {
    const pull: FakePull = {
      raw: {
        id: `PR_${number}`,
        number,
        title,
        state: 'OPEN',
        isDraft: false,
        createdAt: ago(minutes + 600),
        updatedAt: ago(minutes),
        baseRefName: 'main',
        headRefName: `feature-${number}`,
        isCrossRepository: false,
        totalCommentsCount: 0,
        author: actor('mia'),
        headRepositoryOwner: { login: this.slug.split('/')[0]! },
        labels: nodes([]),
        statusCheckRollup: null,
        latestOpinionatedReviews: nodes([]),
        url: `https://github.com/${this.slug}/pull/${number}`,
        bodyHTML: '',
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        baseRefOid: '0'.repeat(40),
        headRefOid: '0'.repeat(40),
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        isMergeQueueEnabled: false,
        reviewDecision: null,
        viewerCanUpdate: true,
        viewerCanClose: true,
        viewerCanReopen: true,
        viewerDidAuthor: false,
        mergedBy: null,
        milestone: null,
        assignees: nodes([]),
        commits: { totalCount: 1 },
        latestReviews: nodes([]),
        reviewRequests: nodes([]),
        reviews: nodes([]),
        checks: null,
        ...raw
      },
      timeline: [],
      threads: [],
      commits: [],
      viewed: new Set(),
      files: []
    }
    this.pulls.set(number, pull)
    return pull
  }

  addThread(pull: FakePull, thread: Partial<RawThread> & { path: string }, bodies: { by: string; html: string; minutes?: number; hunk?: string; pending?: boolean; review?: string }[]): RawThread {
    const { line = null } = thread
    const raw: RawThread = {
      id: this.id('THREAD'),
      isResolved: false,
      isOutdated: false,
      line,
      startLine: null,
      diffSide: 'RIGHT',
      startDiffSide: null,
      originalLine: line,
      viewerCanReply: true,
      viewerCanResolve: true,
      viewerCanUnresolve: true,
      comments: nodes(
        bodies.map(({ by, html, minutes = 0, hunk = '@@ -1,2 +1,2 @@\n one\n+two', pending, review }) => ({
          id: this.id('COMMENT'),
          bodyHTML: html,
          createdAt: ago(minutes),
          state: pending ? ('PENDING' as const) : ('SUBMITTED' as const),
          diffHunk: hunk,
          viewerDidAuthor: by === VIEWER,
          author: actor(by),
          pullRequestReview: review ? { id: review } : null
        }))
      ),
      ...thread
    }
    pull.threads.push(raw)
    return raw
  }

  addRun(id: number, title: string, minutes: number, raw: Partial<RawRun>, jobs: RawJob[] = []): RawRun {
    const run: RawRun = {
      id,
      name: 'CI',
      display_title: title,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
      head_branch: 'main',
      head_sha: '0'.repeat(40),
      run_number: id,
      created_at: ago(minutes),
      updated_at: ago(minutes - 3),
      run_started_at: ago(minutes),
      html_url: `https://github.com/${this.slug}/actions/runs/${id}`,
      actor: { login: 'mia', avatar_url: '' },
      ...raw
    }
    this.runs.push(run)
    this.jobs.set(id, jobs)
    return run
  }

  // ------------------------------------------------------------------------------------------------

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://x')
    const token = request.headers.authorization?.replace('Bearer ', '')
    const entry: Asked = { method: request.method ?? '', path: pathname, operation: null, token, unchanged: false }
    this.asked.push(entry)
    const send = (status: number, value: unknown, headers: Record<string, string> = {}): void => {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      const etag = `"${createHash('sha1').update(text).digest('hex')}"`
      if (request.method === 'GET' && status === 200 && request.headers['if-none-match'] === etag) {
        entry.unchanged = true
        response.writeHead(304, { etag }).end()
        return
      }
      response.writeHead(status, { 'content-type': 'application/json', etag, ...headers }).end(text)
    }
    try {
      if (this.failWith) return send(this.failWith.status, { message: this.failWith.message, errors: this.failWith.errors }, this.failWith.headers)
      if (token !== TOKEN) return send(401, { message: 'Bad credentials' })
      if (pathname === '/graphql') {
        const { query, variables } = JSON.parse(Buffer.concat(chunks).toString()) as { query: string; variables: Record<string, unknown> }
        const operation = /(?:query|mutation) (\w+)/.exec(query)![1]!
        entry.operation = operation
        if (operation !== 'Change') return send(200, this.answer(operation, variables))
        const name = /\{ (\w+)\(input/.exec(query)![1]!
        entry.operation = name
        const input = variables.input as Record<string, unknown>
        this.changes.push({ name, input })
        this.change(name, input)
        return send(200, { data: { [name]: { clientMutationId: null } } })
      }
      if (entry.method === 'POST' && pathname === `/repos/${this.slug}/pulls`) return this.open(JSON.parse(Buffer.concat(chunks).toString()) as Opened, send)
      const found = this.rest(entry.method, pathname, searchParams)
      return found === undefined ? send(404, { message: 'Not Found' }) : send(entry.method === 'POST' ? 201 : 200, found)
    } catch (error) {
      send(500, { message: String(error) })
    }
  }

  /** Opens a pull request, or refuses it in the way that GitHub does. */
  private open(input: Opened, send: (status: number, value: unknown) => void): void {
    this.changes.push({ name: 'open', input: { ...input } })
    const [owner, branch] = input.head.includes(':') ? (input.head.split(':') as [string, string]) : [this.slug.split('/')[0]!, input.head]
    const tip = this.tipOf(branch)
    const refuse = (error: Record<string, string>): void => send(422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', ...error }] })
    if (!tip) return refuse({ field: 'head', code: 'invalid' })
    const isOpen = [...this.pulls.values()].some(({ raw }) => raw.state === 'OPEN' && raw.headRefName === branch && raw.baseRefName === input.base && raw.headRepositoryOwner?.login === owner)
    if (isOpen) return refuse({ code: 'custom', message: `A pull request already exists for ${owner}:${branch}.` })
    const number = Math.max(0, ...this.pulls.keys()) + 1
    this.addPull(number, input.title, 0, {
      bodyHTML: `<p>${input.body}</p>`, isDraft: input.draft, baseRefName: input.base, headRefName: branch, headRefOid: tip, baseRefOid: this.tipOf(input.base) ?? tip,
      createdAt: new Date().toISOString(), author: actor(VIEWER), viewerDidAuthor: true, isCrossRepository: input.head.includes(':'), headRepositoryOwner: { login: owner }
    })
    send(201, { number })
  }

  private rest(method: string, path: string, query: URLSearchParams): unknown {
    if (path === '/user') return { login: VIEWER, avatar_url: '' }
    const rest = path.replace(`/repos/${this.slug}/actions/`, '')
    if (rest === 'workflows') return { workflows: this.workflows }
    const list = /^(?:workflows\/(\d+)\/)?runs$/.exec(rest)
    if (list) {
      const [status, branch, page, size] = [query.get('status'), query.get('branch'), Number(query.get('page')), Number(query.get('per_page'))]
      const name = this.workflows.find(({ id }) => id === Number(list[1]))?.name
      const runs = this.runs
        .filter((run) => (!status || run.status === status || run.conclusion === status) && (!branch || run.head_branch === branch) && (!name || run.name === name))
        .toSorted((a, b) => b.id - a.id)
      return { total_count: runs.length, workflow_runs: runs.slice((page - 1) * size, page * size) }
    }
    const [, kind, id, action] = /^(runs|jobs)\/(\d+)(?:\/([\w-]+))?$/.exec(rest) ?? []
    const run = this.runs.find((one) => one.id === Number(id))
    if (kind === 'jobs' && action === 'logs') return this.logs.get(Number(id))
    if (kind !== 'runs' || !run) return undefined
    if (action === 'jobs') return { jobs: this.jobs.get(run.id) }
    if (method === 'POST') {
      this.changes.push({ name: action!, input: { id: run.id } })
      Object.assign(run, action === 'cancel' ? { status: 'completed', conclusion: 'cancelled' } : { status: 'queued', conclusion: null })
      return {}
    }
    return run
  }

  private answer(operation: string, variables: Record<string, unknown>): unknown {
    const page = (pulls: FakePull[], total: string) => {
      const from = Number(variables.after ?? 0)
      const to = from + Number(variables.first)
      const pageInfo = { hasNextPage: to < pulls.length, endCursor: String(to) }
      return { [total]: pulls.length, pageInfo, nodes: pulls.slice(from, to).map(({ raw }) => raw) }
    }
    const sorted = [...this.pulls.values()].toSorted((a, b) => Date.parse(b.raw.updatedAt) - Date.parse(a.raw.updatedAt))
    if (operation === 'Pulls') {
      const states = variables.states as string[]
      return { data: { viewer: { login: VIEWER }, repository: { pullRequests: page(sorted.filter(({ raw }) => states.includes(raw.state)), 'totalCount') } } }
    }
    if (operation === 'SearchPulls') {
      const query = String(variables.query)
      const words = query.split(' ').filter((word) => !word.includes(':'))
      const states = { 'is:open': 'OPEN', 'is:merged': 'MERGED', 'is:closed': 'CLOSED' }
      const state = Object.entries(states).find(([word]) => query.includes(word))?.[1]
      const found = sorted.filter(({ raw }) =>
        raw.state === state && words.every((word) => raw.title.toLowerCase().includes(word.toLowerCase())) && (!query.includes('author:@me') || raw.viewerDidAuthor)
      )
      return { data: { viewer: { login: VIEWER }, search: page(found, 'issueCount') } }
    }
    if (operation === 'PullForm') return { data: { repository: this.form } }
    if (operation === 'PullsFrom') {
      const found = sorted.filter(({ raw }) => raw.state === 'OPEN' && raw.headRefName === variables.branch)
      return { data: { repository: { pullRequests: nodes(found.map(({ raw }) => raw)) } } }
    }
    const pull = this.pulls.get(Number(variables.number))
    if (!pull) return { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }] }
    const pageInfo = { hasNextPage: false, hasPreviousPage: false, endCursor: null }
    const repository = {
      viewerPermission: 'WRITE',
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      viewerDefaultMergeMethod: 'SQUASH'
    }
    const parts: Record<string, unknown> = {
      PullSummary: pull.raw,
      Pull: pull.raw,
      Conversation: { timelineItems: { pageInfo, nodes: pull.timeline }, reviewThreads: nodes(pull.threads) },
      Commits: { commits: nodes(pull.commits) },
      ViewedFiles: { files: { pageInfo, nodes: pull.files.map((path) => ({ path, viewerViewedState: pull.viewed.has(path) ? 'VIEWED' : 'UNVIEWED' })) } }
    }
    return { data: { repository: { ...repository, pullRequest: parts[operation] } } }
  }

  /** Does what the changes do on GitHub, as far as it can be seen in the app. */
  private change(name: string, input: Record<string, unknown>): void {
    const text = (body: unknown): string => `<p>${String(body)}</p>`
    const byThread = (id: unknown): [FakePull, RawThread] | [] => {
      for (const pull of this.pulls.values()) {
        const thread = pull.threads.find((one) => one.id === id)
        if (thread) return [pull, thread]
      }
      return []
    }
    const byReview = (id: unknown): FakePull | undefined => [...this.pulls.values()].find(({ raw }) => raw.reviews?.nodes?.[0]?.id === id)
    const pull = [...this.pulls.values()].find(({ raw }) => raw.id === (input.pullRequestId ?? input.subjectId)) ?? byReview(input.pullRequestReviewId)
    const now = new Date().toISOString()
    const pendingOf = (one: FakePull) => one.raw.reviews?.nodes?.[0]
    const addThread = (one: FakePull, { path, line, side, startLine, body }: Record<string, unknown>): void => {
      const review = pendingOf(one)!
      review.comments.totalCount++
      const place = { path: String(path), line: Number(line), startLine: startLine ? Number(startLine) : null, diffSide: side as 'LEFT' | 'RIGHT' }
      this.addThread(one, place, [{ by: VIEWER, html: text(body), pending: true, review: review.id }])
    }
    const submit = (one: FakePull, id: string): void => {
      const event = String(input.event)
      const state = ({ APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' } as const)[event]!
      one.raw.reviews = nodes([])
      for (const thread of one.threads) for (const comment of thread.comments!.nodes!) comment!.state = 'SUBMITTED'
      one.timeline.push({ type: 'PullRequestReview', id, state, author: actor(VIEWER), submittedAt: now, bodyHTML: input.body ? text(input.body) : '' })
      if (state === 'COMMENTED') return
      one.raw.latestReviews = nodes([{ state, author: actor(VIEWER) }])
      one.raw.latestOpinionatedReviews = nodes([{ state, author: actor(VIEWER) }])
    }
    if (pull) pull.raw.updatedAt = now
    switch (name) {
      case 'addComment':
        pull!.timeline.push({ type: 'IssueComment', id: this.id('COMMENT'), author: actor(VIEWER), createdAt: now, bodyHTML: text(input.body) })
        break
      case 'addPullRequestReview': {
        const review = { id: this.id('REVIEW'), comments: { totalCount: 0 } }
        if (input.event) return submit(pull!, review.id)
        pull!.raw.reviews = nodes([review])
        for (const thread of input.threads as Record<string, unknown>[]) addThread(pull!, thread)
        break
      }
      case 'addPullRequestReviewThread':
        addThread(pull!, input)
        break
      case 'submitPullRequestReview':
        submit(pull!, String(input.pullRequestReviewId))
        break
      case 'deletePullRequestReview':
        pull!.threads = pull!.threads.filter((thread) => thread.comments!.nodes![0]!.state !== 'PENDING')
        pull!.raw.reviews = nodes([])
        break
      case 'addPullRequestReviewThreadReply': {
        const [, thread] = byThread(input.pullRequestReviewThreadId)
        thread!.comments!.nodes!.push({ ...thread!.comments!.nodes![0]!, id: this.id('COMMENT'), author: actor(VIEWER), viewerDidAuthor: true, bodyHTML: text(input.body), createdAt: now })
        break
      }
      case 'resolveReviewThread':
      case 'unresolveReviewThread':
        byThread(input.threadId)[1]!.isResolved = name === 'resolveReviewThread'
        break
      case 'markFileAsViewed':
        pull!.viewed.add(String(input.path))
        break
      case 'unmarkFileAsViewed':
        pull!.viewed.delete(String(input.path))
        break
      case 'mergePullRequest':
        Object.assign(pull!.raw, { state: 'MERGED', mergedBy: actor(VIEWER) })
        break
      case 'closePullRequest':
        pull!.raw.state = 'CLOSED'
        break
      case 'reopenPullRequest':
        pull!.raw.state = 'OPEN'
        break
    }
  }
}
