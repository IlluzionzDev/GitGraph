import { chmodSync, mkdirSync, readFileSync, readlinkSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { buildPatch, hunkKeys, lineKey, parseDiff, type FileDiff } from '../../src/shared/diff'
import type { DiffSource } from '../../src/shared/types'
import { DIFF, Sandbox, WINDOWS, lines, load, nextUndo, outcome, statusOf } from './helpers'

let box: Sandbox
let repo: Repo
let first: string
beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

const latin = (text: string): Buffer => Buffer.from(text, 'latin1')
const bytes = (path: string): Buffer => readFileSync(join(box.root, path))
const read = async (source: DiffSource): Promise<FileDiff> => parseDiff((await repo.diff(source, DIFF)).patch)
const at = (diff: FileDiff, kind: string, text: string): Set<`${number}:${number}`> =>
  new Set([lineKey(0, diff.hunks[0]!.lines.findIndex((line) => line.kind === kind && line.text === text))])

describe('staging single lines', () => {
  it('keeps lines apart when the file had no line break at its end', async () => {
    box.commit('n', { 'n.txt': 'a' })
    box.write('n.txt', 'a\nb')
    const diff = await read({ kind: 'unstaged', path: 'n.txt' })
    await repo.applyPatch(buildPatch(diff, 'n.txt', at(diff, 'add', 'b'), false)!, 'stage', 'n.txt')
    expect(box.git('show', ':n.txt')).toBe('a\nb')
  })

  it('does the same when discarding', async () => {
    box.commit('n', { 'n.txt': 'a\nb' })
    box.write('n.txt', 'a\nB\nc')
    const diff = await read({ kind: 'unstaged', path: 'n.txt' })
    await repo.applyPatch(buildPatch(diff, 'n.txt', at(diff, 'del', 'b'), true)!, 'discard', 'n.txt')
    expect(box.read('n.txt').split('\n').toSorted()).toEqual(['B', 'a', 'b', 'c'])
  })

  it('handles parts of a deleted file', async () => {
    box.commit('d', { 'd.txt': '1\n2\n3\n' })
    box.git('rm', '-q', 'd.txt')
    const staged = await read({ kind: 'staged', path: 'd.txt' })
    await repo.applyPatch(buildPatch(staged, 'd.txt', at(staged, 'del', '1'), true)!, 'unstage', 'd.txt')
    expect(box.git('show', ':d.txt')).toBe('1')
    box.git('reset', '-q')
    const diff = await read({ kind: 'unstaged', path: 'd.txt' })
    await repo.applyPatch(buildPatch(diff, 'd.txt', at(diff, 'del', '2'), true)!, 'discard', 'd.txt')
    expect(box.read('d.txt')).toBe('2\n')
    unlinkSync(join(box.root, 'd.txt'))
    await repo.applyPatch(buildPatch(diff, 'd.txt', at(diff, 'del', '2'), false)!, 'stage', 'd.txt')
    expect(box.git('show', ':d.txt')).toBe('1\n3')
  })

  it('refuses text that is not UTF-8 instead of damaging it', async () => {
    box.commit('m', { 'm.txt': lines(1, 10) })
    box.write('m.txt', Buffer.concat([Buffer.from(lines(1, 10)), latin('naïve\n')]))
    const diff = await read({ kind: 'unstaged', path: 'm.txt' })
    await expect(repo.applyPatch(buildPatch(diff, 'm.txt', hunkKeys(diff, 0), false)!, 'stage', 'm.txt')).rejects.toThrow(/UTF-8/)
    expect((await statusOf(repo)).staged).toEqual([])
  })

  it('allows the character that stands for unreadable text when the file really has it', async () => {
    box.write('a.txt', 'one\n\uFFFD\n')
    const diff = await read({ kind: 'unstaged', path: 'a.txt' })
    await repo.applyPatch(buildPatch(diff, 'a.txt', hunkKeys(diff, 0), false)!, 'stage', 'a.txt')
    expect(box.git('show', ':a.txt')).toBe('one\n\uFFFD')
  })
})

describe('discarding', () => {
  const ODD = ['-dash', 'é ü.txt', '..dots', 'run.sh', '[id].txt']
  if (!WINDOWS) ODD.push('new\nline.txt', '"q".txt', 'Icon\r', '*.txt', ':x')

  it('can be undone for every kind of name', async () => {
    for (const name of ODD) box.write(name, 'before\n')
    chmodSync(join(box.root, 'run.sh'), 0o755)
    box.commit('odd names')
    for (const name of ODD) box.write(name, 'edited\n')
    await repo.discard(ODD, [])
    expect(ODD.map((name) => box.read(name))).toEqual(ODD.map(() => 'before\n'))
    await repo.undo()
    expect(ODD.map((name) => box.read(name))).toEqual(ODD.map(() => 'edited\n'))
    if (!WINDOWS) expect(statSync(join(box.root, 'run.sh')).mode & 0o100).toBeTruthy()
  })

  // Git for Windows writes links as plain files.
  it.skipIf(WINDOWS)('can be undone for a symbolic link', async () => {
    const link = join(box.root, 'link')
    symlinkSync('a.txt', link)
    box.commit('link')
    unlinkSync(link)
    symlinkSync('elsewhere', link)
    await repo.discard(['link'], [])
    expect(readlinkSync(link)).toBe('a.txt')
    await repo.undo()
    expect(readlinkSync(link)).toBe('elsewhere')
  })

  it.skipIf(WINDOWS)('records what changed when it fails half way', async () => {
    box.commit('two', { 'x/b.txt': 'b\n' })
    box.write('a.txt', 'a work\n')
    box.write('x/b.txt', 'b work\n')
    chmodSync(join(box.root, 'x'), 0o555)
    expect(await outcome(repo.discard(['a.txt', 'x/b.txt'], []))).not.toBe('ok')
    chmodSync(join(box.root, 'x'), 0o755)
    if (box.read('a.txt') === 'a work\n') return
    await repo.undo()
    expect([box.read('a.txt'), box.read('x/b.txt')]).toEqual(['a work\n', 'b work\n'])
  })

  it('refuses a submodule instead of reporting success', async () => {
    const lib = join(box.dir, 'lib')
    mkdirSync(lib)
    box.gitIn(lib, 'init', '-q', '-b', 'main')
    box.gitIn(lib, 'commit', '-q', '--allow-empty', '-m', 'l')
    box.git('submodule', '--quiet', 'add', lib, 'sub')
    box.commit('sub')
    box.gitIn(join(box.root, 'sub'), 'commit', '-q', '--allow-empty', '-m', 'moved')
    await expect(repo.discard(['sub'], [])).rejects.toThrow(/submodule/)
    expect(await nextUndo(repo)).toBeUndefined()
  })
})

describe('patches', () => {
  const roundTrip = async (sha: string): Promise<void> => {
    const file = join(box.dir, `${sha}.patch`)
    writeFileSync(file, await repo.exportPatch(sha))
    box.git('reset', '-q', '--hard', `${sha}~1`)
    await repo.applyPatchFile(file)
  }

  it('keep other encodings and Windows line endings', async () => {
    box.write('l.txt', latin('café\n'))
    await roundTrip(box.commit('latin'))
    expect(bytes('l.txt').equals(latin('café\n'))).toBe(true)
    box.commit('base', { 'c.txt': 'a\r\nb\r\n' })
    await roundTrip(box.commit('change', { 'c.txt': 'a\r\nB\r\n' }))
    expect(box.read('c.txt')).toBe('a\r\nB\r\n')
    await roundTrip(box.commit('new file', { 'n.txt': 'x\r\ny\r\n' }))
    expect(box.read('n.txt')).toBe('x\r\ny\r\n')
  })

  it('refuses to export a merge', async () => {
    box.git('checkout', '-q', '-b', 'f')
    box.commit('on f', { 'f.txt': 'f\n' })
    box.git('checkout', '-q', 'main')
    box.git('merge', '-q', '--no-ff', '-m', 'the merge', 'f')
    await expect(repo.exportPatch(box.sha('HEAD'))).rejects.toThrow(/merge has no patch/)
  })
})

describe('finding files', () => {
  it('reads the history of oddly named files', async () => {
    const [before, after, other] = WINDOWS ? ["we'ird é.txt", 'new [name].txt', 'here.txt'] : ['we"ird.txt', 'new\tname.txt', 'tab\there.txt']
    box.commit('odd', { [before]: lines(1, 9), [other]: 'x\n' })
    box.git('mv', before, after)
    box.commit('rename')
    const history = await repo.fileHistory(after, null)
    expect(history.map(({ commit, status, path, oldPath }) => [commit.subject, status, path, oldPath])).toEqual([
      ['rename', 'R', after, before],
      ['odd', 'A', before, undefined]
    ])
  })

  it('takes brackets literally, and stars as patterns', async () => {
    const odd = box.commit('route', { 'app/[id]/page.tsx': 'x\n' })
    expect(await repo.search('file: [id]/page.tsx')).toEqual([odd])
    expect(await repo.search('file: app/*.TSX')).toEqual([odd])
    expect(await repo.search('file: a.txt')).toEqual([first])
  })

  it('finds stashes by their message, but not the commits that hold them', async () => {
    box.write('a.txt', 'wip\n')
    box.write('new.txt', 'n\n')
    await repo.stashPush({ message: 'half a feature', untracked: true, keepIndex: false })
    await load(repo)
    expect(await repo.search('half a feature')).toEqual([box.sha('stash@{0}')])
    expect(await repo.search('index on main')).toEqual([])
    expect(await repo.search('untracked files on')).toEqual([])
  })

  it('restores an untracked file from a stash', async () => {
    box.write('new.txt', 'n\n')
    await repo.stashPush({ message: 's', untracked: true, keepIndex: false })
    await load(repo)
    const { files } = await repo.commitDetails(box.sha('stash@{0}'))
    await repo.restoreFile(files[0]!.stashTree!, 'new.txt')
    expect(box.read('new.txt')).toBe('n\n')
  })
})
