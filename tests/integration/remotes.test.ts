import { writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { Sandbox, load, outcome } from './helpers'

let box: Sandbox
let repo: Repo

beforeEach(async () => {
  box = new Sandbox()
  box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => box.destroy())

describe('remotes', () => {
  it('pushes, detects divergence, force-pushes with lease and pulls', async () => {
    const origin = box.addOrigin()
    const other = `${box.dir}/other`
    box.gitIn(box.dir, 'clone', '-q', origin, other)
    box.gitIn(other, 'commit', '-q', '--allow-empty', '-m', 'from other')
    box.gitIn(other, 'push', '-q')
    box.commit('local')
    expect(await outcome(repo.push({ branch: 'main' }))).toBe('non-fast-forward')
    await repo.fetch(null)
    const main = (await load(repo)).meta.refs.find((r) => r.name === 'main')!
    expect([main.ahead, main.behind, main.upstream]).toEqual([1, 1, 'origin/main'])
    expect(await outcome(repo.pull('ff-only'))).toBe('non-fast-forward')
    await repo.pull('rebase')
    expect(box.subjects()).toEqual(['local', 'from other', 'first'])
    await repo.push({ branch: 'main' })
    // Git compares reflog times to allow this, so it has to happen on the real clock, not the sandbox's.
    await repo.commit({ message: 'rewritten', amend: box.sha('HEAD'), noVerify: false })
    await repo.push({ branch: 'main', force: true })
    expect(box.gitIn(origin, 'log', '-1', '--format=%s', 'main')).toBe('rewritten')
  })

  it('does not hold up a commit while fetching in the background', async () => {
    const origin = box.addOrigin()
    const other = `${box.dir}/other`
    box.gitIn(box.dir, 'clone', '-q', origin, other)
    box.gitIn(other, 'commit', '-q', '--allow-empty', '-m', 'from other')
    box.gitIn(other, 'push', '-q')
    // A server that does not answer until the file exists.
    const answer = `${box.dir}/answer`
    box.git('config', 'remote.origin.uploadpack', `while [ ! -e '${answer}' ]; do sleep 0.1; done; git upload-pack`)
    let finished = false
    const fetching = repo.fetchInBackground().then(() => (finished = true))
    box.write('a.txt', 'two\n')
    await repo.stageAll()
    await repo.commit({ message: 'meanwhile', amend: null, noVerify: false })
    expect(box.subjects()).toEqual(['meanwhile', 'first'])
    expect(finished).toBe(false)
    writeFileSync(answer, '')
    await fetching
    expect(box.subjects('origin/main')).toEqual(['from other', 'first'])
    expect(box.exists('.git/FETCH_HEAD')).toBe(false)
  })

  it('does not force-push over commits that only a background fetch has seen', async () => {
    const origin = box.addOrigin()
    const other = `${box.dir}/other`
    box.gitIn(box.dir, 'clone', '-q', origin, other)
    box.gitIn(other, 'commit', '-q', '--allow-empty', '-m', 'from other')
    box.gitIn(other, 'push', '-q')
    await repo.commit({ message: 'rewritten', amend: box.sha('HEAD'), noVerify: false })
    await repo.fetchInBackground()
    expect(box.subjects('origin/main')).toEqual(['from other', 'first'])
    await expect(repo.push({ branch: 'main', force: true })).rejects.toThrow('Pull them first')
    expect(box.gitIn(origin, 'log', '-1', '--format=%s', 'main')).toBe('from other')
    await repo.reset('origin/main', 'hard')
    await repo.commit({ message: 'agreed rewrite', amend: box.sha('HEAD'), noVerify: false })
    await repo.push({ branch: 'main', force: true })
    expect(box.gitIn(origin, 'log', '-1', '--format=%s', 'main')).toBe('agreed rewrite')
  })

  describe('of a branch that follows one with another name', () => {
    let origin: string
    let base: string
    let head: string
    const there = (name: string): string => box.gitIn(origin, 'for-each-ref', '--format=%(objectname)', `refs/heads/${name}`)
    beforeEach(() => {
      origin = box.addOrigin()
      base = box.sha('main')
      box.git('checkout', '-q', '-b', 'feature', 'origin/main')
      head = box.commit('work', { 'b.txt': 'b\n' })
      expect(box.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main')
    })

    it('does not push there without being told to, also not by force', async () => {
      expect(await outcome(repo.push({ branch: 'feature' }))).toBe('other-name')
      expect(await outcome(repo.push({ branch: 'feature', force: true }))).toBe('other-name')
      // Agreed to another place than the one it follows by now.
      expect(await outcome(repo.push({ branch: 'feature', allow: { upstream: 'origin/dev', always: true } }))).toBe('other-name')
      expect([there('main'), there('feature')]).toEqual([base, ''])
    })

    it('pushes there when told to, and remembers that only when asked', async () => {
      await repo.push({ branch: 'feature', allow: { upstream: 'origin/main', always: false } })
      expect(there('main')).toBe(head)
      head = box.commit('more')
      expect(await outcome(repo.push({ branch: 'feature' }))).toBe('other-name')
      await repo.push({ branch: 'feature', allow: { upstream: 'origin/main', always: true } })
      head = box.commit('even more')
      await repo.push({ branch: 'feature' })
      expect([there('main'), there('feature')]).toEqual([head, ''])
      // That was about main, and says nothing about the next one it follows.
      box.git('push', '-q', 'origin', 'main:dev')
      box.git('branch', '-q', '-u', 'origin/dev')
      expect(await outcome(repo.push({ branch: 'feature' }))).toBe('other-name')
    })

    it('goes on pushing to the name it was published under', async () => {
      await repo.push({ branch: 'feature', publish: { remote: 'origin', name: 'team/feature' } })
      head = box.commit('more')
      await repo.push({ branch: 'feature' })
      expect([there('main'), there('team/feature')]).toEqual([base, head])
    })

    it('pushes there when git is set up to, or under its own name to a fork', async () => {
      const fork = `${box.dir}/fork.git`
      box.git('init', '-q', '--bare', fork)
      box.git('remote', 'add', 'fork', fork)
      box.git('config', 'branch.feature.pushRemote', 'fork')
      await repo.push({ branch: 'feature' })
      expect([box.gitIn(fork, 'rev-parse', 'feature'), there('main')]).toEqual([head, base])
      box.git('config', '--unset', 'branch.feature.pushRemote')
      box.git('config', 'push.default', 'upstream')
      await repo.push({ branch: 'feature' })
      expect(there('main')).toBe(head)
    })

    it('has nowhere to push the commits of a pull request to', async () => {
      box.git('config', 'branch.feature.merge', 'refs/pull/7/head')
      expect(await outcome(repo.push({ branch: 'feature' }))).toBe('no-upstream')
    })
  })

  it('asks for an upstream, fast-forwards, and manages remotes and tags', async () => {
    expect(await outcome(repo.push({ branch: 'main' }))).toBe('no-upstream')
    const origin = box.addOrigin()
    await repo.createTag('v1', 'HEAD', 'notes')
    await repo.pushTag('origin', 'v1')
    expect(box.gitIn(origin, 'tag')).toBe('v1')
    await repo.deleteRemoteTag('origin', 'v1')
    expect(box.gitIn(origin, 'tag')).toBe('')
    box.git('branch', 'behind')
    box.commit('ahead')
    await repo.fastForward('behind', 'main')
    expect(box.sha('behind')).toBe(box.sha('main'))
    await repo.editRemote('origin', 'upstream', origin)
    expect((await load(repo)).meta.remotes).toEqual([{ name: 'upstream', fetchUrl: origin, pushUrl: origin }])
  })
})
