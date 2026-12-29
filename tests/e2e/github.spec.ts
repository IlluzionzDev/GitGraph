import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { FakeGitHub, TOKEN, actor, remoteConfig } from '../fake-github'
import { MOD, expect, menuItem, row, test as base } from './app'

interface Hosted {
  github: FakeGitHub
  /** Opens the app on a project that is on a made-up GitHub, with one pull request from a fork. */
  open: (options?: { signedIn?: boolean }) => Promise<Opened>
  /** The repository that git finds there. */
  shared: string
}

interface Opened {
  page: Page
  pull: ReturnType<FakeGitHub['addPull']>
  head: string
  main: string
  shared: string
  /** Starts a branch in the way that makes git follow main, and adds commits to it. Returns the last one. */
  startBranch: (name: string, commits: number) => string
}

const numbers = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => `export const n${from + i} = ${from + i}\n`).join('')

const test = base.extend<Hosted>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright needs a destructured argument
  github: async ({}, use) => {
    const github = new FakeGitHub()
    await use(github)
    github.stop()
  },
  shared: async ({ dir }, use) => {
    await use(join(dir, 'shared.git'))
  },
  open: async ({ shared, repo, launch, github }, use) => {
    await use(async ({ signedIn = true } = {}) => {
      const main = repo.commit('First', { 'src/tides.ts': numbers(1, 30), 'readme.md': 'Tides\n' })
      repo.git('init', '-q', '--bare', '-b', 'main', shared)
      repo.git('push', '-q', shared, 'main')
      repo.git('checkout', '-q', '-b', 'work')
      const head = repo.commit('Add moons', { 'src/tides.ts': numbers(1, 10) + "export const moon = 'full'\n" + numbers(11, 30), 'src/moons.ts': numbers(1, 3) })
      repo.git('push', '-q', shared, 'work:refs/pull/7/head')
      repo.git('checkout', '-q', 'main')
      repo.git('branch', '-q', '-D', 'work')
      repo.git('-C', shared, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
      repo.git('remote', 'add', 'origin', shared)
      for (const [key, value] of remoteConfig(github.slug, shared)) repo.git('config', key, value)
      repo.git('fetch', '-q', 'origin')
      github.tipOf = (branch) => repo.git('-C', shared, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`) || null
      const startBranch = (name: string, commits: number): string => {
        repo.git('checkout', '-q', '-b', name, 'origin/main')
        for (let i = 1; i <= commits; i++) repo.commit(`Step ${i}`, { [`src/spring-${i}.ts`]: numbers(i, i) })
        return repo.git('rev-parse', 'HEAD')
      }

      const pull = github.addPull(7, 'Add moons', 5, {
        baseRefOid: main, headRefOid: head, headRefName: 'moons', isCrossRepository: true, headRepositoryOwner: { login: 'huia' }, author: actor('huia'),
        changedFiles: 2, additions: 4, statusCheckRollup: { state: 'SUCCESS' }, bodyHTML: '<p>The moon moves the sea.</p>'
      })
      pull.files.push('src/moons.ts', 'src/tides.ts')
      const env = { GITGRAPH_GITHUB_API: await github.start(), GITGRAPH_GITHUB_TOKEN: signedIn ? TOKEN : '' }
      const { page } = await launch([repo.root], { autoFetchMinutes: 0 }, env)
      return { page, pull, head, main, shared, startBranch }
    })
  }
})

const section = (page: Page, name: 'Code' | 'Pull requests' | 'Pipelines') =>
  page.getByRole('navigation', { name: 'Parts of this repository' }).getByRole('button', { name })
const pulls = (page: Page) => page.getByRole('list', { name: 'Pull requests' }).getByRole('listitem')
const lineNumber = (page: Page, line: number) => page.locator('.pull-diff .gutter').filter({ hasText: new RegExp(`^${line}\\+$`) })

test('lists pull requests, filters them and finds nothing without breaking', async ({ open, github }) => {
  const { page } = await open()
  github.addPull(6, 'Add tides', 60, { viewerDidAuthor: true })
  github.addPull(5, 'Old change', 90, { state: 'MERGED' })
  await section(page, 'Pull requests').click()
  await expect(pulls(page)).toHaveCount(2)
  await expect(pulls(page).first()).toContainText('huia:moons → main')
  await page.getByRole('button', { name: 'Mine' }).click()
  await expect(pulls(page)).toHaveText([/Add tides/])
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByRole('button', { name: 'Merged' }).click()
  await expect(pulls(page)).toHaveText([/Old change/])
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await page.keyboard.press(`${MOD}+f`)
  await page.keyboard.type('whales')
  await expect(page.getByText('Nothing matches this search.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pulls(page)).toHaveCount(2)
  // Each repository remembers where it was.
  await pulls(page).first().click()
  await expect(page.getByRole('heading', { name: 'Add moons #7' })).toBeVisible()
  await section(page, 'Code').click()
  await expect(page.locator('.commit-row').first()).toBeVisible()
  await section(page, 'Pull requests').click()
  await expect(page.getByRole('heading', { name: 'Add moons #7' })).toBeVisible()
})

test('reviews a pull request from a fork, without touching the repository', async ({ open, github, repo }) => {
  const { page, pull } = await open()
  const refs = repo.git('for-each-ref')
  await section(page, 'Pull requests').click()
  await pulls(page).first().click()
  await expect(page.getByText('The moon moves the sea.')).toBeVisible()
  await page.getByRole('tab', { name: /Files/ }).click()
  const files = page.getByRole('list', { name: 'Files' }).getByRole('listitem')
  await expect(files).toHaveText([/moons\.ts/, /tides\.ts/])

  // Viewed files are remembered over there, and lead on to the next one.
  await page.getByRole('button', { name: 'Viewed' }).click()
  await expect(page.getByText('1 of 2 viewed')).toBeVisible()
  await expect(page.locator('.pull-diff')).toContainText("moon = 'full'")
  expect([...pull.viewed]).toEqual(['src/moons.ts'])

  await files.first().click()
  await lineNumber(page, 1).hover()
  await page.mouse.down()
  await lineNumber(page, 3).hover()
  await page.mouse.up()
  const box = page.getByRole('textbox', { name: 'Comment on lines 1 to 3' })
  await expect(box).toBeFocused()
  await page.keyboard.type('Are these phases?')
  await page.keyboard.press(`${MOD}+Enter`)
  const thread = page.getByRole('region', { name: 'Conversation on src/moons.ts' })
  await expect(thread).toContainText('Are these phases?')
  await expect(thread).toContainText('Pending')
  expect(github.changes.at(-1)).toMatchObject({ name: 'addPullRequestReview', input: { threads: [{ path: 'src/moons.ts', startLine: 1, line: 3 }] } })

  await page.getByRole('button', { name: 'Review (1)' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').selectOption({ label: 'Ask for changes' })
  await dialog.getByRole('button', { name: 'Send review' }).click()
  await expect(dialog).toContainText('Say what should change')
  await dialog.getByRole('textbox').fill('One question')
  await dialog.getByRole('button', { name: 'Send review' }).click()
  await expect(page.getByText('Review sent')).toBeVisible()
  await expect(thread.getByText('Pending')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Overview' }).click()
  await expect(page.locator('.timeline')).toContainText('alex asked for changes')

  await thread.getByRole('button', { name: 'Resolve' }).click()
  await expect(thread).toContainText('Resolved')
  expect(repo.git('for-each-ref')).toBe(refs)
})

test('keeps a comment that was not sent, and shows new commits only when asked', async ({ open, github, repo, dir }) => {
  const { page, pull, head } = await open()
  await section(page, 'Pull requests').click()
  await pulls(page).first().click()
  await page.getByRole('tab', { name: /Files/ }).click()
  await lineNumber(page, 2).click()
  await page.getByRole('textbox', { name: 'Comment on line 2' }).fill('A long thought')
  github.failWith = { status: 502, message: 'Bad gateway' }
  await page.getByRole('button', { name: 'Start a review' }).click()
  await expect(page.getByText('GitHub is having problems (502)').first()).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Comment on line 2' })).toHaveValue('A long thought')
  github.failWith = null

  repo.git('checkout', '-q', '--detach', head)
  pull.raw.headRefOid = repo.commit('Add stars', { 'src/stars.ts': numbers(1, 2) })
  repo.git('push', '-q', join(dir, 'shared.git'), '+HEAD:refs/pull/7/head')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByText('There are new commits.')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: 'Show them' }).click()
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(3)
})

test('checks out and merges a pull request', async ({ open, repo, github }) => {
  const { page, head } = await open()
  await section(page, 'Pull requests').click()
  await pulls(page).first().click()
  await page.getByRole('button', { name: 'Check out' }).click()
  await expect.poll(() => repo.git('branch', '--show-current')).toBe('pr/7')
  expect(repo.git('rev-parse', 'HEAD')).toBe(head)
  await page.getByRole('button', { name: 'Merge', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Merge pull request' }).click()
  await expect(page.locator('.pull-badge')).toHaveText('Merged')
  expect(github.changes.at(-1)).toMatchObject({ name: 'mergePullRequest', input: { mergeMethod: 'SQUASH', expectedHeadOid: head } })
})

test('pushes a branch and opens a pull request for it', async ({ open, repo, github }) => {
  github.form.pullRequestTemplates = [{ filename: 'pull_request_template.md', body: '## Why' }]
  const { page, main, shared, startBranch } = await open()
  await expect(row(page, 'First')).toBeVisible()
  await page.keyboard.press(`${MOD}+n`)
  const status = page.locator('.merge-box')
  await expect(status).toContainText('Choose another branch')
  await expect(page.getByRole('button', { name: 'Create pull request' })).toBeDisabled()

  const head = startBranch('feature/spring-tides', 2)
  const from = page.getByLabel('Branch with the changes')
  await expect(from.locator('option', { hasText: 'feature/spring-tides' })).toBeAttached()
  await from.selectOption({ label: 'feature/spring-tides' })
  await expect(status).toContainText('2 commits for main. feature/spring-tides is pushed to origin first.')
  const [title, text] = [page.getByRole('textbox', { name: 'Title' }), page.getByRole('textbox', { name: 'Description' })]
  await expect(title).toHaveValue('Spring tides')
  await expect(text).toHaveValue('## Why')

  // It can be looked through before anyone else sees it.
  await page.getByRole('tab', { name: 'Files 2 +2' }).click()
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveText([/spring-1\.ts/, /spring-2\.ts/])
  await expect(page.locator('.pull-diff')).toContainText('n1 = 1')
  await page.getByRole('tab', { name: 'Commits 2' }).click()
  await page.getByRole('button', { name: /Step 1/ }).click()
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveText([/spring-1\.ts/])

  // What was typed is still there after a look at something else.
  await page.keyboard.press('o')
  await title.fill('Point out spring tides')
  await text.fill('They are higher.')
  await section(page, 'Code').click()
  await expect(page.locator('.commit-row').first()).toBeVisible()
  await section(page, 'Pull requests').click()
  await expect(title).toHaveValue('Point out spring tides')
  expect(github.changes).toEqual([])
  expect(repo.git('-C', shared, 'branch', '--list', 'feature/*')).toBe('')

  await page.getByRole('checkbox', { name: /^Draft/ }).check()
  await text.press(`${MOD}+Enter`)
  await expect(page.getByRole('heading', { name: 'Point out spring tides #8' })).toBeVisible()
  await expect(page.locator('.pull-badge')).toHaveText('Draft')
  expect(github.changes).toEqual([{ name: 'open', input: { title: 'Point out spring tides', body: 'They are higher.', base: 'main', head: 'feature/spring-tides', draft: true } }])
  // The branch followed main, which has to stay where it is.
  expect([repo.git('-C', shared, 'rev-parse', 'feature/spring-tides'), repo.git('-C', shared, 'rev-parse', 'main')]).toEqual([head, main])
  expect(repo.git('rev-parse', '--abbrev-ref', 'feature/spring-tides@{upstream}')).toBe('origin/feature/spring-tides')

  await page.getByRole('button', { name: 'Back to the list' }).click()
  await expect(pulls(page).first()).toContainText('Point out spring tides')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await from.selectOption({ label: 'feature/spring-tides' })
  await expect(status).toContainText('Already open')
  await page.getByRole('button', { name: 'Show it' }).click()
  await expect(page.getByRole('heading', { name: 'Point out spring tides #8' })).toBeVisible()
})

test('keeps a new pull request that GitHub refuses', async ({ open, repo, github, shared }) => {
  const { page, startBranch } = await open()
  const head = startBranch('neap-tides', 1)
  await row(page, 'Step 1').locator('.pill', { hasText: 'neap-tides' }).click({ button: 'right' })
  await menuItem(page, 'New pull request…').click()
  const [title, create] = [page.getByRole('textbox', { name: 'Title' }), page.getByRole('button', { name: /reate/ })]
  await expect(title).toHaveValue('Step 1')
  await title.fill('')
  await expect(create).toBeDisabled()
  await title.fill('Neap tides')
  github.failWith = { status: 422, message: 'Validation Failed', errors: [{ code: 'custom', message: 'Draft pull requests are not supported in this repository.' }] }
  await create.click()
  await expect(page.getByText('Draft pull requests are not supported in this repository.')).toBeVisible()
  await expect(title).toHaveValue('Neap tides')
  // It is pushed by now, so only the rest is left to do.
  expect(repo.git('-C', shared, 'rev-parse', 'neap-tides')).toBe(head)
  github.failWith = null
  await expect(create).toHaveText('Create pull request')
  await create.click()
  await expect(page.getByRole('heading', { name: 'Neap tides #8' })).toBeVisible()
})

test('trusts nothing in the text of a pull request', async ({ open }) => {
  const { page, pull } = await open()
  pull.raw.bodyHTML = `<p onclick="document.title='bad'" class="modal" style="position:fixed">Hello <script>document.title='bad'</script>
    <a href="javascript:document.title='bad'">a trick</a> <a href="https://example.com/x">a link</a></p>
    <img src="https://example.com/spy.png" alt="a spy" onerror="document.title='bad'"><iframe src="https://example.com"></iframe>
    <form action="https://example.com"><button>Sign in</button><input type="password"></form><svg onload="document.title='bad'"></svg>`
  await section(page, 'Pull requests').click()
  await pulls(page).first().click()
  const text = page.locator('.card .rich')
  await expect(text).toContainText('a trick')
  await expect(text).toContainText('a spy')
  await expect(text.locator('script, iframe, img, form, button, input, svg, [style], [onclick], .modal')).toHaveCount(0)
  await expect(text.getByRole('link')).toHaveText(['a link'])
  expect(await page.title()).toBe('GitGraph')
})

test('follows a pipeline while it is on screen, and asks for nothing after that', async ({ open, github }) => {
  test.setTimeout(45_000)
  const job = { id: 21, name: 'test', status: 'in_progress', conclusion: null, html_url: null, started_at: new Date().toISOString() }
  const step = (number: number, name: string, status: string, conclusion: string | null) => ({ number, name, status, conclusion })
  const { page } = await open()
  const run = github.addRun(2, 'Add moons', 1, { status: 'in_progress', conclusion: null, name: 'CI' }, [{ ...job, steps: [step(1, 'Install', 'in_progress', null), step(2, 'Run tests', 'queued', null)] }])
  github.addRun(1, 'Add tides', 20, { conclusion: 'failure' }, [{ ...job, id: 11, status: 'completed', conclusion: 'failure' }])
  await section(page, 'Pipelines').click()
  const rows = page.locator('.pipeline-row')
  await expect(rows.first()).toContainText('test › Install')
  await expect(page.locator('.step-row.is-running')).toContainText('Install')

  // It goes on by itself.
  github.jobs.set(2, [{ ...job, steps: [step(1, 'Install', 'completed', 'success'), step(2, 'Run tests', 'in_progress', null)] }])
  await expect(page.locator('.step-row.is-running')).toContainText('Run tests', { timeout: 8000 })
  Object.assign(run, { status: 'completed', conclusion: 'failure' })
  github.jobs.set(2, [{ ...job, status: 'completed', conclusion: 'failure', steps: [step(1, 'Install', 'completed', 'success'), step(2, 'Run tests', 'completed', 'failure')] }])
  github.logs.set(21, '2026-01-01T00:00:00.0000000Z ##[group]Run pnpm test\n2026-01-01T00:00:01.0000000Z hidden\n2026-01-01T00:00:01.0000000Z ##[endgroup]\n2026-01-01T00:00:02.0000000Z \u001b[31mtides are late\u001b[0m\n2026-01-01T00:00:02.0000000Z ##[error]Process completed with exit code 1.\n')
  await expect(page.locator('.log-line.is-error')).toContainText('exit code 1', { timeout: 8000 })
  await expect(page.locator('.log-lines')).toContainText('tides are late')
  await expect(page.locator('.log-lines')).not.toContainText('hidden')

  await page.getByRole('button', { name: 'Run failed jobs again' }).click()
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible()
  await section(page, 'Code').click()
  await expect(page.locator('.commit-row').first()).toBeVisible()
  // The second look after a change was made, which is on its way already.
  await page.waitForTimeout(3000)
  const asked = github.asked.length
  await page.waitForTimeout(6500)
  expect(github.asked.length).toBe(asked)
})

test('connects with a token, and only then asks GitHub anything', async ({ open, github }) => {
  const { page } = await open({ signedIn: false })
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText('Not signed in')).toBeVisible()
  await page.keyboard.press('Escape')
  await section(page, 'Pull requests').click()
  await expect(page.getByRole('heading', { name: 'Connect to GitHub' })).toBeVisible()
  expect(github.asked).toEqual([])
  const token = page.getByLabel('Personal access token')
  await token.fill('wrong')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('GitHub does not accept this token')).toBeVisible()
  await token.fill(TOKEN)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(pulls(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText('Signed in as alex').last()).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'Connect to GitHub' })).toBeVisible()
})

test('opens the settings without asking GitHub who it is', async ({ open, github }) => {
  const { page } = await open()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText(/^Signed in/).last()).toBeVisible()
  await page.keyboard.press('Escape')
  expect(github.asked).toEqual([])
  // The name comes along with the first list.
  await section(page, 'Pull requests').click()
  await expect(pulls(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText('Signed in as alex')).toBeVisible()
  expect(github.count('user')).toBe(0)
})

test('says so when a repository is not on GitHub', async ({ repo, launch }) => {
  repo.commit('First')
  const { page } = await launch([repo.root])
  await section(page, 'Pipelines').click()
  await expect(page.getByText('This repository is not on GitHub')).toBeVisible()
  await page.keyboard.press('Alt+1')
  await expect(page.locator('.commit-row').first()).toBeVisible()
})
