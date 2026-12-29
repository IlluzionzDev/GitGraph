/// <reference lib="dom" />
import { MOD, expect, file, row, test } from './app'

test('stages, commits, undoes and redoes', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'one\n' })
  repo.write('a.txt', 'two\n')
  repo.write('new file.txt', 'new\n')
  const { page } = await launch([repo.root])
  await file(page, 'Unstaged files', 'a.txt').hover()
  await file(page, 'Unstaged files', 'a.txt').getByRole('button', { name: 'Stage' }).click()
  await expect(file(page, 'Staged files', 'a.txt')).toBeVisible()
  await expect(file(page, 'Unstaged files', 'new file.txt')).toBeVisible()

  await page.getByLabel('Commit summary').fill('second')
  await page.keyboard.press(`${MOD}+Enter`)
  await expect(row(page, 'second')).toBeVisible()
  expect(repo.subjects()).toEqual(['second', 'first'])

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click()
  await expect(row(page, 'second')).toHaveCount(0)
  await expect(file(page, 'Staged files', 'a.txt')).toBeVisible()
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(row(page, 'second')).toBeVisible()
})

test('commits what was staged a moment before', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'one\n' })
  repo.write('a.txt', 'two\n')
  const { page } = await launch([repo.root])
  await page.getByLabel('Commit summary').fill('quick')
  await file(page, 'Unstaged files', 'a.txt').hover()
  // Both happen in one go, before git has had a chance to stage anything.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('[aria-label="Unstaged files"] [aria-label="Stage"]')!.click()
    const mac = navigator.platform.startsWith('Mac')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: mac, ctrlKey: !mac, bubbles: true }))
  })
  await expect(row(page, 'quick')).toBeVisible()
  expect(repo.git('show', 'HEAD:a.txt')).toBe('two')
})

test('stages single lines from the diff', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'one\ntwo\nthree\n' })
  repo.write('a.txt', 'one\nINSERTED\ntwo\nthree\nLAST\n')
  const { page } = await launch([repo.root])
  await file(page, 'Unstaged files', 'a.txt').click()
  await page.locator('.diff-row', { hasText: 'INSERTED' }).locator('.gutter').click()
  await page.getByRole('button', { name: 'Stage lines' }).click()
  await expect(file(page, 'Staged files', 'a.txt')).toBeVisible()
  expect(repo.git('show', ':a.txt')).toBe('one\nINSERTED\ntwo\nthree')
  // The rest of the file is still unstaged, and staging it moves the view on.
  await expect(page.getByText('1 line selected')).toHaveCount(0)
  await expect(page.locator('.diff-row', { hasText: 'LAST' })).toBeVisible()
  await page.keyboard.press('s')
  await expect(file(page, 'Unstaged files', 'a.txt')).toHaveCount(0)
})

test('discards after confirmation and restores with undo', async ({ repo, launch }) => {
  repo.commit('first', { 'a.txt': 'one\n' })
  repo.write('a.txt', 'changed\n')
  const { page } = await launch([repo.root])
  await file(page, 'Unstaged files', 'a.txt').hover()
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard changes' }).click()
  // Git removes a file before it writes the new one, so for a moment there is nothing to read.
  const holds = (text: string): Promise<void> => expect(() => expect(repo.read('a.txt')).toBe(text)).toPass({ timeout: 5000 })
  await holds('one\n')
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click()
  await holds('changed\n')
})

test('amends with the previous message filled in', async ({ repo, launch }) => {
  repo.commit('first')
  repo.commit('typo in mesage\n\nBody text')
  const { page } = await launch([repo.root])
  await row(page, 'typo').waitFor()
  await page.keyboard.press('c')
  await page.getByLabel('Amend last commit').check()
  await expect(page.getByLabel('Commit summary')).toHaveValue('typo in mesage')
  await page.getByLabel('Commit summary').fill('fixed message')
  await page.getByRole('button', { name: 'Amend last commit' }).click()
  await expect(row(page, 'fixed message')).toBeVisible()
  expect(repo.git('log', '-1', '--format=%B')).toBe('fixed message\n\nBody text')
})
