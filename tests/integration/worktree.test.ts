import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { buildPatch, hunkKeys, lineKey, parseDiff } from '../../src/shared/diff'
import { DIFF, QUERY, Sandbox, lines } from './helpers'

let box: Sandbox
let repo: Repo

beforeEach(async () => {
  box = new Sandbox()
  box.commit('first', { 'a.txt': lines(1, 20), 'my file.txt': 'one\ntwo\nthree\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('status and staging', () => {
  it('reports staged, unstaged, untracked and renamed files', async () => {
    box.git('mv', 'my file.txt', 'renamed file.txt')
    box.write('a.txt', 'changed\n')
    box.write('dir/new é.txt', 'new\n')
    const status = await repo.status()
    expect(status.staged).toEqual([{ path: 'renamed file.txt', oldPath: 'my file.txt', status: 'R' }])
    expect(status.unstaged).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'dir/new é.txt', status: '?' }
    ])
  })

  it('stages and unstages literal paths, including deletions', async () => {
    // As a pattern, this would match a.txt as well.
    box.write('[a].txt', 'brackets\n')
    box.write('a.txt', 'changed\n')
    await repo.stage(['[a].txt'])
    expect((await repo.status()).staged.map((f) => f.path)).toEqual(['[a].txt'])
    await repo.unstage(['[a].txt'])
    expect((await repo.status()).staged).toEqual([])
    box.git('rm', '-q', '--cached', 'my file.txt')
    await repo.stageAll()
    await repo.unstageAll()
    expect((await repo.status()).staged).toEqual([])
  })

  it('works before the first commit', async () => {
    const empty = new Sandbox()
    try {
      const fresh = await empty.open()
      empty.write('x.txt', 'x\n')
      await fresh.stage(['x.txt'])
      expect((await fresh.status()).staged).toHaveLength(1)
      await fresh.unstage(['x.txt'])
      expect((await fresh.status()).staged).toHaveLength(0)
      await fresh.stageAll()
      await fresh.commit({ message: 'root', amend: false, noVerify: false })
      const snapshot = await fresh.snapshot(QUERY, null)
      expect(snapshot.commits).toHaveLength(1)
      await fresh.undo()
      expect((await fresh.snapshot(QUERY, null)).meta.head.sha).toBeNull()
      expect((await fresh.status()).staged).toHaveLength(1)
    } finally {
      empty.destroy()
    }
  })
})

describe('partial staging', () => {
  const edit = (): void => box.write('a.txt', lines(1, 20).replace('line 2\n', 'LINE 2\nextra\n').replace('line 18\n', ''))

  it('stages one hunk and leaves the other', async () => {
    edit()
    const diff = parseDiff((await repo.diff({ kind: 'unstaged', path: 'a.txt' }, DIFF)).patch)
    expect(diff.hunks).toHaveLength(2)
    await repo.applyPatch(buildPatch(diff, 'a.txt', hunkKeys(diff, 1), false)!, 'stage', 'a.txt')
    expect(box.git('show', ':a.txt')).toBe(lines(1, 20).replace('line 18\n', '').trimEnd())
  })

  it('stages, unstages and discards single lines', async () => {
    edit()
    let diff = parseDiff((await repo.diff({ kind: 'unstaged', path: 'a.txt' }, DIFF)).patch)
    const extra = diff.hunks[0]!.lines.findIndex((l) => l.text === 'extra')
    await repo.applyPatch(buildPatch(diff, 'a.txt', new Set([lineKey(0, extra)]), false)!, 'stage', 'a.txt')
    expect(box.git('show', ':a.txt')).toBe(lines(1, 20).replace('line 2\n', 'line 2\nextra\n').trimEnd())

    diff = parseDiff((await repo.diff({ kind: 'staged', path: 'a.txt' }, DIFF)).patch)
    await repo.applyPatch(buildPatch(diff, 'a.txt', hunkKeys(diff, 0), true)!, 'unstage', 'a.txt')
    expect(box.git('diff', '--cached')).toBe('')

    diff = parseDiff((await repo.diff({ kind: 'unstaged', path: 'a.txt' }, DIFF)).patch)
    await repo.applyPatch(buildPatch(diff, 'a.txt', new Set([lineKey(0, extra)]), true)!, 'discard', 'a.txt')
    expect(box.read('a.txt')).not.toContain('extra')
    expect(box.read('a.txt')).toContain('LINE 2')
    await repo.undo()
    expect(box.read('a.txt')).toContain('extra')
  })

  it('stages part of an untracked file, and unstages part of a new one', async () => {
    box.write('new file.txt', 'a\nb\nc\n')
    const source = { kind: 'unstaged', path: 'new file.txt', untracked: true } as const
    const diff = parseDiff((await repo.diff(source, DIFF)).patch)
    await repo.applyPatch(buildPatch(diff, 'new file.txt', new Set([lineKey(0, 0), lineKey(0, 2)]), false)!, 'stage', 'new file.txt')
    expect(box.git('show', ':new file.txt')).toBe('a\nc')

    const staged = parseDiff((await repo.diff({ kind: 'staged', path: 'new file.txt' }, DIFF)).patch)
    await repo.applyPatch(buildPatch(staged, 'new file.txt', new Set([lineKey(0, 0)]), true)!, 'unstage', 'new file.txt')
    expect(box.git('show', ':new file.txt')).toBe('c')
  })

  it('handles files without a final newline, and CRLF files', async () => {
    box.commit('endings', { 'n.txt': 'a\nb', 'crlf.txt': 'a\r\nb\r\n' })
    box.write('n.txt', 'a\nB')
    box.write('crlf.txt', 'a\r\nB\r\n')
    for (const path of ['n.txt', 'crlf.txt']) {
      const diff = parseDiff((await repo.diff({ kind: 'unstaged', path }, DIFF)).patch)
      await repo.applyPatch(buildPatch(diff, path, hunkKeys(diff, 0), false)!, 'stage', path)
    }
    expect((await repo.status()).unstaged).toEqual([])
  })
})

describe('discard', () => {
  it('restores tracked files, trashes untracked ones, and can be undone', async () => {
    box.write('a.txt', 'changed\n')
    box.write('junk.txt', 'junk\n')
    await repo.discard(['a.txt'], ['junk.txt'])
    expect(box.read('a.txt')).toBe(lines(1, 20))
    expect(box.trashed).toHaveLength(1)
    await repo.undo()
    expect(box.read('a.txt')).toBe('changed\n')
    await repo.redo()
    expect(box.read('a.txt')).toBe(lines(1, 20))
  })

  it('refuses to undo over newer edits', async () => {
    box.write('a.txt', 'changed\n')
    await repo.discard(['a.txt'], [])
    box.write('a.txt', 'newer\n')
    await expect(repo.undo()).rejects.toThrow(/have changed since/)
    expect(box.read('a.txt')).toBe('newer\n')
  })

  it('rejects paths outside the repository', async () => {
    await expect(repo.discard([], ['../outside.txt'])).rejects.toThrow(/outside the repository/)
  })
})

describe('stash', () => {
  it('stashes with untracked files and restores the staged state', async () => {
    box.write('a.txt', 'staged\n')
    box.git('add', 'a.txt')
    box.write('new.txt', 'new\n')
    await repo.stashPush({ message: 'work', untracked: true, keepIndex: false })
    let snapshot = await repo.snapshot(QUERY, null)
    expect(snapshot.meta.stashes).toHaveLength(1)
    expect(snapshot.status).toEqual({ staged: [], unstaged: [], conflicts: [] })
    const entry = snapshot.commits!.find((c) => c.stash === 0)!
    expect(entry.parents).toEqual([box.sha('HEAD')])
    expect(snapshot.commits).toHaveLength(2)
    const details = await repo.commitDetails(entry.sha)
    expect(details.files.map((f) => f.path)).toEqual(['a.txt', 'new.txt'])

    await repo.stashApply(entry.sha, true)
    snapshot = await repo.snapshot(QUERY, null)
    expect(snapshot.meta.stashes).toHaveLength(0)
    expect(snapshot.status.staged.map((f) => f.path)).toEqual(['a.txt'])
    expect(snapshot.status.unstaged.map((f) => f.path)).toEqual(['new.txt'])
  })

  it('undoes a stash and a dropped stash', async () => {
    box.write('a.txt', 'changed\n')
    await repo.stashPush({ message: '', untracked: false, keepIndex: false })
    expect(box.read('a.txt')).toBe(lines(1, 20))
    await repo.undo()
    expect(box.read('a.txt')).toBe('changed\n')
    await repo.redo()
    const sha = box.sha('stash@{0}')
    await repo.stashDrop(sha)
    expect(box.git('stash', 'list')).toBe('')
    await repo.undo()
    expect(box.sha('stash@{0}')).toBe(sha)
  })

  it('forgets how to undo a stash once it has been popped', async () => {
    box.write('a.txt', 'changed\n')
    await repo.stashPush({ message: '', untracked: false, keepIndex: false })
    await repo.stashApply(box.sha('stash@{0}'), true)
    expect((await repo.snapshot(QUERY, null)).meta.undo).toBeNull()
  })

  it('says so when there is nothing to stash', async () => {
    await expect(repo.stashPush({ message: '', untracked: true, keepIndex: false })).rejects.toThrow(/no changes/)
  })
})
