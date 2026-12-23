import { lstatSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Journal } from '../../src/main/git/journal'
import type { Repo } from '../../src/main/git/repo'
import { Sandbox, WINDOWS, diverge, load, nextUndo, outcome, pause, rebaseWith, statusOf } from './helpers'

let box: Sandbox
let repo: Repo
let first: string
beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

const CLEAN = { staged: [], unstaged: [], conflicts: [] }

describe('undoing a hard reset', () => {
  it('keeps edits made between undo and redo', async () => {
    box.commit('second', { 'a.txt': 'two\n', 'b.txt': 'b\n' })
    box.write('a.txt', 'wip\n')
    await repo.reset(first, 'hard')
    await repo.undo()
    box.write('b.txt', 'new work\n')
    await repo.redo()
    await repo.undo()
    expect([box.read('a.txt'), box.read('b.txt')]).toEqual(['wip\n', 'new work\n'])
  })

  it('stashes the removed changes when they no longer fit', async () => {
    box.commit('second', { 'b.txt': 'b\n' })
    box.write('a.txt', 'precious\n')
    await repo.reset(first, 'hard')
    box.write('a.txt', 'later edit\n')
    expect((await repo.undo()).note).toMatch(/stash list/)
    expect(box.read('a.txt')).toBe('later edit\n')
    expect(box.git('show', 'stash@{0}:a.txt')).toBe('precious')
  })

  it.each(['', '.env\n'])('brings back an untracked file that was overwritten (ignored: %j)', async (ignore) => {
    const withFile = box.commit('with env', { '.env': 'committed\n' })
    box.git('rm', '-q', '.env')
    box.commit('without', { '.gitignore': ignore })
    box.write('.env', 'my secret\n')
    await repo.reset(withFile, 'hard')
    expect(box.read('.env')).toBe('committed\n')
    await repo.undo()
    expect(box.read('.env')).toBe('my secret\n')
  })

  // Git for Windows writes links as plain files.
  it.skipIf(WINDOWS)('does not write through a symbolic link', async () => {
    box.write('target.txt', 'target\n')
    symlinkSync('target.txt', join(box.root, 'link'))
    box.commit('link')
    unlinkSync(join(box.root, 'link'))
    box.write('link', 'my own file\n')
    await repo.discard(['link'], [])
    expect(lstatSync(join(box.root, 'link')).isSymbolicLink()).toBe(true)
    await repo.undo()
    expect([box.read('target.txt'), box.read('link')]).toEqual(['target\n', 'my own file\n'])
  })
})

describe('undoing an operation that stopped', () => {
  it('is not replaced by other steps taken while it waits', async () => {
    diverge(box)
    const tip = box.sha('feature')
    expect(await outcome(repo.rebase('main', 'feature'))).toBe('conflict')
    await repo.createTag('backup', tip, '')
    await repo.createBranch('spare', tip, false)
    await repo.resolve('a.txt', { kind: 'content', text: 'both\n' })
    await repo.continueOperation(null)
    expect(await nextUndo(repo)).toBe('Rebase onto main')
    await repo.undo()
    expect([box.branch(), box.sha('feature'), box.sha('backup'), box.sha('spare')]).toEqual(['main', tip, tip, tip])
  })

  it('is forgotten when a terminal finishes it', async () => {
    diverge(box)
    await outcome(repo.merge('feature', 'main', 'default'))
    box.write('a.txt', 'both\n')
    box.commit('merged in a terminal')
    box.commit('more work', { 'w.txt': 'w' })
    box.git('checkout', '-q', '-b', 'x', 'HEAD~1')
    box.commit('x', { 'w.txt': 'x' })
    box.git('checkout', '-q', 'main')
    expect(() => box.git('merge', 'x')).toThrow()
    await repo.resolve('w.txt', { kind: 'content', text: 'both' })
    await repo.continueOperation('second merge')
    await outcome(repo.undo())
    expect(box.subjects('main')).toContain('more work')
  })

  it('goes back to the branch it was started from when aborted', async () => {
    diverge(box)
    box.git('checkout', '-q', 'feature')
    expect(await outcome(repo.merge('feature', 'main', 'default'))).toBe('conflict')
    expect(box.branch()).toBe('main')
    await repo.abortOperation()
    expect(box.branch()).toBe('feature')
  })

  it('undoes an edit stop after a branch was made during it', async () => {
    const shas = ['b', 'c'].map((name) => box.commit(`add ${name}`, { [`${name}.txt`]: name }))
    const tip = box.sha('HEAD')
    await rebaseWith(repo, first, [{ sha: shas[0]!, action: 'edit' }, { sha: shas[1]!, action: 'pick' }])
    await repo.createBranch('backup', 'HEAD', false)
    box.commit('extra', { 'extra.txt': 'x' })
    await repo.continueOperation(null)
    expect(box.subjects()).toEqual(['add c', 'extra', 'add b', 'first'])
    await repo.undo()
    expect([box.branch(), box.sha('main')]).toEqual(['main', tip])
  })
})

describe('undo and redo', () => {
  it('only takes back the step it was asked for', async () => {
    await repo.createBranch('one', 'HEAD', false)
    const { id } = (await load(repo)).meta.undo!
    await repo.createBranch('two', 'HEAD', false)
    await expect(repo.undo(id)).rejects.toThrow(/Something else/)
    expect(box.git('branch')).toMatch(/one[\s\S]*two/)
    await repo.undo()
    await repo.undo(id)
    expect(box.git('branch')).not.toMatch(/one|two/)
  })

  it('records nothing when nothing changed', async () => {
    box.git('branch', 'merged')
    await repo.merge('merged', 'main', 'default')
    await repo.reset(first, 'hard')
    await repo.reset(first, 'mixed')
    expect(await nextUndo(repo)).toBeUndefined()
  })

  it('leaves every branch alone when files are in the way', async () => {
    box.commit('main only', { 'm.txt': 'm\n' })
    box.git('checkout', '-q', '-b', 'feature', first)
    box.commit('feature work', { 'b.txt': 'b\n' })
    const main = box.sha('main')
    await repo.merge('feature', 'main', 'no-ff')
    await repo.undo()
    box.write('m.txt', 'untracked\n')
    expect(await outcome(repo.redo())).toBe('dirty-worktree')
    expect([box.sha('main'), box.branch(), box.read('m.txt')]).toEqual([main, 'feature', 'untracked\n'])
    rmSync(join(box.root, 'm.txt'))
    await repo.redo()
    await repo.undo()
    expect(box.sha('main')).toBe(main)
  })

  it('does not overwrite an untracked file when redoing on the same branch', async () => {
    box.git('checkout', '-q', '-b', 'f')
    box.commit('f', { 'b.txt': 'b\n' })
    box.git('checkout', '-q', 'main')
    await repo.merge('f', 'main', 'no-ff')
    await repo.undo()
    box.write('b.txt', 'untracked work\n')
    expect(await outcome(repo.redo())).toBe('dirty-worktree')
    expect(box.read('b.txt')).toBe('untracked work\n')
  })

  it('takes back a restored version without leaving it staged', async () => {
    box.commit('second', { 'a.txt': 'two\n' })
    await repo.restoreFile(first, 'a.txt')
    expect((await statusOf(repo)).unstaged).toEqual([{ path: 'a.txt', status: 'M' }])
    await repo.undo()
    expect(await statusOf(repo)).toEqual(CLEAN)
  })

  it('brings back what was staged before a mixed reset', async () => {
    box.commit('second', { 'b.txt': 'b\n' })
    box.write('a.txt', 'staged\n')
    box.git('add', '-A')
    box.write('a.txt', 'unstaged\n')
    await repo.reset(first, 'mixed')
    await repo.undo()
    expect([box.git('show', ':a.txt'), box.read('a.txt'), box.git('show', ':b.txt')]).toEqual(['staged', 'unstaged\n', 'b'])
  })

  it('does not take an older stash for its own', async () => {
    box.write('a.txt', 'old stash\n')
    box.git('stash', 'push', '-q', '-m', 'older')
    box.write('a.txt', 'mine\n')
    await repo.stashPush({ message: 'mine', untracked: false, keepIndex: false })
    await repo.undo()
    box.git('checkout', '--', 'a.txt')
    await expect(repo.redo()).rejects.toThrow(/no changes to stash/)
    expect(box.git('stash', 'list')).toMatch(/^stash@\{0\}: On main: older$/)
  })

  it('renames a branch back, also when only its case changed or a worktree uses it', async () => {
    box.git('checkout', '-q', '-b', 'Topic')
    const tip = box.commit('on topic', { 't.txt': 't' })
    box.git('pack-refs', '--all')
    await repo.renameBranch('Topic', 'topic')
    await repo.undo()
    expect(box.git('for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/')).toContain(`Topic ${tip}`)
    box.git('worktree', 'add', '-q', '-b', 'used', join(box.dir, 'linked'))
    await repo.renameBranch('used', 'renamed')
    await repo.undo()
    expect(box.git('branch', '--format=%(refname:short)').split('\n')).toEqual(['Topic', 'main', 'used'])
  })

  it.each(['main', 'master'])('goes back to an empty repository on %s', async (head) => {
    const origin = box.addOrigin()
    const fresh = new Sandbox()
    try {
      fresh.git('symbolic-ref', 'HEAD', `refs/heads/${head}`)
      fresh.git('remote', 'add', 'origin', origin)
      fresh.git('fetch', '-q', 'origin')
      const empty = await fresh.open()
      await empty.checkoutRemote('origin/main', 'main', 'keep')
      await empty.undo()
      expect([await statusOf(empty), fresh.exists('a.txt'), fresh.branch()]).toEqual([CLEAN, false, head])
      await empty.redo()
      expect([await statusOf(empty), fresh.read('a.txt'), fresh.branch()]).toEqual([CLEAN, 'one\n', 'main'])
    } finally {
      fresh.destroy()
    }
  })

  it('waits for a program that has a file open', async () => {
    box.write('a.txt', 'changed\n')
    await repo.discard(['a.txt'], [])
    const reader = await open(join(box.root, 'a.txt'), 'r')
    const undone = repo.undo()
    await pause(150)
    await reader.close()
    await undone
    expect(box.read('a.txt')).toBe('changed\n')
  })

  it('never leaves a file missing while it is put back', async () => {
    box.write('a.txt', 'changed\n')
    await repo.discard(['a.txt'], [])
    let missing = 0
    let done = false
    const watch = (async () => {
      while (!done) {
        if (!box.exists('a.txt')) missing++
        await new Promise((resolve) => setImmediate(resolve))
      }
    })()
    await repo.undo()
    done = true
    await watch
    expect([missing, box.read('a.txt')]).toEqual([0, 'changed\n'])

    // When the old contents cannot be read, the file stays as it is.
    const journal = new Journal(box.root)
    await expect(journal.putBack([{ path: 'a.txt', kind: 'file', blob: '0'.repeat(40), mode: 0o644 }])).rejects.toThrow()
    expect([box.read('a.txt'), box.git('status', '--short')]).toEqual(['changed\n', ' M a.txt'])
  })
})
