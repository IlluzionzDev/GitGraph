import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { Sandbox, lines, load, outcome } from './helpers'

let box: Sandbox
let repo: Repo
let origin: string
let base: string

/** A pull request from a fork: no branch here or on the remote leads to its commits. */
function push(files: Record<string, string>, onto = base): string {
  const other = `${box.dir}/fork-${Object.keys(files).join('-')}`
  box.gitIn(box.dir, 'clone', '-q', origin, other)
  box.gitIn(other, 'checkout', '-q', '--detach', onto)
  for (const [name, text] of Object.entries(files)) box.write(`../fork-${Object.keys(files).join('-')}/${name}`, text)
  box.gitIn(other, 'add', '-A')
  box.gitIn(other, 'commit', '-q', '-m', `add ${Object.keys(files).join(', ')}`)
  box.gitIn(other, 'push', '-q', 'origin', '+HEAD:refs/pull/7/head')
  return box.gitIn(other, 'rev-parse', 'HEAD')
}

beforeEach(async () => {
  box = new Sandbox()
  base = box.commit('first', { 'a.txt': lines(1, 5) })
  origin = box.addOrigin()
  box.gitIn(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('the changes of a pull request', () => {
  it('are there without changing anything in the repository', async () => {
    const head = push({ 'b.txt': 'new\n' })
    // Work on the target since then is not part of it.
    const main = box.commit('second', { 'a.txt': lines(1, 9) })
    box.git('push', '-q', 'origin', 'main')
    const refs = box.git('for-each-ref')
    const changes = await repo.pullChanges({ remote: 'origin', baseSha: main, headSha: head })
    expect([changes.from, changes.to]).toEqual([base, head])
    expect(changes.files).toMatchObject([{ path: 'b.txt', additions: 1 }])
    expect(box.git('for-each-ref')).toBe(refs)
    expect(box.exists('.git/FETCH_HEAD')).toBe(false)
    // The second time there is nothing to fetch.
    box.git('remote', 'set-url', 'origin', '/nowhere')
    expect((await repo.pullChanges({ remote: 'origin', baseSha: main, headSha: head })).files).toHaveLength(1)
  })

  it('refuses what is not a commit or a remote', async () => {
    const head = push({ 'b.txt': 'new\n' })
    await expect(repo.pullChanges({ remote: 'origin', baseSha: '--upload-pack=x', headSha: head })).rejects.toThrow('not commits')
    await expect(repo.pullChanges({ remote: '--upload-pack=x', baseSha: base, headSha: head })).rejects.toThrow()
  })
})

describe('checking out a pull request', () => {
  const target = (sha: string) => ({ remote: 'origin', ref: 'refs/pull/7/head', sha, branch: 'pr/7' })

  it('makes a branch that Pull works on, and later moves it on', async () => {
    const first = push({ 'b.txt': 'new\n' })
    await repo.checkoutPull(target(first), 'keep')
    expect([box.branch(), box.sha('HEAD'), box.read('b.txt')]).toEqual(['pr/7', first, 'new\n'])
    const second = push({ 'c.txt': 'more\n' }, first)
    await repo.pull('ff-only')
    expect(box.sha('HEAD')).toBe(second)

    box.git('checkout', '-q', 'main')
    const third = push({ 'd.txt': 'even more\n' }, second)
    await repo.checkoutPull(target(third), 'keep')
    expect([box.branch(), box.sha('HEAD')]).toEqual(['pr/7', third])
  })

  it('keeps your own commits when the pull request was rewritten', async () => {
    await repo.checkoutPull(target(push({ 'b.txt': 'new\n' })), 'keep')
    const own = box.commit('my own', { 'e.txt': 'mine\n' })
    await outcome(repo.checkoutPull(target(push({ 'c.txt': 'rewritten\n' })), 'keep'))
    expect([box.branch(), box.sha('HEAD')]).toEqual(['pr/7', own])
  })

  it('can be undone', async () => {
    await load(repo)
    await repo.checkoutPull(target(push({ 'b.txt': 'new\n' })), 'keep')
    await repo.undo()
    expect([box.branch(), box.sha('HEAD')]).toEqual(['main', base])
  })
})

describe('a new pull request', () => {
  /** Starts a branch in the way that makes git follow the branch it came from. */
  const start = (name: string) => box.git('checkout', '-q', '-b', name, 'origin/main')

  it('is compared with where the branch started, without asking the remote', async () => {
    start('feature')
    box.commit('add b\n\nBecause a was lonely.', { 'b.txt': 'new\n' })
    const head = box.commit('add c\n\nAnd b too.', { 'c.txt': 'new\n' })
    box.git('checkout', '-q', 'main')
    const main = box.commit('second', { 'a.txt': lines(1, 9) })
    box.git('remote', 'set-url', 'origin', '/nowhere')

    const changes = await repo.newChanges(main, head)
    expect([changes.from, changes.to, changes.total, changes.message]).toEqual([base, head, 2, 'And b too.'])
    expect(changes.files.map(({ path }) => path)).toEqual(['b.txt', 'c.txt'])
    expect(changes.commits.map(({ subject }) => subject)).toEqual(['add c', 'add b'])
    expect(await repo.newChanges(head, head)).toMatchObject({ files: [], commits: [], total: 0 })
  })

  it('counts more commits than it lists', async () => {
    const who = 'A <a@example.com>'
    const steps = Array.from({ length: 252 }, (_, i) => `commit refs/heads/long\ncommitter ${who} ${1_800_000_000 + i} +0000\ndata <<END\nstep ${i}\nEND\n${i ? '' : `from ${base}\n`}\n`)
    execFileSync('git', ['fast-import', '--quiet'], { cwd: box.root, input: steps.join('') })
    const { commits, total } = await repo.newChanges(base, box.sha('long'))
    expect([commits.length, commits[0]!.subject, total]).toEqual([250, 'step 251', 252])
  })

  it('says so when branches have nothing in common', async () => {
    box.git('checkout', '-q', '--orphan', 'other')
    const other = box.commit('unrelated', { 'z.txt': 'z\n' })
    await expect(repo.newChanges(base, other)).rejects.toThrow('no history in common')
    await expect(repo.newChanges('--output=x', other)).rejects.toThrow('not commits')
  })

  it('pushes to the name it is given, and only follows that when told to', async () => {
    start('feature')
    const head = box.commit('add b', { 'b.txt': 'new\n' })
    await repo.push({ branch: 'feature', publish: { remote: 'origin', name: 'feature', track: false } })
    expect(box.git('rev-parse', '--abbrev-ref', 'feature@{upstream}')).toBe('origin/main')
    expect([box.gitIn(origin, 'rev-parse', 'feature'), box.gitIn(origin, 'rev-parse', 'main')]).toEqual([head, base])
    await repo.push({ branch: 'feature', publish: { remote: 'origin', name: 'feature' } })
    expect(box.git('rev-parse', '--abbrev-ref', 'feature@{upstream}')).toBe('origin/feature')
  })
})
