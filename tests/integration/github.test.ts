import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitHubClient } from '../../src/main/github/client'
import { Login } from '../../src/main/github/login'
import { GitHubProject } from '../../src/main/github/project'
import type { NewPull, PipelineQuery, PullQuery } from '../../src/shared/provider'
import { FakeGitHub, TOKEN, VIEWER, actor } from '../fake-github'
import { outcome } from './helpers'

const OPEN: PullQuery = { state: 'open', who: 'all', text: '' }
const ALL: PipelineQuery = { workflow: null, branch: null, state: 'all' }

let github: FakeGitHub
let address: string
let project: GitHubProject
/** What the command line tool answers when it is asked for a token. */
let tokens: (string | null)[]

function connect(): GitHubProject {
  const vault = { isEncryptionAvailable: () => false, encryptString: () => Buffer.of(), decryptString: () => '' }
  const login = new Login('/nowhere/github', vault, async () => (tokens.length > 1 ? tokens.shift()! : tokens[0]!))
  return new GitHubProject(new GitHubClient((url, init) => fetch(url, init), address, login), 'acme/project', '/repo')
}

beforeEach(async () => {
  tokens = [TOKEN]
  github = new FakeGitHub()
  address = await github.start()
  project = connect()
})
afterEach(() => github.stop())

const operations = () => github.asked.map(({ operation, path }) => operation ?? path)

describe('the list of pull requests', () => {
  it('reads only the pages it needs, and says nothing when nothing changed', async () => {
    for (let i = 1; i <= 120; i++) github.addPull(i, `Change ${i}`, i)
    const { version, value } = await project.pulls(OPEN, 0, null)
    expect([value!.pulls.length, value!.total, value!.hasMore]).toEqual([50, 120, true])
    // The first page has just been read, so only the second one is.
    const more = await project.pulls(OPEN, 100, version)
    expect(more.value!.pulls.map((pull) => pull.number)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(github.asked).toHaveLength(2)
    // From then on it takes one request to see that all of it is still the same.
    expect(await project.pulls(OPEN, 100, more.version)).toEqual({ version: more.version })
    expect(github.asked).toHaveLength(3)

    github.addPull(121, 'New', 0)
    const { value: after } = await project.pulls(OPEN, 100, more.version)
    expect(after!.pulls.slice(0, 2).map((pull) => pull.number)).toEqual([121, 1])
    expect(after!.pulls.length).toBe(101)
  })

  it('filters, searches and finds one by its number', async () => {
    github.addPull(1, 'Add tides', 1, { viewerDidAuthor: true })
    github.addPull(2, 'Add moons', 2, { isDraft: true, isCrossRepository: true, headRepositoryOwner: { login: 'huia' } })
    github.addPull(3, 'Old tides', 3, { state: 'MERGED' })
    const list = async (query: Partial<PullQuery>) => (await project.pulls({ ...OPEN, ...query }, 0, null)).value!.pulls.map((pull) => pull.number)
    expect(await list({})).toEqual([1, 2])
    expect(await list({ state: 'merged' })).toEqual([3])
    expect(await list({ who: 'mine' })).toEqual([1])
    expect(await list({ text: 'moons' })).toEqual([2])
    expect(await list({ text: '#3' })).toEqual([3])
    expect(await list({ text: '99' })).toEqual([])
    const { value } = await project.pulls(OPEN, 0, null)
    expect(value!.pulls[1]).toMatchObject({ state: 'draft', fork: 'huia' })
  })
})

describe('a review', () => {
  it('collects comments until it is sent', async () => {
    const { raw } = github.addPull(7, 'Add tides', 1)
    const read = async () => (await project.pull(7, null)).value!
    const talk = async () => (await project.conversation(7, null)).value!
    const range = { startSide: 'new', startLine: 3, side: 'new', line: 5 } as const
    const pull = await read()
    await project.startThread(pull, { path: 'a.ts', range, body: 'Why?', head: pull.headSha, review: null })
    expect((await read()).pending).toMatchObject({ comments: 1 })
    const review = (await read()).pending!.id
    await project.startThread(pull, { path: 'a.ts', range: { ...range, startLine: 5 }, body: 'And this', head: pull.headSha, review })
    expect(github.changes.map(({ name }) => name)).toEqual(['addPullRequestReview', 'addPullRequestReviewThread'])
    expect(github.changes[0]!.input).toEqual({
      pullRequestId: raw.id, commitOID: pull.headSha, threads: [{ path: 'a.ts', side: 'RIGHT', startSide: 'RIGHT', startLine: 3, line: 5, body: 'Why?' }]
    })
    // One line is not a range.
    expect(github.changes[1]!.input).toEqual({ pullRequestReviewId: review, path: 'a.ts', side: 'RIGHT', line: 5, body: 'And this' })
    expect((await talk()).threads.map(({ startLine, line, comments }) => [startLine, line, comments[0]!.pending])).toEqual([[3, 5, true], [null, 5, true]])

    await project.sendReview(pull, { verdict: 'changes', body: 'Two questions', head: pull.headSha, review })
    const after = await read()
    expect([after.pending, after.verdict, after.reviewers]).toEqual([null, 'changes', [expect.objectContaining({ name: VIEWER, state: 'changes' })]])
    const { items, threads } = await talk()
    expect(items.at(-1)).toMatchObject({ kind: 'review', state: 'changes', html: '<p>Two questions</p>' })
    expect(threads.every(({ comments }) => !comments[0]!.pending)).toBe(true)
  })

  it('marks files, answers and resolves', async () => {
    const pull = github.addPull(7, 'Add tides', 1)
    pull.files.push('a.ts', 'b.ts')
    const { id } = github.addThread(pull, { path: 'a.ts', line: 1 }, [{ by: 'mia', html: '<p>Why?</p>' }])
    const about = { id: pull.raw.id, number: 7 }
    await project.setViewed(about, 'b.ts', true)
    expect((await project.viewedFiles(7, null)).value).toEqual(['b.ts'])
    await project.reply(about, id, 'Because', null)
    await project.resolveThread(about, id, true)
    const { value } = await project.conversation(7, null)
    expect(value!.threads[0]).toMatchObject({ resolved: true, comments: [{ mine: false }, { mine: true, html: '<p>Because</p>' }] })
  })

  it('merges only what was looked at', async () => {
    github.addPull(7, 'Add tides', 1, { headRefOid: 'a'.repeat(40) })
    const { value: pull } = await project.pull(7, null)
    expect([pull!.merge, pull!.mergeMethods]).toEqual(['ready', ['squash', 'merge']])
    await project.mergePull(pull!, { method: 'squash', head: pull!.headSha })
    expect(github.changes[0]!.input).toMatchObject({ mergeMethod: 'SQUASH', expectedHeadOid: 'a'.repeat(40) })
    expect((await project.pull(7, null)).value).toMatchObject({ state: 'merged', mergedBy: { login: VIEWER } })
  })
})

describe('pipelines', () => {
  const step = (number: number, name: string, status: string, conclusion: string | null) => ({ number, name, status, conclusion })

  it('says where the ones that run have got to', async () => {
    github.addRun(2, 'Add tides', 1, { status: 'in_progress', conclusion: null }, [
      { id: 21, name: 'lint', status: 'completed', conclusion: 'success', html_url: null },
      { id: 22, name: 'test', status: 'in_progress', conclusion: null, html_url: null, steps: [step(1, 'Set up', 'completed', 'success'), step(2, 'Run tests', 'in_progress', null)] }
    ])
    github.addRun(1, 'Older', 9, { conclusion: 'failure' })
    const { version, value } = await project.pipelines(ALL, 0, null)
    expect(value!.pipelines.map(({ id, state, now }) => [id, state, now])).toEqual([
      [2, 'running', { job: 'test', step: 'Run tests', done: 1, total: 2 }],
      [1, 'failed', null]
    ])
    // Requests that find nothing new do not count towards GitHub's limit.
    github.asked.length = 0
    expect(await project.pipelines(ALL, 0, version)).toEqual({ version })
    expect(github.asked.map(({ unchanged }) => unchanged)).toEqual([true, true])
  })

  it('does not read pages again that are over', async () => {
    for (let i = 1; i <= 100; i++) github.addRun(i, `Run ${i}`, 200 - i, {})
    const { value } = await project.pipelines(ALL, 90, null)
    expect([value!.pipelines.length, value!.hasMore]).toEqual([90, true])
    github.asked.length = 0
    github.addRun(101, 'New', 0, {})
    const again = (await project.pipelines(ALL, 90, null)).value!.pipelines.map(({ id }) => id)
    expect(github.asked).toHaveLength(2)
    expect(again).toEqual([...new Set(again)].toSorted((a, b) => b - a))
    expect([again[0], again.length]).toEqual([101, 91])
  })

  it('reads logs, and starts and stops runs', async () => {
    const run = github.addRun(1, 'Add tides', 1, { conclusion: 'failure' }, [{ id: 11, name: 'test', status: 'completed', conclusion: 'failure', html_url: null }])
    github.logs.set(11, 'one\ntwo\n')
    expect(await project.jobLog(11)).toBe('one\ntwo\n')
    await project.rerun(1, 'failed')
    expect((await project.pipeline(1, null)).value!.state).toBe('queued')
    await project.cancelRun(1)
    expect([run.conclusion, ...github.changes.map(({ name }) => name)]).toEqual(['cancelled', 'rerun-failed-jobs', 'cancel'])
  })
})

describe('when GitHub refuses', () => {
  beforeEach(() => void github.addPull(1, 'Add tides', 1, { author: actor('mia') }))

  it('tries a new token from the command line tool once', async () => {
    tokens = ['expired', TOKEN]
    project = connect()
    expect((await project.pulls(OPEN, 0, null)).value!.total).toBe(1)
    expect(github.asked.map(({ token }) => token)).toEqual(['expired', TOKEN])
  })

  it('asks to sign in without a login that works', async () => {
    tokens = ['expired']
    expect(await outcome(connect().pulls(OPEN, 0, null))).toBe('signed-out')
    tokens = [null]
    github.asked.length = 0
    expect(await outcome(connect().pulls(OPEN, 0, null))).toBe('signed-out')
    expect(github.asked).toEqual([])
  })

  it('leaves it alone for as long as it wants', async () => {
    github.failWith = { status: 403, message: 'API rate limit exceeded', headers: { 'retry-after': '120' } }
    expect(await outcome(project.pulls(OPEN, 0, null))).toBe('rate-limited')
    github.failWith = null
    expect(await outcome(project.pulls(OPEN, 0, null))).toBe('rate-limited')
    expect(github.asked).toHaveLength(1)
    // The limits for pull requests and for pipelines are counted apart.
    expect(await outcome(project.pipelines(ALL, 0, null))).toBe('ok')
  })

  it('knows a problem over there from one over here', async () => {
    github.failWith = { status: 502, message: 'Bad gateway' }
    expect(await outcome(project.pulls(OPEN, 0, null))).toBe('offline')
    github.failWith = null
    await expect(project.pull(99, null)).rejects.toThrow('There is no pull request #99')
    await github.stop()
    expect(await outcome(project.pulls(OPEN, 0, null))).toBe('offline')
    expect(operations()).toEqual(['/graphql', 'Pull'])
  })
})

describe('opening a pull request', () => {
  const NEW: NewPull = { title: 'Add tides', body: 'High and low.', base: 'main', head: 'tides', from: 'acme/project', draft: false, editable: true }
  const sent = () => github.changes.at(-1)!.input

  it('knows where changes go, the templates and what it is a fork of', async () => {
    github.form = {
      defaultBranchRef: { name: 'next' },
      pullRequestTemplates: [{ filename: 'pull_request_template.md', body: '## What\r\n\r\n- [ ] Tested\r\n' }, { filename: 'empty.md', body: ' ' }],
      parent: { nameWithOwner: 'big/project' }
    }
    const { version, value } = await project.pullForm(null)
    expect(value).toEqual({ defaultBranch: 'next', templates: [{ name: 'pull_request_template.md', text: '## What\n\n- [ ] Tested' }], parent: 'big/project' })
    expect(await project.pullForm(version)).toEqual({ version })
  })

  it('sends a branch of the project itself, or one of a fork', async () => {
    github.addPull(7, 'Older', 5)
    expect(await project.createPull({ ...NEW, draft: true })).toBe(8)
    expect(sent()).toEqual({ title: 'Add tides', body: 'High and low.', base: 'main', head: 'tides', draft: true })
    expect((await project.pull(8, null)).value).toMatchObject({ title: 'Add tides', state: 'draft', head: 'tides', fork: null })

    expect(await project.createPull({ ...NEW, from: 'huia/project-1', editable: false })).toBe(9)
    expect(sent()).toMatchObject({ head: 'huia:tides', head_repo: 'project-1', maintainer_can_modify: false })
  })

  it('finds the ones that are open for a branch, and not those of a fork with the same name', async () => {
    github.addPull(1, 'Ours', 5, { headRefName: 'tides' })
    github.addPull(2, 'Theirs', 5, { headRefName: 'tides', isCrossRepository: true, headRepositoryOwner: { login: 'Huia' } })
    github.addPull(3, 'Merged', 5, { headRefName: 'tides', state: 'MERGED' })
    const from = async (slug: string) => (await project.pullsFrom(slug, 'tides', null)).value!.map(({ number }) => number)
    expect([await from('acme/project'), await from('huia/project'), await from('tane/project')]).toEqual([[1], [2], []])
  })

  it('gives the reason when GitHub refuses', async () => {
    await project.createPull(NEW)
    await expect(project.createPull(NEW)).rejects.toThrow('A pull request already exists for acme:tides.')
    github.tipOf = () => null
    await expect(project.createPull({ ...NEW, head: 'gone' })).rejects.toThrow('The head is invalid')
    github.failWith = { status: 403, message: 'Resource not accessible by personal access token' }
    await expect(project.createPull(NEW)).rejects.toThrow('Resource not accessible by personal access token')
  })
})
