import { describe, expect, it } from 'vitest'
import { basesOf, headOf, headsOf, suggestBody, suggestTitle, usualTemplate } from '../../src/renderer/src/lib/newPull'
import type { Project, PullCommit, PullForm } from '../../src/shared/provider'
import type { RefInfo } from '../../src/shared/types'

const project = (slug: string, remote: string): Project => ({ provider: 'github', slug, remote, url: `https://github.com/${slug}` })
const ACME = project('acme/app', 'origin')
/** Someone who works on a fork: origin is their own, and upstream is where changes go in the end. */
const FORK = project('alex/app', 'origin')
const UPSTREAM = project('acme/app', 'upstream')

const local = (name: string, sha: string, more: Partial<RefInfo> = {}): RefInfo => ({ full: `refs/heads/${name}`, name, kind: 'local', sha, ahead: 0, behind: 0, date: 0, ...more })
const remote = (name: string, sha: string): RefInfo => ({ full: `refs/remotes/${name}`, name, kind: 'remote', remote: name.split('/')[0]!, sha, ahead: 0, behind: 0, date: 0 })
const FORM: PullForm = { defaultBranch: 'main', templates: [], parent: null }

describe('where a branch goes', () => {
  it('is under its own name, also when it follows the branch it was started from', () => {
    // What `git checkout -b feature origin/main` leaves behind.
    const feature = local('feature', 'b', { upstream: 'origin/main', ahead: 2 })
    const head = headOf(feature, [local('main', 'a'), feature, remote('origin/main', 'a')], [ACME], ACME, null)
    expect(head).toEqual({ project: ACME, branch: 'feature', published: null, sha: 'b', push: 'feature' })
  })

  it('needs a push only when there is something to push', () => {
    const at = (sha: string, more: Partial<RefInfo> = {}) => {
      const feature = local('feature', sha, { upstream: 'origin/feature', ...more })
      return headOf(feature, [feature, remote('origin/feature', 'b')], [ACME], ACME, null)!
    }
    expect(at('b')).toMatchObject({ push: null, sha: 'b' })
    expect(at('c', { ahead: 1 })).toMatchObject({ push: 'feature', sha: 'c' })
    // Someone else added commits, which are part of it.
    expect(at('a', { behind: 1 })).toMatchObject({ push: null, sha: 'b' })
    expect(at('c', { ahead: 1, behind: 1 })).toMatchObject({ push: 'feature', sha: 'c' })
  })

  it('is the fork, unless someone chooses otherwise', () => {
    const feature = local('feature', 'b')
    const refs = [feature, remote('origin/main', 'a'), remote('upstream/main', 'a')]
    const projects = [UPSTREAM, FORK]
    expect(headOf(feature, refs, projects, UPSTREAM, null)).toMatchObject({ project: FORK, push: 'feature' })
    expect(headOf(feature, refs, projects, UPSTREAM, 'upstream')).toMatchObject({ project: UPSTREAM, push: 'feature' })
    // It is where it was pushed to before, whatever is usual.
    expect(headOf(feature, [...refs, remote('upstream/feature', 'b')], projects, UPSTREAM, null)).toMatchObject({ project: UPSTREAM, push: null })
  })

  it('leaves out remotes that are not on GitHub', () => {
    const feature = local('feature', 'b', { upstream: 'backup/feature' })
    const refs = [feature, remote('backup/feature', 'b'), remote('hub/main', 'a')]
    const hub = project('acme/app', 'hub')
    expect(headOf(feature, refs, [hub], hub, null)).toMatchObject({ project: hub, published: null, push: 'feature' })
    expect(headOf(refs[1]!, refs, [hub], hub, null)).toBeNull()
  })

  it('takes a branch that is only on a remote as it is', () => {
    const theirs = remote('origin/team/theirs', 'c')
    expect(headOf(theirs, [theirs], [ACME], ACME, null)).toEqual({ project: ACME, branch: 'team/theirs', published: theirs, sha: 'c', push: null })
  })
})

describe('the branches to choose from', () => {
  const refs = [local('main', 'a'), local('feature', 'b'), remote('origin/main', 'a'), remote('origin/theirs', 'c'), remote('upstream/main', 'a'), remote('upstream/next', 'd'), remote('backup/old', 'e')]

  it('go into those of the project, starting with its default', () => {
    expect(basesOf(refs, UPSTREAM, { ...FORM, defaultBranch: 'next' })).toMatchObject({ bases: [{ name: 'upstream/main' }, { name: 'upstream/next' }], base: { name: 'upstream/next' } })
    expect(basesOf(refs, UPSTREAM, { ...FORM, defaultBranch: 'not-fetched' }).base).toMatchObject({ name: 'upstream/main' })
    expect(basesOf([], UPSTREAM, FORM)).toEqual({ bases: [], base: null })
  })

  it('come from here, or from a remote when they are not here', () => {
    const { local: here, remote: there } = headsOf(refs, [UPSTREAM, FORK])
    expect([here, there].map((list) => list.map(({ name }) => name))).toEqual([['main', 'feature'], ['origin/theirs', 'upstream/next']])
  })
})

describe('what is suggested', () => {
  const commit = (subject: string): PullCommit => ({ sha: 'a', subject, author: 'Alex', avatar: null, at: 0, checks: null })
  const of = (branch: string, ...subjects: string[]) => suggestTitle(branch, { commits: subjects.map(commit), total: subjects.length })

  it('is the title of the only commit, or the name of the branch', () => {
    expect(of('feature/x', 'Add tides')).toBe('Add tides')
    expect(of('feature/tide-chart', 'One', 'Two')).toBe('Tide chart')
    expect(of('ABC-123-fix_the_tides', 'One', 'Two')).toBe('ABC-123 fix the tides')
    expect(of('fix/ABC-123', 'One', 'Two')).toBe('ABC-123')
    expect(of('feature/x')).toBe('')
  })

  it('is what the only commit says, above the template of the project', () => {
    const form = { ...FORM, templates: [{ name: 'pull_request_template.md', text: '## Why' }] }
    expect(usualTemplate(form)).toBe('pull_request_template.md')
    expect(suggestBody({ message: 'It was late.\n', total: 1 }, form, 'pull_request_template.md')).toBe('It was late.\n\n## Why')
    expect(suggestBody({ message: 'It was late.\n', total: 2 }, form, 'pull_request_template.md')).toBe('## Why')
    expect(suggestBody({ message: '', total: 1 }, form, '')).toBe('')
  })

  it('leaves the choice between several templates to people', () => {
    const [bug, feature] = [{ name: 'bug.md', text: 'Bug' }, { name: 'feature.md', text: 'Feature' }]
    expect(usualTemplate({ ...FORM, templates: [bug, feature] })).toBeNull()
    expect(usualTemplate({ ...FORM, templates: [bug, { name: 'PULL_REQUEST_TEMPLATE.md', text: 'All' }] })).toBe('PULL_REQUEST_TEMPLATE.md')
  })
})
