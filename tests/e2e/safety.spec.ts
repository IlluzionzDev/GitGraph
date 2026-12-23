import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { MOD, TestRepo, expect, file, menuItem, noticeEdits, row, test } from './app'

const summary = (page: Page) => page.getByLabel('Commit summary')
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text })
const amend = (page: Page) => page.getByLabel('Amend last commit')

/** Holds back one kind of call, the way a slow repository or network would, until the returned function is called. */
async function hold(app: ElectronApplication, method: string): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }, held) => {
    type Handler = (event: unknown, path: string, method: string, args: unknown[]) => Promise<unknown>
    // oxlint-disable-next-line no-underscore-dangle
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
    const answer = handlers.get('repo')!
    const released = new Promise<void>((resolve) => Object.assign(globalThis, { release: resolve }))
    handlers.set('repo', async (event, path, name, args) => {
      if (name === held) await released
      return answer(event, path, name, args)
    })
  }, method)
  return () => app.evaluate(() => (globalThis as unknown as { release: () => void }).release())
}

/** Leaves a merge open, with a conflict in the middle line of a.txt. */
function conflict(repo: TestRepo, eol = '\n'): void {
  const text = (middle: string): string => ['start', middle, 'end', ''].join(eol)
  repo.commit('first', { 'a.txt': text('middle') })
  repo.git('checkout', '-q', '-b', 'topic')
  repo.commit('topic change', { 'a.txt': text('theirs') })
  repo.git('checkout', '-q', 'main')
  repo.commit('main change', { 'a.txt': text('ours') })
  expect(() => repo.git('merge', 'topic')).toThrow()
}

function threeCommits(repo: TestRepo): void {
  for (const name of ['first', 'second', 'third']) repo.commit(name, { [`${name}.txt`]: 'x\n' })
}

async function planRebase(page: Page, from: string): Promise<void> {
  await row(page, from).click({ button: 'right' })
  await menuItem(page, 'Interactive rebase from here…').click()
  await expect(page.getByRole('listbox', { name: /Commits to rebase/ })).toBeFocused()
}

test.describe('commit messages', () => {
  test('keep what is typed while a commit runs, or while the old message loads', async ({ repo, launch }) => {
    repo.commit('first', { 'a.txt': 'a\n' })
    repo.write('a.txt', 'b\n')
    repo.git('add', '-A')
    repo.write('.git/hooks/pre-commit', '#!/bin/sh\nsleep 1\n')
    chmodSync(join(repo.root, '.git/hooks/pre-commit'), 0o755)
    const { app, page } = await launch([repo.root])
    await summary(page).fill('second')
    await page.keyboard.press(`${MOD}+Enter`)
    await expect(page.locator('.busy')).toBeVisible()
    await summary(page).fill('notes for the next one')
    await expect(toast(page, 'Committed')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(row(page, 'second')).toBeVisible()
    await page.locator('.wip-row, .commit-row').first().click()
    await page.keyboard.press('c')
    await expect(summary(page)).toHaveValue('notes for the next one')
    await amend(page).check()
    await amend(page).uncheck()
    await expect(summary(page)).toHaveValue('notes for the next one')
    await summary(page).fill('')
    const release = await hold(app, 'headMessage')
    await amend(page).check()
    await summary(page).fill('typed at once')
    await release()
    await page.waitForTimeout(500)
    await expect(summary(page)).toHaveValue('typed at once')
  })

  test('amend only the commit they were loaded from', async ({ repo, launch }) => {
    repo.commit('base', { 'a.txt': 'a\n' })
    repo.commit('mine', { 'b.txt': 'b\n' })
    const { page } = await launch([repo.root])
    await row(page, 'mine').waitFor()
    await page.keyboard.press('c')
    await amend(page).check()
    await expect(summary(page)).toHaveValue('mine')
    repo.commit('from a terminal', { 'c.txt': 'c\n' })
    await expect(row(page, 'from a terminal')).toBeVisible()
    await expect(amend(page)).not.toBeChecked()
    await expect(summary(page)).toHaveValue('')
  })

  test('are not mixed up with the message of a merge', async ({ repo, launch }) => {
    repo.commit('first', { 'a.txt': 'start\n' })
    repo.git('checkout', '-q', '-b', 'topic')
    repo.commit('topic change', { 'a.txt': 'theirs\n' })
    repo.git('checkout', '-q', 'main')
    repo.commit('main change', { 'a.txt': 'ours\n' })
    const { app, page } = await launch([repo.root])
    await row(page, 'main change').waitFor()
    await page.keyboard.press('c')
    await summary(page).fill('half-written note')
    await page.locator('.pill', { hasText: 'topic' }).click({ button: 'right' })
    await menuItem(page, 'Merge topic into main').click()
    await expect(page.getByLabel('Merge message')).toHaveValue("Merge branch 'topic'")
    // Staging everything leaves the conflict open.
    repo.write('notes.txt', 'mine\n')
    await noticeEdits(app)
    await page.getByRole('button', { name: 'Stage all', exact: true }).click()
    await expect(file(page, 'Staged files', 'notes.txt')).toBeVisible()
    await expect(page.locator('.conflicts')).toContainText('a.txt')
    await page.getByRole('button', { name: 'Unstage all', exact: true }).click()
    await page.locator('.conflicts .file-main').click()
    await page.locator('.merge-side.is-theirs .merge-side-head input').check()
    await page.getByRole('button', { name: 'Save and mark resolved' }).click()
    await page.getByRole('button', { name: 'Commit merge' }).click()
    await expect(toast(page, 'All done')).toBeVisible()
    expect(repo.subjects()[0]).toBe("Merge branch 'topic'")
    await page.keyboard.press('c')
    await expect(summary(page)).toHaveValue('half-written note')
  })

  test('come back when a closed tab is opened again', async ({ repo, launch }) => {
    repo.commit('first', { 'a.txt': 'a\n' })
    repo.write('a.txt', 'b\n')
    const { page } = await launch([repo.root])
    await summary(page).fill('a long message')
    await page.keyboard.press(`${MOD}+w`)
    await page.locator('.recent button').first().click()
    await expect(summary(page)).toHaveValue('a long message')
  })

  test('are not used when staging everything fails', async ({ repo, launch }) => {
    repo.commit('first', { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    repo.write('a.txt', 'a2\n')
    repo.git('add', 'a.txt')
    // Git refuses to add a repository without commits.
    repo.git('init', '-q', 'nested')
    const { page } = await launch([repo.root])
    await summary(page).fill('everything')
    await page.keyboard.press(`${MOD}+Shift+Enter`)
    await expect(page.locator('.toast.is-error')).toBeVisible()
    await expect(page.locator('.busy')).toHaveCount(0)
    expect(repo.subjects()).toEqual(['first'])
  })
})

test.describe('undo buttons', () => {
  test('only take back their own step', async ({ repo, launch }) => {
    repo.commit('first', { 'a.txt': 'a\n' })
    repo.git('branch', 'topic')
    repo.write('a.txt', 'b\n')
    repo.git('add', '-A')
    const { page } = await launch([repo.root])
    // Messages with a button go away after 7 seconds. A slow machine needs longer to get to the click below.
    await page.evaluate(() => {
      const start = window.setTimeout.bind(window)
      window.setTimeout = ((run: () => void, ms?: number) => start(run, ms === 7000 ? 60_000 : ms)) as typeof window.setTimeout
    })
    await summary(page).fill('mine')
    await page.keyboard.press(`${MOD}+Enter`)
    await expect(toast(page, 'Committed').getByRole('button', { name: 'Undo' })).toBeVisible()
    await page.locator('.pill', { hasText: 'topic' }).click({ button: 'right' })
    await menuItem(page, 'Merge topic into main').click()
    // There was nothing to merge, so there is nothing to undo.
    await expect(toast(page, 'main already has everything in topic')).toBeVisible()
    await expect(toast(page, 'main already has').getByRole('button', { name: 'Undo' })).toHaveCount(0)
    await page.keyboard.press(`${MOD}+b`)
    await page.getByLabel('Branch name').fill('two')
    await page.keyboard.press('Enter')
    await expect(toast(page, 'Created two')).toBeVisible()
    await toast(page, 'Committed').getByRole('button', { name: 'Undo' }).click()
    await expect(toast(page, 'Something else was done after that')).toBeVisible()
    expect(repo.git('branch')).toContain('two')
    expect(repo.subjects()).toEqual(['mine', 'first'])
  })
})

test.describe('conflicts', () => {
  test('keep hand edits per repository, and through a look at another tab', async ({ dir, repo, launch }) => {
    conflict(repo)
    const second = new TestRepo(dir, 'second')
    conflict(second)
    const { page } = await launch([repo.root, second.root])
    const result = page.getByLabel('Merge result')
    await page.locator('.conflicts .file-main').click()
    await result.fill('careful work\n')
    await page.getByRole('tab', { name: 'second' }).click()
    await page.locator('.conflicts .file-main').click()
    await expect(result).toHaveValue(/conflict 1 is not resolved/)
    await page.getByRole('tab', { name: 'project' }).click()
    await expect(result).toHaveValue('careful work\n')
  })

  test('keep Windows line endings when the result is edited', async ({ repo, launch }) => {
    conflict(repo, '\r\n')
    const { page } = await launch([repo.root])
    await page.locator('.conflicts .file-main').click()
    await page.getByLabel('Merge result').fill('start\nboth\nend\n')
    await page.getByRole('button', { name: 'Save and mark resolved' }).click()
    await expect(page.locator('.conflicts')).toHaveCount(0)
    expect(repo.read('a.txt')).toBe('start\r\nboth\r\nend\r\n')
  })

  test('ask before accepting a file that still has markers', async ({ repo, launch }) => {
    conflict(repo)
    const { page } = await launch([repo.root])
    await page.locator('.conflicts .file-main').click()
    await page.getByRole('button', { name: 'Mark resolved as is' }).click()
    await expect(page.getByRole('dialog', { name: /still has conflict markers/ })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.conflicts')).toHaveCount(1)
  })
})

test.describe('a planned rebase', () => {
  test('survives other tabs, keys and actions', async ({ dir, repo, launch }) => {
    threeCommits(repo)
    repo.git('remote', 'add', 'origin', repo.root)
    const second = new TestRepo(dir, 'other')
    second.commit('x')
    const { app, page } = await launch([repo.root, second.root])
    await planRebase(page, 'second')
    await page.keyboard.press('r')
    const message = page.getByLabel('Commit message')
    await message.fill('a better message')
    await page.keyboard.press(`${MOD}+Enter`)
    await page.locator('.rebase-row').first().locator('code').click()
    await page.keyboard.press('r')
    await expect(message).toHaveValue('a better message')
    await page.getByRole('tab', { name: 'other' }).click()
    await row(page, 'x').waitFor()
    await page.getByRole('tab', { name: 'project' }).click()
    await expect(message).toHaveValue('a better message')
    const release = await hold(app, 'fetch')
    await page.getByRole('button', { name: 'Fetch' }).click()
    await page.getByRole('button', { name: 'Start rebase' }).click()
    await expect(toast(page, 'Still busy')).toBeVisible()
    await expect(message).toHaveValue('a better message')
    await release()
  })

  test('starts again when the branch moves', async ({ repo, launch }) => {
    threeCommits(repo)
    const { page } = await launch([repo.root])
    await planRebase(page, 'second')
    repo.commit('from a terminal', { 'new.txt': 'new\n' })
    await expect(page.locator('.rebase-subject')).toHaveText(['from a terminal', 'third', 'second'])
    await page.locator('.rebase-row', { hasText: 'third' }).getByRole('combobox').selectOption('edit')
    await page.getByRole('button', { name: 'Start rebase' }).click()
    await expect(toast(page, 'Stopped so you can edit this commit')).toBeVisible()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(toast(page, 'All done')).toBeVisible()
    expect(repo.subjects()).toEqual(['from a terminal', 'third', 'second', 'first'])
  })
})

test('keeps showing a commit when the selected one is replaced or its branch renamed', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'a\n' })
  repo.commit('second', { 'a.txt': 'b\n' })
  repo.git('branch', 'topic')
  const { page } = await launch([repo.root])
  await row(page, 'second').click()
  await expect(page.locator('.details h2')).toHaveText('second')
  repo.git('branch', '-D', 'topic')
  repo.git('commit', '-q', '--amend', '-m', 'second, amended')
  await expect(page.locator('.details h2')).toHaveText('second, amended')
  await page.locator('.side-row', { hasText: /^main/ }).click({ button: 'right' })
  await menuItem(page, 'Show only this in graph').click()
  repo.git('branch', '-m', 'main', 'trunk')
  await expect(page.locator('.branch-name')).toContainText('trunk')
  await expect(row(page, 'second, amended')).toBeVisible()
})

test('shows one dialog at a time, and leaves the tabs alone meanwhile', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'a\n' })
  repo.git('remote', 'add', 'origin', repo.root)
  const { app, page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  const release = await hold(app, 'push')
  await page.keyboard.press(`${MOD}+Shift+p`)
  await page.keyboard.press(`${MOD}+b`)
  await page.getByLabel('Branch name').fill('typed')
  await release()
  await page.waitForTimeout(500)
  await expect(page.getByLabel('Branch name')).toHaveValue('typed')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('event', 'command', { id: 'tab.close' }))
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('dialog', { name: 'Publish main' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tab', { name: 'project' })).toBeVisible()
})

test('shows commits with impossible dates, and stages files without a text diff', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'a\n' })
  const tree = repo.git('rev-parse', 'HEAD^{tree}')
  repo.write('.git/odd', `tree ${tree}\nparent ${repo.git('rev-parse', 'HEAD')}\nauthor A <a@b> 99999999999999 +0000\ncommitter A <a@b> 99999999999999 +0000\n\nfrom the future\n`)
  const odd = repo.git('hash-object', '-t', 'commit', '-w', '--literally', '.git/odd')
  repo.git('update-ref', 'refs/heads/main', odd)
  repo.write('empty.txt', '')
  const { page } = await launch([repo.root])
  await row(page, 'from the future').click()
  await expect(page.locator('.details h2')).toHaveText('from the future')
  await page.keyboard.press('w')
  await file(page, 'Unstaged files', 'empty.txt').click()
  await expect(page.locator('.empty-title', { hasText: 'No text changes' })).toBeVisible()
  await page.keyboard.press('s')
  await expect(file(page, 'Staged files', 'empty.txt')).toBeVisible()
})
