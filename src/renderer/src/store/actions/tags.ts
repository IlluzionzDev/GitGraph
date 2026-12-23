import type { RefInfo } from '../../../../shared/types'
import { refNameProblem, shortSha } from '../../lib/format'
import { getRepo } from '../state'
import { ask, confirm } from '../ui'
import { namesOf } from './names'
import { run } from './run'

export async function createTag(path: string, sha: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = namesOf(repo, 'tag')
  const result = await ask({
    title: 'Create a tag',
    body: `Points at ${sha === 'HEAD' ? 'the current commit' : shortSha(sha)}.`,
    fields: [
      { name: 'name', label: 'Tag name', placeholder: 'v1.0.0', validate: (v) => refNameProblem(v.trim(), taken) },
      { name: 'message', label: 'Message', type: 'textarea', hint: 'Optional. Adding one makes an annotated tag.' }
    ],
    actions: [{ id: 'ok', label: 'Create tag', kind: 'primary' }]
  })
  if (!result) return
  const name = String(result.values.name).trim()
  await run(path, `Creating ${name}`, (api) => api.createTag(name, sha, String(result.values.message ?? '')), {
    success: `Created tag ${name}`
  })
}

export async function deleteTag(path: string, ref: RefInfo): Promise<void> {
  await run(path, `Deleting ${ref.name}`, (api) => api.deleteTag(ref.name), {
    success: `Deleted tag ${ref.name}`
  })
}

export async function deleteRemoteTag(path: string, remote: string, name: string): Promise<void> {
  const body = `This deletes the tag on ${remote} for everyone. It cannot be undone from GitGraph.`
  if (!(await confirm(`Delete ${name} from ${remote}?`, body, 'Delete from remote', 'danger'))) return
  await run(path, `Deleting ${name}`, (api) => api.deleteRemoteTag(remote, name), { success: `Deleted ${name} from ${remote}` })
}

export async function pushTag(path: string, remote: string, name: string): Promise<void> {
  await run(path, `Pushing ${name}`, (api) => api.pushTag(remote, name), { success: `Pushed ${name} to ${remote}` })
}
