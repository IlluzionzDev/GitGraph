import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { MOD, TestRepo, expect, file, menuItem, noticeEdits, row, test } from './app'

test('welcomes a new user', async ({ launch }) => {
  const { page } = await launch()
  await expect(page.getByRole('button', { name: /Open a repository/ })).toBeVisible()
})

test('creates, validates and deletes a branch', async ({ repo, launch }) => {
  repo.commit('first')
  const { page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  await page.keyboard.press(`${MOD}+p`)
  await page.getByRole('combobox').fill('create br')
  await page.keyboard.press('Enter')
  const name = page.getByLabel('Branch name')
  await name.fill('bad name')
  await expect(page.getByText('Names cannot contain spaces')).toBeVisible()
  await name.fill('main')
  await expect(page.getByText('main already exists')).toBeVisible()
  await name.fill('feature/x')
  await page.keyboard.press('Enter')
  await expect(page.locator('.cell-refs > .pill.is-head')).toContainText('feature/x')
  expect(repo.git('branch', '--show-current')).toBe('feature/x')

  await page.locator('.side-row', { hasText: 'main' }).last().dblclick()
  // Wait for the app to show it, not just for git to do it: menus reflect what is on screen.
  await expect(page.locator('.side-row.is-current')).toHaveText(/^main/)
  expect(repo.git('branch', '--show-current')).toBe('main')
  await page.locator('.side-row', { hasText: /^x$/ }).click({ button: 'right' })
  await menuItem(page, 'Delete…').click()
  await page.getByRole('button', { name: 'Delete branch' }).click()
  await expect.poll(() => repo.git('branch', '--list', 'feature/x')).toBe('')
})

test('clones a repository and opens it', async ({ dir, repo, launch }) => {
  repo.commit('from the original', { 'a.txt': 'a\n' })
  const target = join(dir, 'clones')
  mkdirSync(target)
  const { page } = await launch()
  await page.getByRole('button', { name: /Clone a repository/ }).click()
  await page.getByLabel('Repository URL or path').fill(repo.root)
  await page.getByLabel('Clone into').fill(target)
  await page.getByRole('button', { name: 'Clone', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'project' })).toBeVisible()
  await expect(row(page, 'from the original')).toBeVisible()
  expect(existsSync(join(target, 'project', '.git'))).toBe(true)
})

test('picks up changes made outside the app', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'a\n' })
  const { app, page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  repo.commit('from a terminal')
  await expect(row(page, 'from a terminal')).toBeVisible()
  repo.write('a.txt', 'edited\n')
  await noticeEdits(app)
  await expect(row(page, 'Uncommitted changes')).toBeVisible()
})

test('runs a terminal in the repository', async ({ repo, launch }) => {
  repo.commit('first')
  const { page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  await page.getByRole('button', { name: 'Terminal' }).click()
  await page.locator('.xterm').click()
  await page.keyboard.type('git tag made-in-terminal\n')
  await expect(page.locator('.pill, .pill-more', { hasText: /made-in-terminal|\+1/ }).first()).toBeVisible({ timeout: 15_000 })
  expect(repo.git('tag')).toBe('made-in-terminal')
})

test('quits cleanly while a terminal is running', async ({ repo, launch }) => {
  repo.commit('first')
  const { app, page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  await page.getByRole('button', { name: 'Terminal' }).click()
  await page.locator('.xterm-rows').waitFor()
  const ended = new Promise((resolve) => void app.process().once('exit', (code, signal) => resolve(signal ?? code)))
  await app.close()
  expect(await ended).toBe(0)
})

test('restores tabs, their order and the theme after a restart', async ({ dir, repo, launch }) => {
  repo.commit('first')
  const second = new TestRepo(dir, 'second')
  second.commit('other')
  const first = await launch([repo.root, second.root])
  await expect(first.page.getByRole('tab', { name: 'second' })).toBeVisible()
  await first.page.getByRole('tab', { name: 'second' }).click()
  await first.page.keyboard.press(`${MOD}+,`)
  await first.page.getByLabel('Theme').selectOption('light')
  await first.page.waitForTimeout(400)
  await first.app.close()

  const { page } = await launch()
  await expect(page.getByRole('tab')).toHaveText(['project', 'second'])
  await expect(page.getByRole('tab', { name: 'second' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('restores a tab whose folder has another name now', async ({ dir, repo, launch }) => {
  // There, all these tests run in such a folder: Windows gives it a second, short name.
  test.skip(process.platform === 'win32')
  repo.commit('first', { 'a.txt': 'a\n' })
  const second = new TestRepo(dir, 'second')
  second.commit('other')
  const link = join(dir, 'moved')
  symlinkSync(repo.root, link)
  // The same repository twice becomes one tab.
  const { page } = await launch([link, second.root, repo.root])
  await expect(row(page, 'first')).toBeVisible()
  await expect(page.getByRole('tab')).toHaveText(['project', 'second'])
  await expect(page.getByRole('tab', { name: 'project' })).toHaveAttribute('aria-selected', 'true')
  repo.commit('from a terminal')
  await expect(row(page, 'from a terminal')).toBeVisible()
  const saved = () => JSON.parse(readFileSync(join(dir, 'profile', 'settings.json'), 'utf8')) as { openTabs: string[]; activeTab: string }
  await expect.poll(saved).toMatchObject({ openTabs: [repo.root, second.root], activeTab: repo.root })
})

test('blocks the interface from the network', async ({ launch }) => {
  let hits = 0
  const server = createServer((_request, response) => {
    hits++
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.end('reached')
  }).listen(0, '127.0.0.1')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo | null)?.port ?? 0}/`
  const { app, page } = await launch()
  await page.locator('.welcome').waitFor()
  expect(await page.evaluate((u) => fetch(u).then(() => 'reached', () => 'blocked'), url)).toBe('blocked')
  // The page's policy blocks that first. This checks the app's own filter, without a policy.
  const direct = await app.evaluate(({ session }, u) => session.defaultSession.fetch(u).then(() => 'reached', () => 'blocked'), url)
  expect(direct).toBe('blocked')
  expect(hits).toBe(0)
  server.close()
})

test('asks for credentials in the app and hands them to git', async ({ repo, launch }) => {
  const seen: string[] = []
  const server = createServer((request, response) => {
    if (request.headers.authorization) seen.push(Buffer.from(request.headers.authorization.slice(6), 'base64').toString())
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
  })
  await new Promise<void>((done) => void server.listen(0, '127.0.0.1', done))
  repo.commit('first')
  repo.git('remote', 'add', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`)
  const { page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  await page.keyboard.press(`${MOD}+l`)
  const prompt = page.getByRole('dialog', { name: 'Git needs your input' })
  await expect(prompt).toContainText('Username')
  await expect(prompt.locator('input')).toHaveAttribute('type', 'text')
  await prompt.locator('input').fill('mia')
  await page.keyboard.press('Enter')
  await expect(prompt).toContainText('Password')
  await expect(prompt.locator('input')).toHaveAttribute('type', 'password')
  await prompt.locator('input').fill('secret')
  await page.keyboard.press('Enter')
  await expect(page.locator('.toast.is-error')).toBeVisible()
  expect(seen).toContain('mia:secret')
  server.close()
})

test('fetches in the background without asking for a password', async ({ repo, launch }) => {
  let requests = 0
  const server = createServer((_request, response) => {
    requests++
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
  })
  await new Promise<void>((done) => void server.listen(0, '127.0.0.1', done))
  repo.commit('first')
  repo.git('remote', 'add', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`)
  const { page } = await launch([repo.root], { autoFetchMinutes: 0.01 })
  await row(page, 'first').waitFor()
  await expect.poll(() => requests).toBeGreaterThan(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveCount(0)
  server.close()
})

test('keeps names and buttons in reach in the smallest window', async ({ repo, launch }) => {
  repo.commit('A message that should stay readable', { 'src/a/folder/a-fairly-long-name.txt': 'one\n' })
  repo.write('src/a/folder/a-fairly-long-name.txt', 'two\n')
  const { app, page } = await launch([repo.root])
  await row(page, 'A message').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 600))
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900)

  // The headings and the rows show the same columns, and leave room for the message.
  await expect(page.locator('.graph-head .cell-author')).toBeHidden()
  await expect(page.locator('.commit-row .cell-author').first()).toBeHidden()
  expect((await page.locator('.graph-head .cell-message').boundingBox())!.width).toBeGreaterThan(120)
  expect((await page.locator('.is-wip .cell-message > span').first().boundingBox())!.height).toBeLessThan(24)

  await file(page, 'Unstaged files', 'a-fairly-long-name.txt').click()
  await page.locator('.diff-row', { hasText: 'two' }).locator('.gutter').click()
  await expect(page.getByRole('button', { name: 'Stage lines' })).toBeVisible()
  const cut = await page.locator('.file-title > :last-child').evaluate((name) => name.scrollWidth - name.clientWidth)
  expect(cut).toBe(0)
  const pane = (await page.locator('.diff').boundingBox())!
  const last = (await page.getByRole('button', { name: 'Blame' }).boundingBox())!
  expect(last.x + last.width).toBeLessThanOrEqual(pane.x + pane.width)
})

test('puts file history above the diff in the smallest window', async ({ repo, launch }) => {
  for (let i = 1; i <= 12; i++) repo.commit(`change ${i}`, { 'a.txt': `${i}\n` })
  repo.write('a.txt', 'now\n')
  const { app, page } = await launch([repo.root])
  await file(page, 'Unstaged files', 'a.txt').click()
  await page.getByRole('button', { name: 'File history' }).click()
  const list = page.getByRole('listbox', { name: 'Commits that changed this file' })
  const boxes = async () => ({ list: (await list.boundingBox())!, diff: (await page.locator('.history .diff').boundingBox())! })
  await page.locator('.history .diff-row').first().waitFor()
  // Zooming out makes room on any screen, also on one that is too small for a wide window.
  const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(to), factor)
  await zoom(0.5)
  await expect.poll(async () => (await boxes()).diff.y).toBeLessThan((await boxes()).list.y + 1)
  const wide = await boxes()
  expect(wide.diff.x).toBeGreaterThanOrEqual(wide.list.x + wide.list.width)
  // Without buttons to stage, the bar above the diff has room for everything on one row.
  await expect(page.locator('.history .diff .file-stat')).toBeVisible()
  expect((await page.locator('.history .diff .view-head').boundingBox())!.height).toBeLessThan(50)

  await zoom(1)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 600))
  await expect.poll(async () => (await boxes()).diff.width).toBe((await boxes()).list.width)
  const narrow = await boxes()
  expect(narrow.diff.y).toBeGreaterThanOrEqual(narrow.list.y + narrow.list.height)
  expect(narrow.diff.height).toBeGreaterThan(narrow.list.height)

  // The whole list can still be reached.
  await list.focus()
  for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowDown')
  await expect(page.locator('.history-row.is-selected')).toContainText('change 1')
  await expect(page.locator('.history-row.is-selected')).toBeInViewport({ ratio: 1 })
})
