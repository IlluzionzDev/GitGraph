import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { DIFF, QUERY, Sandbox, diverge, outcome } from './helpers'

let box: Sandbox
let repo: Repo
let first: string

beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('snapshot', () => {
  it('reads refs and skips the log when nothing moved', async () => {
    box.git('branch', 'topic/x')
    box.git('tag', '-a', 'v1', '-m', 'release')
    const snapshot = await repo.snapshot(QUERY, null)
    expect(snapshot.meta.head).toEqual({ branch: 'main', sha: first, detached: false })
    expect(snapshot.meta.refs.map((r) => [r.kind, r.name, r.sha])).toEqual([
      ['local', 'main', first],
      ['local', 'topic/x', first],
      ['tag', 'v1', first]
    ])
    expect((await repo.snapshot(QUERY, snapshot.logKey)).commits).toBeUndefined()
    box.commit('second')
    expect((await repo.snapshot(QUERY, snapshot.logKey)).commits).toHaveLength(2)
  })

  it('limits, hides and isolates branches', async () => {
    diverge(box)
    const all = await repo.snapshot(QUERY, null)
    expect(all.commits).toHaveLength(3)
    expect((await repo.snapshot({ ...QUERY, hidden: ['refs/heads/feature'] }, null)).commits).toHaveLength(2)
    const solo = await repo.snapshot({ ...QUERY, solo: ['refs/heads/feature'] }, null)
    expect(solo.commits!.map((c) => c.subject)).toEqual(['feature change', 'first'])
    const limited = await repo.snapshot({ ...QUERY, limit: 1 }, null)
    expect([limited.commits!.length, limited.hasMore]).toEqual([1, true])
  })
})

describe('commit', () => {
  it('amends an empty commit, but does not empty a commit by amending', async () => {
    box.commit('has a file', { 'extra.txt': 'x\n' })
    box.git('rm', '-q', 'extra.txt')
    await expect(repo.commit({ message: 'gone', amend: true, noVerify: false })).rejects.toThrow('leave the last commit empty')
    box.git('commit', '-q', '-m', 'removed')
    box.git('commit', '-q', '--allow-empty', '-m', 'emtpy')
    await repo.commit({ message: 'empty', amend: true, noVerify: false })
    expect(box.git('log', '-1', '--format=%s')).toBe('empty')
  })

  it('commits, amends and undoes back to staged changes', async () => {
    box.write('a.txt', 'two\n')
    await repo.stageAll()
    await repo.commit({ message: 'second\n\n# not a comment', amend: false, noVerify: false })
    expect(box.git('log', '-1', '--format=%B')).toBe('second\n\n# not a comment')
    await repo.commit({ message: 'renamed', amend: true, noVerify: false })
    expect(box.subjects()).toEqual(['renamed', 'first'])
    await repo.undo()
    expect(box.subjects()).toEqual(['second', 'first'])
    await repo.undo()
    expect(box.subjects()).toEqual(['first'])
    expect((await repo.status()).staged.map((f) => f.path)).toEqual(['a.txt'])
    await repo.redo()
    expect(box.subjects()).toEqual(['second', 'first'])
  })
})

describe('branches', () => {
  it('creates, renames, deletes and undoes, keeping the upstream', async () => {
    box.addOrigin()
    await repo.createBranch('topic', 'HEAD', true)
    box.commit('topic work', { 'b.txt': 'b\n' })
    await repo.push({ branch: 'topic', publish: { remote: 'origin', name: 'topic' } })
    await repo.checkout('main', 'keep')
    const tip = box.sha('topic')
    await repo.deleteBranch('topic', true)
    expect(box.git('branch', '--list', 'topic')).toBe('')
    await repo.undo()
    expect(box.sha('topic')).toBe(tip)
    expect(box.git('rev-parse', '--abbrev-ref', 'topic@{upstream}')).toBe('origin/topic')
    await repo.renameBranch('topic', 'renamed')
    await repo.undo()
    expect(box.git('branch', '--list', '--format=%(refname:short)')).toBe('main\ntopic')
  })

  it('reports an unmerged branch, and undoes create with checkout', async () => {
    diverge(box)
    expect(await outcome(repo.deleteBranch('feature', false))).toBe('not-merged')
    await repo.createBranch('new', first, true)
    expect(box.git('branch', '--show-current')).toBe('new')
    await repo.undo()
    expect(box.git('branch', '--show-current')).toBe('main')
    expect(box.git('branch', '--list', 'new')).toBe('')
  })

  it('stashes local changes around a checkout when asked', async () => {
    diverge(box)
    box.write('a.txt', 'main\nlocal\n')
    expect(await outcome(repo.checkout('feature', 'keep'))).toBe('dirty-worktree')
    box.write('a.txt', 'main\n')
    box.write('a2.txt', 'untracked\n')
    await repo.checkout('feature', 'stash')
    expect(box.git('branch', '--show-current')).toBe('feature')
    expect(box.read('a2.txt')).toBe('untracked\n')
  })

  it('rejects names that look like options', async () => {
    await expect(repo.createBranch('--force', 'HEAD', false)).rejects.toThrow(/not a valid name/)
  })
})

describe('inspection', () => {
  it('reads details, diffs, blame, file history and search', async () => {
    const second = box.commit('second: add line', { 'a.txt': 'one\ntwo\n' })
    box.git('mv', 'a.txt', 'b.txt')
    const third = box.commit('rename')
    const details = await repo.commitDetails(second)
    expect(details.files).toEqual([{ status: 'M', path: 'a.txt', additions: 1, deletions: 0 }])
    expect((await repo.commitDetails(first)).files[0]).toMatchObject({ status: 'A' })
    expect((await repo.commitDetails(third)).files[0]).toMatchObject({ status: 'R', oldPath: 'a.txt', path: 'b.txt' })

    const diff = await repo.diff({ kind: 'commit', sha: second, parent: first, path: 'a.txt' }, DIFF)
    expect(diff.patch).toContain('+two')
    expect([diff.oldText, diff.newText]).toEqual(['one\n', 'one\ntwo\n'])

    expect((await repo.blame('b.txt', null)).map((l) => [l.sha, l.text])).toEqual([[first, 'one'], [second, 'two']])
    expect((await repo.fileHistory('b.txt', null)).map((e) => e.path)).toEqual(['b.txt', 'a.txt', 'a.txt'])
    expect(await repo.search('ADD LINE')).toEqual([second])
    expect(await repo.search('change: two')).toContain(second)
    expect(await repo.search('file: a.txt')).toContain(first)
    expect(await repo.search('author: test user')).toHaveLength(3)
    expect(await repo.search(first.slice(0, 8))).toEqual([first])
    expect(await repo.reflog()).toHaveLength(3)
  })

  it('returns images as data URLs', async () => {
    box.write('i.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
    const diff = await repo.diff({ kind: 'unstaged', path: 'i.png', untracked: true }, DIFF)
    expect(diff.image).toEqual({ before: null, after: expect.stringMatching(/^data:image\/png;base64,/) })
  })

  it('exports a patch and applies it elsewhere', async () => {
    const second = box.commit('second', { 'a.txt': 'two\n' })
    const patch = await repo.patchText(second)
    box.git('reset', '-q', '--hard', first)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(`${box.dir}/x.patch`, patch)
    await repo.applyPatchFile(`${box.dir}/x.patch`)
    expect(box.subjects()).toEqual(['second', 'first'])
  })

  it('manages worktrees', async () => {
    const path = `${box.dir}/linked`
    await repo.addWorktree(path, 'linked', true)
    const { worktrees } = (await repo.snapshot(QUERY, null)).meta
    expect(worktrees.map((w) => [w.branch, w.isMain, w.isCurrent])).toEqual([['main', true, true], ['linked', false, false]])
    await repo.removeWorktree(path, false)
    expect((await repo.snapshot(QUERY, null)).meta.worktrees).toHaveLength(1)
  })
})
