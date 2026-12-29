import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Login, type Vault } from '../../src/main/github/login'
import { mergeFirstPage, numberIn, searchText } from '../../src/main/github/pulls'
import { ProjectFinder, isSlug, parseRemote } from '../../src/main/github/remotes'
import { runState } from '../../src/main/github/state'
import { isImageAllowed, type PullQuery, type PullSummary } from '../../src/shared/provider'

describe('remotes', () => {
  it.each([
    ['https://github.com/acme/project.git', 'github.com', 'acme/project'],
    ['https://alex:secret@github.com/acme/project', 'github.com', 'acme/project'],
    ['git@github.com:acme/project.git', 'github.com', 'acme/project'],
    ['ssh://git@ssh.github.com:443/acme/project.git', 'ssh.github.com', 'acme/project'],
    ['git@GitHub.com:/acme/my.project/', 'github.com', 'acme/my.project'],
    ['work:acme/project.git', 'work', 'acme/project']
  ])('reads %s', (url, host, slug) => {
    expect(parseRemote(url)).toMatchObject({ host, slug })
  })

  it.each(['/srv/git/project.git', '../project', 'C:\\work\\project', 'C:/work/project', 'file:///srv/project.git'])('does not take %s for a host', (url) => {
    expect(parseRemote(url)).toBeNull()
  })

  it('only takes names that are safe in an address', () => {
    expect(['acme/project', 'a-b/c.d_e'].every(isSlug)).toBe(true)
    expect(['acme', 'acme/project/issues', '../project', 'acme/..', 'acme/a?b', 'acme/a b'].some(isSlug)).toBe(false)
  })

  const remote = (name: string, url: string) => ({ name, fetchUrl: url, pushUrl: url })
  const asked: string[] = []
  const finder = () =>
    new ProjectFinder({}, async (host) => {
      asked.push(host)
      return host === 'work' ? 'github.com' : host
    })

  it('puts the original before a fork, and lists each project once', async () => {
    const projects = await finder().find([
      remote('origin', 'git@github.com:alex/project.git'),
      remote('copy', 'https://github.com/Acme/Project'),
      remote('upstream', 'https://github.com/acme/project.git'),
      remote('elsewhere', 'https://example.com/acme/project.git')
    ])
    expect(projects.map(({ slug, remote: name }) => [slug, name])).toEqual([['acme/project', 'upstream'], ['alex/project', 'origin']])
  })

  it('follows names from the ssh settings, and asks for each once', async () => {
    asked.length = 0
    const find = finder()
    const remotes = [remote('origin', 'work:acme/project.git'), remote('other', 'work:acme/other.git'), remote('home', 'nas:acme/third.git')]
    expect((await find.find(remotes)).map(({ slug }) => slug)).toEqual(['acme/project', 'acme/other'])
    await find.find(remotes)
    expect(asked.toSorted()).toEqual(['nas', 'work'])
  })
})

describe('searching', () => {
  const query = (patch: Partial<PullQuery>): PullQuery => ({ state: 'open', who: 'all', text: '', ...patch })

  it('stays in this project, whatever is typed', () => {
    expect(searchText('acme/project', query({ who: 'review', text: 'tide repo:other/one is:closed label:bug' }))).toBe(
      'is:pr is:open review-requested:@me sort:updated-desc tide label:bug repo:acme/project'
    )
  })

  it('knows a number from words', () => {
    expect([numberIn('#48'), numberIn(' 48 '), numberIn('48 bugs'), numberIn('')]).toEqual([48, 48, null, null])
  })
})

describe('the first page of a list', () => {
  const pull = (number: number, updatedAt: number) => ({ number, updatedAt }) as PullSummary
  const numbers = (pulls: PullSummary[]) => pulls.map((one) => one.number)
  const known = [pull(4, 40), pull(3, 30), pull(2, 20), pull(1, 10)]

  it('moves up what changed, and keeps the pages after it', () => {
    expect(numbers(mergeFirstPage(known, [pull(2, 50), pull(4, 40)], true))).toEqual([2, 4, 3, 1])
  })

  it('drops what should have been on it', () => {
    expect(numbers(mergeFirstPage(known, [pull(3, 30), pull(2, 20)], true))).toEqual([3, 2, 1])
  })

  it('is all there is when nothing comes after it', () => {
    expect(numbers(mergeFirstPage(known, [pull(1, 60)], false))).toEqual([1])
  })
})

describe('states', () => {
  it('brings the words of both APIs together', () => {
    expect([runState('COMPLETED', 'SUCCESS'), runState('completed', 'timed_out'), runState('in_progress', null), runState('PENDING'), runState('waiting', '')]).toEqual([
      'passed', 'failed', 'running', 'queued', 'waiting'
    ])
    expect(runState('something new')).toBe('neutral')
  })
})

describe('images', () => {
  it('only come from GitHub', () => {
    expect(isImageAllowed('https://avatars.githubusercontent.com/u/1?v=4')).toBe(true)
    for (const address of ['http://avatars.githubusercontent.com/u/1', 'https://example.com/a.png', 'https://githubusercontent.com.example.com/a.png', 'file:///etc/passwd', 'nonsense']) {
      expect(isImageAllowed(address), address).toBe(false)
    }
  })
})

describe('the login', () => {
  let dir: string
  let file: string
  let available = true
  const vault: Vault = {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from([...text].toReversed().join('')),
    decryptString: (data) => [...data.toString()].toReversed().join('')
  }
  beforeEach(() => {
    available = true
    dir = mkdtempSync(join(tmpdir(), 'gitgraph-login-'))
    file = join(dir, 'github')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps an entered token encrypted, until it is forgotten', async () => {
    const login = new Login(file, vault, async () => 'from-gh')
    login.save('entered')
    expect(readFileSync(file, 'utf8')).toBe('deretne')
    const later = new Login(file, vault, async () => 'from-gh')
    expect([await later.token(), later.source]).toEqual(['entered', 'token'])
    later.forget()
    expect(existsSync(file)).toBe(false)
    expect([await later.token(), later.source]).toEqual(['from-gh', 'cli'])
  })

  it('never writes a token down without a keychain', async () => {
    available = false
    const login = new Login(file, vault, async () => null)
    login.save('entered')
    expect([await login.token(), login.kept, existsSync(file)]).toEqual(['entered', false, false])
  })

  it('asks the command line tool once, but again when it had nothing', async () => {
    const answers = [null, 'first', 'second']
    const login = new Login(file, vault, async () => answers.shift() ?? null)
    expect([await login.token(), await login.token(), await login.token()]).toEqual([null, 'first', 'first'])
    expect([await login.renew('first'), await login.token()]).toEqual([true, 'second'])
    expect(await login.renew('second')).toBe(false)
  })
})
