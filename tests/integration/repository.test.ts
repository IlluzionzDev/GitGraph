import { mkdirSync, writeFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveRepo } from '../../src/main/git/paths'
import { Repo } from '../../src/main/git/repo'
import { Sandbox, diverge, load, operation } from './helpers'

let box: Sandbox
let repo: Repo
let first: string

beforeEach(async () => {
  box = new Sandbox()
  first = box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('settings and files', () => {
  it('reads and writes the identity for one repository', async () => {
    expect(await repo.identity()).toEqual({ name: '', email: '' })
    await repo.setIdentity({ name: 'Mia Chen', email: 'mia@example.com' }, 'local')
    expect(await repo.identity()).toEqual({ name: 'Mia Chen', email: 'mia@example.com' })
    expect(box.git('config', '--local', 'user.name')).toBe('Mia Chen')
  })

  it('adds to .gitignore without joining onto an unfinished last line', async () => {
    box.write('.gitignore', 'dist')
    await repo.ignore('*.log')
    expect(box.read('.gitignore')).toBe('dist\n*.log\n')
  })

  it('restores a file from an older commit, and undoes it', async () => {
    box.commit('second', { 'a.txt': 'two\n' })
    await repo.restoreFile(first, 'a.txt')
    expect(box.read('a.txt')).toBe('one\n')
    await repo.undo()
    expect(box.read('a.txt')).toBe('two\n')
  })

  it('lists what differs between two commits, and reads the last message', async () => {
    const second = box.commit('second\n\nWith a body', { 'b.txt': 'b\n', 'a.txt': 'two\n' })
    expect((await repo.rangeFiles(first, second)).map((f) => `${f.status} ${f.path}`)).toEqual(['M a.txt', 'A b.txt'])
    expect(await repo.headMessage()).toBe('second\n\nWith a body')
  })
})

describe('checkouts, tags and operations', () => {
  it('checks out a commit without a branch, and comes back with undo', async () => {
    box.commit('second')
    await repo.checkoutCommit(first, 'keep')
    expect((await load(repo)).meta.head).toMatchObject({ sha: first, branch: null })
    await repo.undo()
    expect(box.git('branch', '--show-current')).toBe('main')
  })

  it('deletes a tag and undoes it, keeping its message', async () => {
    await repo.createTag('v1', first, 'Release one')
    const tag = box.sha('v1')
    await repo.deleteTag('v1')
    expect(box.git('tag')).toBe('')
    await repo.undo()
    expect(box.sha('v1')).toBe(tag)
    expect(box.git('cat-file', '-p', 'v1')).toContain('Release one')
  })

  it('skips a conflicting commit in a rebase, but never skips a merge', async () => {
    diverge(box)
    await expect(repo.merge('feature', 'main', 'default')).rejects.toThrow()
    await expect(repo.skipOperation()).rejects.toThrow('cannot be skipped')
    await repo.abortOperation()
    await expect(repo.rebase('feature', 'main')).rejects.toThrow()
    expect((await operation(repo))?.kind).toBe('rebase')
    await repo.skipOperation()
    expect(await operation(repo)).toBeNull()
    expect(box.subjects()).toEqual(['feature change', 'first'])
  })
})

describe('remotes and submodules', () => {
  it('adds and removes a remote', async () => {
    await repo.addRemote('backup', '/tmp/nowhere.git')
    expect(box.git('remote', 'get-url', 'backup')).toBe('/tmp/nowhere.git')
    await repo.removeRemote('backup')
    expect(box.git('remote')).toBe('')
  })

  it('tracks, checks out and deletes remote branches', async () => {
    box.addOrigin()
    box.git('push', '-q', 'origin', 'main:refs/heads/team/work')
    box.git('fetch', '-q')
    await repo.checkoutRemote('origin/team/work', 'team/work', 'keep')
    expect(box.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/team/work')
    await repo.setUpstream('team/work', null)
    expect(() => box.git('rev-parse', '@{upstream}')).toThrow()
    await repo.setUpstream('team/work', 'origin/main')
    expect(box.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main')
    await repo.deleteRemoteBranch('origin', 'team/work')
    expect(box.git('ls-remote', '--heads', 'origin')).not.toContain('team/work')
  })

  it('lists the worktrees of a submodule by their folders', async () => {
    const library = join(box.dir, 'library')
    box.git('clone', '-q', box.root, library)
    box.git('submodule', '--quiet', 'add', library, 'vendor/lib')
    const inner = join(box.root, 'vendor/lib')
    const linked = join(box.dir, 'linked')
    box.gitIn(inner, 'worktree', 'add', '-q', '-b', 'topic', linked)
    const submodule = new Repo(await resolveRepo(inner), { trash: async () => {}, progress: () => {} })
    const { meta } = await load(submodule)
    expect(meta.worktrees.map((tree) => [normalize(tree.path), tree.isMain, tree.isCurrent])).toEqual([[inner, true, true], [linked, false, false]])
  })

  it('fetches the contents of a submodule', async () => {
    const library = join(box.root, '..', 'library')
    mkdirSync(library)
    box.gitIn(library, 'init', '-q', '-b', 'main')
    writeFileSync(join(library, 'lib.txt'), 'library\n')
    box.gitIn(library, 'add', '-A')
    box.gitIn(library, 'commit', '-q', '-m', 'library')
    box.git('submodule', '--quiet', 'add', library, 'vendor/lib')
    box.commit('add submodule')
    box.git('submodule', '--quiet', 'deinit', '-f', 'vendor/lib')
    expect(box.exists('vendor/lib/lib.txt')).toBe(false)
    await repo.updateSubmodule('vendor/lib')
    expect(box.read('vendor/lib/lib.txt')).toBe('library\n')
  })
})
