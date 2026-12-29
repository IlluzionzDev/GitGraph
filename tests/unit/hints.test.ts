import { describe, expect, it } from 'vitest'
import { discardHint, fetchHint, pullHint, pushHint, refHint } from '../../src/renderer/src/lib/hints'
import type { FileChange, RefInfo } from '../../src/shared/types'

const main: RefInfo = { full: 'refs/heads/main', name: 'main', kind: 'local', sha: 'a', upstream: 'origin/main', ahead: 0, behind: 0, date: 0 }
const origin = { name: 'origin', fetchUrl: 'url', pushUrl: 'url' }
const state = (ref: Partial<RefInfo> = {}, head: string | null = 'main', remotes = [origin]) => ({
  head: { sha: 'a', branch: head, detached: head === null },
  refs: [{ ...main, ...ref }],
  remotes
})
const local = { ...main }
delete local.upstream
const unpublished = { ...state(), refs: [local] }

describe('hints', () => {
  it('says what push will do', () => {
    expect(pushHint(state({ ahead: 2 }))).toBe('Uploads 2 commits from main to origin/main.')
    expect(pushHint(state())).toBe('origin/main already has all of your commits.')
    expect(pushHint(state({ ahead: 2, behind: 1 }))).toMatch('has 1 commit that you do not have. Pull first.')
    expect(pushHint(state({ upstreamGone: true }))).toMatch('creates it again')
    expect(pushHint(unpublished)).toMatch('Publishes main')
    expect(pushHint(state({ name: 'topic', ahead: 2, behind: 1 }, 'topic'))).toMatch(/^topic follows origin\/main\. Asks where to push it/)
    expect(pushHint(state({ upstream: 'origin/team/main', ahead: 2 }))).toMatch('Asks where to push it')
    expect(pushHint(state({}, null))).toMatch('Check out a branch')
    expect(pushHint(state({}, 'main', []))).toMatch('no remotes')
    expect(pushHint({ ...state(), head: { sha: null, branch: 'main', detached: false } })).toMatch('first commit')
  })

  it('says what pull will do', () => {
    expect(pullHint(state({ behind: 1 }), 'rebase')).toBe('Brings 1 commit from origin/main into main.')
    expect(pullHint(state({ behind: 1, ahead: 2 }), 'rebase')).toMatch('You have 2 new commits too, so yours go on top.')
    expect(pullHint(state(), 'ff-only')).toMatch('Checks origin/main for new commits')
    expect(pullHint(unpublished, 'merge')).toMatch('does not follow a remote branch')
    expect(pullHint(state({}, null), 'merge')).toMatch('Check out a branch')
  })

  it('mentions background fetching only when it is on', () => {
    expect(fetchHint(state(), 1)).toMatch('every minute.')
    expect(fetchHint(state(), 15)).toMatch('every 15 minutes.')
    expect(fetchHint(state(), 0)).not.toMatch('by itself')
  })

  it('describes branches and discards', () => {
    expect(refHint({ ...main, ahead: 1, behind: 3 }, false)).toMatch('Follows origin/main: 1 to push, 3 to pull.\nDouble-click to check out.')
    expect(refHint(main, true)).toMatch(/^You are on this branch\.\nFollows origin\/main: up to date\./)
    expect(refHint(main, true)).not.toMatch('Double-click')
    const file = (status: FileChange['status']) => ({ path: 'a', status }) as FileChange
    expect(discardHint([file('?')])).toBe('Moves this new file to the trash.')
    expect(discardHint([file('M')])).toMatch('You can undo this.')
    expect(discardHint([file('M'), file('?')])).toMatch('New files go to the trash.')
  })
})
