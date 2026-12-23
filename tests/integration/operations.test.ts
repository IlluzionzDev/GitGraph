import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { Sandbox, diverge, load, operation, outcome, rebaseWith, statusOf } from './helpers'

let box: Sandbox
let repo: Repo
let first: string
beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

const HASHES = '#42 fix the thing\n\n# Heading\nbody'
const message = (rev = 'HEAD'): string => box.git('log', '-1', '--format=%B', rev)
const latin = (text: string): Buffer => Buffer.from(text, 'latin1')

describe('staging everything during a merge', () => {
  beforeEach(async () => {
    diverge(box)
    expect(await outcome(repo.merge('feature', 'main', 'default'))).toBe('conflict')
  })

  it('leaves files with conflicts alone', async () => {
    box.write('extra.txt', 'x')
    await repo.stageAll()
    const status = await statusOf(repo)
    expect([status.staged.map((f) => f.path), status.conflicts.map((f) => f.path)]).toEqual([['extra.txt'], ['a.txt']])
  })

  it('stages every other kind of change', async () => {
    await repo.abortOperation()
    box.commit('more', { 'gone.txt': 'g\n', 'edit.txt': 'e\n', '[id].txt': 'i\n', '.gitignore': 'build/\n' })
    expect(await outcome(repo.merge('feature', 'main', 'default'))).toBe('conflict')
    unlinkSync(join(box.root, 'gone.txt'))
    for (const name of ['edit.txt', '[id].txt', ' space.txt', 'new/deep/n.txt', 'build/o.js']) box.write(name, 'x\n')
    await repo.stageAll()
    const status = await statusOf(repo)
    expect(status.conflicts.map((f) => f.path)).toEqual(['a.txt'])
    expect(status.unstaged).toEqual([])
    expect(status.staged.map((f) => f.path).toSorted()).toEqual([' space.txt', '[id].txt', 'edit.txt', 'gone.txt', 'new/deep/n.txt'])
  })

  it('keeps the merge when unstaging everything', async () => {
    await repo.resolve('a.txt', { kind: 'content', text: 'both\n' })
    await repo.unstageAll()
    expect(await operation(repo)).toMatchObject({ kind: 'merge' })
    await repo.stageAll()
    await repo.continueOperation('finished')
    expect(box.git('log', '-1', '--format=%P').split(' ')).toHaveLength(2)
  })

  it('refuses a hard reset, and writes a clean message when none was typed', async () => {
    await expect(repo.reset(first, 'hard')).rejects.toThrow(/conflicts/)
    await repo.resolve('a.txt', { kind: 'content', text: 'both\n' })
    await repo.continueOperation(null)
    expect(message()).toBe("Merge branch 'feature'")
  })
})

it('unstages everything in a repository without commits', async () => {
  const empty = new Sandbox()
  try {
    const fresh = await empty.open()
    empty.write('a.txt', 'a')
    await fresh.stageAll()
    expect((await statusOf(fresh)).staged).toHaveLength(1)
    await fresh.unstageAll()
    expect(await statusOf(fresh)).toMatchObject({ staged: [], unstaged: [{ path: 'a.txt', status: '?' }] })
  } finally {
    empty.destroy()
  }
})

describe('conflicts in things that are not text', () => {
  it('offers both sides of a submodule and never touches its folder', async () => {
    const lib = join(box.dir, 'lib')
    mkdirSync(lib)
    const inLib = (...args: string[]): string => box.gitIn(lib, ...args)
    inLib('init', '-q', '-b', 'main')
    writeFileSync(join(lib, 'l.txt'), '0\n')
    inLib('add', '-A')
    inLib('commit', '-q', '-m', '0')
    inLib('checkout', '-q', '-b', 'x')
    inLib('commit', '-q', '--allow-empty', '-m', 'x')
    const x = inLib('rev-parse', 'HEAD')
    inLib('checkout', '-q', 'main')
    inLib('commit', '-q', '--allow-empty', '-m', 'y')
    const y = inLib('rev-parse', 'HEAD')
    const sub = join(box.root, 'sub')
    box.git('submodule', '--quiet', 'add', lib, 'sub')
    box.gitIn(sub, 'checkout', '-q', `${y}~1`)
    box.commit('add sub')
    box.git('checkout', '-q', '-b', 'f')
    box.gitIn(sub, 'checkout', '-q', x)
    box.commit('f')
    box.git('checkout', '-q', 'main')
    box.gitIn(sub, 'checkout', '-q', y)
    box.commit('m')
    writeFileSync(join(sub, 'uncommitted.txt'), 'my work\n')
    expect(await outcome(repo.merge('f', 'main', 'default'))).toBe('conflict')
    expect(await repo.conflict('sub')).toMatchObject({ kind: 'submodule', hasOurs: true, hasTheirs: true })
    await repo.resolve('sub', { kind: 'side', side: 'theirs' })
    expect(box.git('ls-files', '-s', 'sub')).toBe(`160000 ${x} 0\tsub`)
    expect([existsSync(join(sub, 'l.txt')), existsSync(join(sub, 'uncommitted.txt'))]).toEqual([true, true])
  })

  it('takes a whole side of a symbolic link', async () => {
    const link = join(box.root, 'link')
    const point = (target: string): void => {
      if (lstatSync(link, { throwIfNoEntry: false })) unlinkSync(link)
      symlinkSync(target, link)
    }
    box.write('t2', 'T2\n')
    point('a.txt')
    box.commit('link')
    box.git('checkout', '-q', '-b', 'f')
    point('t1')
    box.commit('f')
    box.git('checkout', '-q', 'main')
    point('t2')
    box.commit('m')
    await outcome(repo.merge('f', 'main', 'default'))
    expect(await repo.conflict('link')).toMatchObject({ kind: 'link', merged: '' })
    await repo.resolve('link', { kind: 'side', side: 'theirs' })
    expect([box.git('cat-file', '-p', ':link'), box.read('t2')]).toEqual(['t1', 'T2\n'])
  })

  it('does not merge text that is not UTF-8', async () => {
    box.write('l.txt', latin('café\nmid\n'))
    box.commit('latin')
    box.git('checkout', '-q', '-b', 'f')
    box.write('l.txt', latin('café\ntheirs\n'))
    box.commit('f')
    box.git('checkout', '-q', 'main')
    box.write('l.txt', latin('café\nours\n'))
    box.commit('m')
    await outcome(repo.merge('f', 'main', 'default'))
    expect(await repo.conflict('l.txt')).toMatchObject({ kind: 'encoding', merged: '' })
    await repo.resolve('l.txt', { kind: 'side', side: 'theirs' })
    expect(readFileSync(join(box.root, 'l.txt')).equals(latin('café\ntheirs\n'))).toBe(true)
  })

  it('does not add a line break that neither side had', async () => {
    box.commit('base', { 'n.txt': 'a\nb' })
    box.git('checkout', '-q', '-b', 'f')
    box.commit('f', { 'n.txt': 'a\ntheirs' })
    box.git('checkout', '-q', 'main')
    box.commit('m', { 'n.txt': 'a\nours' })
    await outcome(repo.merge('f', 'main', 'default'))
    expect((await repo.conflict('n.txt')).merged).toMatch(/theirs$/)
  })
})

describe('interactive rebase', () => {
  it('refuses a plan for a branch that has moved, or for another branch', async () => {
    const b = box.commit('add b', { 'b.txt': 'b' })
    const { tip } = await repo.rebaseCandidates(first)
    const later = box.commit('from a terminal', { 'c.txt': 'c' })
    const steps = [{ sha: b, action: 'pick' as const }]
    await expect(repo.rebaseInteractive(first, steps, tip)).rejects.toThrow(/has changed/)
    expect(box.sha('main')).toBe(later)
    box.git('checkout', '-q', '-b', 'other')
    await expect(repo.rebaseInteractive(first, steps, { ...tip, sha: later })).rejects.toThrow(/has changed/)
  })

  it('does not rename another commit when a reworded one is skipped', async () => {
    const b = box.commit('add b', { 'b.txt': 'b\n' })
    const c = box.commit('edit a', { 'a.txt': 'two\n' })
    const d = box.commit('edit a again', { 'a.txt': 'three\n' })
    const e = box.commit('add e', { 'e.txt': 'e\n' })
    const plan = [
      { sha: d, action: 'reword' as const, message: 'new message for d' },
      { sha: c, action: 'drop' as const },
      { sha: e, action: 'pick' as const }
    ]
    expect(await outcome(rebaseWith(repo, first, [{ sha: b, action: 'pick' }, ...plan]))).toBe('conflict')
    await repo.skipOperation()
    expect(box.subjects()).toEqual(['add e', 'add b', 'first'])
    await repo.undo()
    // As the first step, it would rename the commit that the rebase starts from.
    expect(await outcome(rebaseWith(repo, b, plan))).toBe('conflict')
    await repo.skipOperation()
    expect([box.subjects(), box.git('merge-base', b, 'HEAD')]).toEqual([['add e', 'add b', 'first'], b])
  })

  it('keeps the rest of a group together when its first commit is skipped', async () => {
    const c = box.commit('edit a', { 'a.txt': 'two\n' })
    const d = box.commit('edit a again', { 'a.txt': 'three\n' })
    const e = box.commit('add e', { 'e.txt': 'e\n' })
    const f = box.commit('add f', { 'f.txt': 'f\n' })
    const steps = [
      { sha: d, action: 'pick' as const },
      { sha: e, action: 'squash' as const, message: 'd and e' },
      { sha: f, action: 'pick' as const },
      { sha: c, action: 'drop' as const }
    ]
    expect(await outcome(rebaseWith(repo, first, steps))).toBe('conflict')
    await repo.skipOperation()
    expect(box.subjects()).toEqual(['add f', 'd and e', 'first'])
  })

  it('keeps a new message when the commit squashed into it is skipped', async () => {
    const b = box.commit('add b', { 'b.txt': 'b\n' })
    const c = box.commit('edit a', { 'a.txt': 'two\n' })
    const d = box.commit('edit a again', { 'a.txt': 'three\n' })
    const steps = [
      { sha: b, action: 'reword' as const, message: 'better b' },
      { sha: d, action: 'squash' as const, message: 'b and d' },
      { sha: c, action: 'drop' as const }
    ]
    expect(await outcome(rebaseWith(repo, first, steps))).toBe('conflict')
    await repo.skipOperation()
    expect(box.subjects()).toEqual(['better b', 'first'])
  })

  it('can leave out every commit', async () => {
    const b = box.commit('add b', { 'b.txt': 'b\n' })
    await rebaseWith(repo, first, [{ sha: b, action: 'drop' }])
    expect(box.subjects()).toEqual(['first'])
  })

  it('does not disturb a rebase that is already running', async () => {
    const c = box.commit('edit a', { 'a.txt': 'two\n' })
    const d = box.commit('edit a again', { 'a.txt': 'three\n' })
    const e = box.commit('add e', { 'e.txt': 'e\n' })
    await outcome(rebaseWith(repo, first, [{ sha: d, action: 'pick' }, { sha: e, action: 'reword', message: 'e reworded' }]))
    await expect(rebaseWith(repo, first, [{ sha: c, action: 'pick' }])).rejects.toThrow(/Finish or abort/)
    await repo.resolve('a.txt', { kind: 'content', text: 'x\n' })
    await repo.continueOperation(null)
    expect(box.subjects()[0]).toBe('e reworded')
  })
})

describe('messages with lines that start with #', () => {
  it('survive every kind of rebase step', async () => {
    box.write('b.txt', 'b\n')
    box.git('add', '-A')
    box.git('commit', '-q', '--cleanup=verbatim', '-m', HASHES)
    const b = box.sha('HEAD')
    const c = box.commit('add c', { 'c.txt': 'c\n' })
    const d = box.commit('add d', { 'd.txt': 'd\n' })
    await rebaseWith(repo, first, [{ sha: b, action: 'pick' }, { sha: c, action: 'fixup' }, { sha: d, action: 'pick' }])
    expect(message('HEAD~1')).toBe(HASHES)
    await repo.undo()
    await rebaseWith(repo, first, [{ sha: c, action: 'pick' }, { sha: b, action: 'pick' }, { sha: d, action: 'pick' }])
    expect(message('HEAD~1')).toBe(HASHES)
    await repo.undo()
    await rebaseWith(repo, first, [
      { sha: b, action: 'pick' },
      { sha: c, action: 'reword', message: HASHES },
      { sha: d, action: 'squash', message: `${HASHES}\n\nmore` }
    ])
    expect(message()).toBe(`${HASHES}\n\nmore`)
  })

  it.each(['cherry-pick', 'rebase'])('survive a %s with a conflict', async (kind) => {
    diverge(box)
    box.git('checkout', '-q', 'feature')
    box.git('commit', '-q', '--amend', '--cleanup=verbatim', '-m', HASHES)
    box.git('checkout', '-q', 'main')
    const start = kind === 'rebase' ? repo.rebase('main', 'feature') : repo.cherryPick([box.sha('feature')], true)
    expect(await outcome(start)).toBe('conflict')
    await repo.resolve('a.txt', { kind: 'content', text: 'both\n' })
    await repo.continueOperation(null)
    expect([message(), await operation(repo)]).toEqual([HASHES, null])
  })

  it('are kept in tags', async () => {
    await repo.createTag('v1', 'HEAD', 'Release 1\n\n# Features\n- x\n')
    expect(box.git('tag', '-l', '--format=%(contents)', 'v1')).toContain('# Features')
  })
})

describe('branches', () => {
  it('works on a branch that shares its name with a tag', async () => {
    box.git('tag', 'release')
    box.git('checkout', '-q', '-b', 'release')
    box.commit('new on release', { 'r.txt': 'r\n' })
    expect((await load(repo)).meta.head.branch).toBe('release')
    await repo.checkout('main', 'keep')
    await repo.merge('release', 'main', 'default')
    expect(box.exists('r.txt')).toBe(true)
  })

  it('keeps the staged part when switching with a stash', async () => {
    box.git('branch', 'other')
    box.write('a.txt', 'staged\n')
    box.git('add', 'a.txt')
    box.write('a.txt', 'staged\nunstaged\n')
    await repo.checkout('other', 'stash')
    expect([box.branch(), box.git('show', ':a.txt'), box.read('a.txt'), box.git('stash', 'list')]).toEqual(['other', 'staged', 'staged\nunstaged\n', ''])
  })

  it('pushes to the remote that git would push to', async () => {
    box.addOrigin()
    const fork = join(box.dir, 'fork.git')
    box.git('init', '-q', '--bare', '-b', 'main', fork)
    box.git('remote', 'add', 'fork', fork)
    box.git('config', 'remote.pushDefault', 'fork')
    const mine = box.commit('mine', { 'x.txt': 'x' })
    await repo.push({ branch: 'main' })
    expect([box.gitIn(fork, 'rev-parse', 'main'), box.sha('origin/main')]).toEqual([mine, first])
    box.git('config', 'branch.main.pushRemote', 'origin')
    await repo.push({ branch: 'main' })
    expect(box.sha('origin/main')).toBe(mine)
  })

  it('refuses to amend a commit that is no longer the last one', async () => {
    const seen = box.sha('HEAD')
    const later = box.commit('from a terminal')
    box.write('a.txt', 'more\n')
    box.git('add', '-A')
    await expect(repo.commit({ message: 'amended', amend: seen, noVerify: false })).rejects.toThrow(/newer commit/)
    expect(box.sha('HEAD')).toBe(later)
  })

  it('says when the changes it put aside do not fit any more', async () => {
    diverge(box)
    box.git('checkout', '-q', '-b', 'work', first)
    box.commit('w', { 'w.txt': 'w\n' })
    box.write('a.txt', 'my work\n')
    await expect(repo.rebase('main', 'work')).rejects.toThrow(/stash list/)
    expect(box.subjects('work')).toEqual(['w', 'main change', 'first'])
  })
})
