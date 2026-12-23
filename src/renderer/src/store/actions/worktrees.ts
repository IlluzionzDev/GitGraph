import type { RefInfo } from '../../../../shared/types'
import { refNameProblem } from '../../lib/format'
import { getRepo } from '../state'
import { openRepo } from '../tabs'
import { ask, confirm, toast } from '../ui'
import { namesOf } from './names'
import { run } from './run'

export async function addWorktree(path: string, ref?: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = namesOf(repo, 'local')
  const parent = path.replace(/[\\/][^\\/]+$/, '')
  const result = await ask({
    title: 'Add a worktree',
    body: 'A worktree is a second folder with a different branch checked out.',
    fields: [
      {
        name: 'branch',
        label: 'Branch',
        value: ref?.name ?? '',
        hint: 'A new branch is created if it does not exist.',
        validate: (v) => refNameProblem(v.trim())
      },
      { name: 'path', label: 'Folder', value: `${parent}/${repo.name}-${(ref?.name ?? 'worktree').replace(/\//g, '-')}`, validate: (v) => (v.trim() ? null : 'Enter a folder') }
    ],
    actions: [{ id: 'ok', label: 'Add worktree', kind: 'primary' }]
  })
  if (!result) return
  const [branch, folder] = [String(result.values.branch).trim(), String(result.values.path).trim()]
  const added = await run(path, 'Adding worktree', (api) => api.addWorktree(folder, branch, !taken.has(branch)))
  if (added) toast('success', 'Worktree added', { action: { label: 'Open', run: () => void openRepo(folder) } })
}

export async function removeWorktree(path: string, folder: string): Promise<void> {
  if (!(await confirm('Remove this worktree?', `${folder} is deleted. Its branch is kept.`, 'Remove worktree', 'danger'))) return
  await run(path, 'Removing worktree', (api) => api.removeWorktree(folder, false), {
    success: 'Worktree removed',
    onError: async (error) => {
      if (error.code !== 'dirty-worktree') return false
      const body = 'It has changes that are not committed. They will be lost for good.'
      if (await confirm('Remove it anyway?', body, 'Remove and lose changes', 'danger')) {
        await run(path, 'Removing worktree', (api) => api.removeWorktree(folder, true), { success: 'Worktree removed' })
      }
      return true
    }
  })
}

export async function updateSubmodules(path: string, submodule: string | null = null): Promise<void> {
  await run(path, 'Updating submodules', (api) => api.updateSubmodule(submodule), { success: 'Submodules updated' })
}
