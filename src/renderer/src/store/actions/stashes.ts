import type { FileChange, StashInfo } from '../../../../shared/types'
import { plural } from '../../lib/format'
import { getRepo, isDirty } from '../state'
import { ask, toast } from '../ui'
import { allPaths } from './changes'
import { run } from './run'

export async function stashPush(path: string, files?: FileChange[]): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  if (!isDirty(repo)) return toast('info', 'There are no changes to stash')
  const result = await ask({
    title: files ? `Stash ${plural(files.length, 'file')}` : 'Stash changes',
    fields: [
      { name: 'message', label: 'Message', placeholder: 'Optional' },
      { name: 'untracked', label: 'Include untracked files', type: 'checkbox', value: true },
      { name: 'keepIndex', label: 'Keep staged changes in the working tree', type: 'checkbox', value: false }
    ],
    actions: [{ id: 'ok', label: 'Stash', kind: 'primary' }]
  })
  if (!result) return
  const { message, untracked, keepIndex } = result.values
  await run(
    path,
    'Stashing',
    (api) =>
      api.stashPush({
        message: String(message ?? ''),
        untracked: untracked === true,
        keepIndex: keepIndex === true,
        ...(files && { paths: allPaths(files) })
      }),
    { success: 'Changes stashed' }
  )
}

export async function stashPop(path: string, stash?: StashInfo): Promise<void> {
  const target = stash ?? getRepo(path)?.meta.stashes[0]
  if (!target) return toast('info', 'There are no stashes')
  await run(path, 'Popping stash', (api) => api.stashApply(target.sha, true), { success: 'Stash restored' })
}

export async function stashApply(path: string, stash: StashInfo): Promise<void> {
  await run(path, 'Applying stash', (api) => api.stashApply(stash.sha, false), { success: 'Stash applied' })
}

export async function stashDrop(path: string, stash: StashInfo): Promise<void> {
  await run(path, 'Dropping stash', (api) => api.stashDrop(stash.sha), { success: 'Stash dropped' })
}
