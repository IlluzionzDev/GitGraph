import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { parseConflicts } from '../../src/shared/conflict'
import { Sandbox, diverge, operation, outcome, statusOf } from './helpers'

let box: Sandbox
let repo: Repo
let first: string

beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('merge and conflicts', () => {
  it('merges a branch into another one and undoes it', async () => {
    box.git('checkout', '-q', '-b', 'feature')
    box.commit('feature work', { 'b.txt': 'b\n' })
    await repo.merge('feature', 'main', 'no-ff')
    expect(box.git('branch', '--show-current')).toBe('main')
    expect(box.git('rev-list', '--count', 'HEAD')).toBe('3')
    await repo.undo()
    expect(box.git('branch', '--show-current')).toBe('feature')
    expect(box.sha('main')).toBe(first)
    await repo.redo()
    expect(box.git('rev-list', '--count', 'main')).toBe('3')
  })

  it('stops on a conflict, resolves it and undoes the whole merge', async () => {
    diverge(box)
    const before = box.sha('main')
    expect(await outcome(repo.merge('feature', 'main', 'default'))).toBe('conflict')
    expect(await operation(repo)).toMatchObject({ kind: 'merge', ours: 'main', theirs: 'feature' })
    const conflict = await repo.conflict('a.txt')
    expect(parseConflicts(conflict.merged)[0]).toMatchObject({ ours: ['main'], base: ['one'], theirs: ['feature'] })
    await repo.resolve('a.txt', { kind: 'content', text: 'both\n' })
    expect((await statusOf(repo)).conflicts).toEqual([])
    await repo.continueOperation('merged by hand')
    expect(box.subjects()[0]).toBe('merged by hand')
    expect(await operation(repo)).toBeNull()
    await repo.undo()
    expect(box.sha('main')).toBe(before)
    expect(box.read('a.txt')).toBe('main\n')
  })

  it('takes one side, including a deletion, and aborts', async () => {
    box.git('checkout', '-q', '-b', 'feature')
    box.git('rm', '-q', 'a.txt')
    box.git('commit', '-q', '-m', 'delete')
    box.git('checkout', '-q', 'main')
    box.commit('edit', { 'a.txt': 'edited\n' })
    expect(await outcome(repo.merge('feature', 'main', 'default'))).toBe('conflict')
    expect((await statusOf(repo)).conflicts).toEqual([{ path: 'a.txt', code: 'UD' }])
    await repo.resolve('a.txt', { kind: 'side', side: 'theirs' })
    expect(box.exists('a.txt')).toBe(false)
    await repo.abortOperation()
    expect(box.read('a.txt')).toBe('edited\n')
    expect(await operation(repo)).toBeNull()
  })
})

describe('rebase, cherry-pick, revert and reset', () => {
  it('rebases through a conflict and undoes it', async () => {
    diverge(box)
    const tip = box.sha('feature')
    expect(await outcome(repo.rebase('main', 'feature'))).toBe('conflict')
    expect(await operation(repo)).toMatchObject({ kind: 'rebase', step: 1, total: 1, ours: 'main' })
    await repo.resolve('a.txt', { kind: 'side', side: 'theirs' })
    await repo.continueOperation(null)
    expect(box.subjects('feature')).toEqual(['feature change', 'main change', 'first'])
    await repo.undo()
    expect(box.sha('feature')).toBe(tip)
  })

  it('reorders, rewords, squashes and drops in an interactive rebase', async () => {
    const shas = ['b', 'c', 'd', 'e'].map((name) => box.commit(`add ${name}`, { [`${name}.txt`]: name }))
    const tip = box.sha('HEAD')
    const { commits, merges, tip: start } = await repo.rebaseCandidates(first)
    expect([commits.map((c) => c.subject), merges]).toEqual([['add b', 'add c', 'add d', 'add e'], 0])
    await repo.rebaseInteractive(first, [
      { sha: shas[1]!, action: 'reword', message: "it's c\n\nwith a body" },
      { sha: shas[0]!, action: 'pick' },
      { sha: shas[2]!, action: 'squash', message: 'b and d' },
      { sha: shas[3]!, action: 'drop' }
    ], start)
    expect(box.subjects()).toEqual(['b and d', "it's c", 'first'])
    expect(box.git('log', '-1', '--format=%b', 'HEAD~1')).toBe('with a body')
    expect([box.exists('d.txt'), box.exists('e.txt')]).toEqual([true, false])
    await repo.undo()
    expect(box.sha('HEAD')).toBe(tip)
  })

  it('cherry-picks a merge commit, and reverts', async () => {
    box.git('checkout', '-q', '-b', 'feature')
    box.commit('feature work', { 'b.txt': 'b\n' })
    box.git('checkout', '-q', '-b', 'other', first)
    box.git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature')
    const merge = box.sha('HEAD')
    box.git('checkout', '-q', 'main')
    await repo.cherryPick([merge], true)
    expect(box.read('b.txt')).toBe('b\n')
    await repo.revert(box.sha('HEAD'))
    expect(box.exists('b.txt')).toBe(false)
  })

  it('undoes a hard reset together with uncommitted work', async () => {
    box.commit('second', { 'a.txt': 'two\n' })
    box.write('a.txt', 'uncommitted\n')
    await repo.reset(first, 'hard')
    expect(box.read('a.txt')).toBe('one\n')
    await repo.undo()
    expect(box.subjects()).toEqual(['second', 'first'])
    expect(box.read('a.txt')).toBe('uncommitted\n')
    await repo.redo()
    expect(box.read('a.txt')).toBe('one\n')
  })

  it('refuses to undo after the repository moved', async () => {
    box.write('a.txt', 'two\n')
    await repo.stageAll()
    await repo.commit({ message: 'second', amend: null, noVerify: false })
    box.commit('made in a terminal')
    await expect(repo.undo()).rejects.toThrow(/has changed since/)
  })
})
