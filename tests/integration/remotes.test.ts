import { writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { QUERY, Sandbox, outcome } from './helpers'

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
    const main = (await repo.snapshot(QUERY, null)).meta.refs.find((r) => r.name === 'main')!
    expect([main.ahead, main.behind, main.upstream]).toEqual([1, 1, 'origin/main'])
    expect(await outcome(repo.pull('ff-only'))).toBe('non-fast-forward')
    await repo.pull('rebase')
    expect(box.subjects()).toEqual(['local', 'from other', 'first'])
    await repo.push({ branch: 'main' })
    // Git compares reflog times to allow this, so it has to happen on the real clock, not the sandbox's.
    await repo.commit({ message: 'rewritten', amend: true, noVerify: false })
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
    await repo.commit({ message: 'meanwhile', amend: false, noVerify: false })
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
    await repo.commit({ message: 'rewritten', amend: true, noVerify: false })
    await repo.fetchInBackground()
    expect(box.subjects('origin/main')).toEqual(['from other', 'first'])
    await expect(repo.push({ branch: 'main', force: true })).rejects.toThrow('Pull them first')
    expect(box.gitIn(origin, 'log', '-1', '--format=%s', 'main')).toBe('from other')
    await repo.reset('origin/main', 'hard')
    await repo.commit({ message: 'agreed rewrite', amend: true, noVerify: false })
    await repo.push({ branch: 'main', force: true })
    expect(box.gitIn(origin, 'log', '-1', '--format=%s', 'main')).toBe('agreed rewrite')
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
    expect((await repo.snapshot(QUERY, null)).meta.remotes).toEqual([{ name: 'upstream', fetchUrl: origin, pushUrl: origin }])
  })
})
