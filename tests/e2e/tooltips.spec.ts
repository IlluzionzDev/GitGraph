import { MOD, expect, row, test } from './app'

test('explains buttons, also when they are disabled', async ({ repo, launch }) => {
  repo.commit('first')
  repo.write('new.txt', 'text\n')
  const { page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  const tooltip = page.getByRole('tooltip')

  await page.getByRole('button', { name: 'Stash', exact: true }).hover()
  await expect(tooltip).toContainText('Stash changes')
  await expect(tooltip).toContainText('Puts your uncommitted changes aside')
  await expect(tooltip.locator('kbd')).toHaveText(process.platform === 'darwin' ? '⌘⇧H' : 'Ctrl+Shift+H')

  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toBeDisabled()
  await undo.hover({ force: true })
  await expect(tooltip).toContainText('Nothing to undo yet')

  // The text follows the state of the repository, also while the tooltip is open.
  repo.git('add', '-A')
  repo.git('commit', '-qm', 'second')
  await page.getByRole('button', { name: 'Stash', exact: true }).hover({ force: true })
  await expect(tooltip).toContainText('no uncommitted changes')

  // Nothing is left to the slow tooltips of the system.
  await expect(page.locator('[title]')).toHaveCount(0)
})

test('hides tooltips when they would be in the way', async ({ repo, launch }) => {
  repo.commit('first')
  const { page } = await launch([repo.root])
  await row(page, 'first').waitFor()
  const tooltip = page.getByRole('tooltip')
  const branch = page.getByRole('button', { name: 'Branch', exact: true })

  await branch.hover()
  await expect(tooltip).toBeVisible()
  await branch.click()
  await expect(page.getByLabel('Branch name')).toBeFocused()
  await expect(tooltip).toBeHidden()
  // Closing the dialog gives the button its focus back. That must not bring the tooltip back too.
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Branch name')).toBeHidden()
  await expect(branch).toBeFocused()
  await page.waitForTimeout(300)
  await expect(tooltip).toBeHidden()

  await page.keyboard.press('Tab')
  await expect(tooltip).toBeVisible()
  await expect(page.locator(':focus')).toHaveAttribute('aria-describedby', 'tooltip-text')
  await page.keyboard.press(`${MOD}+j`)
  await expect(tooltip).toBeHidden()
})
