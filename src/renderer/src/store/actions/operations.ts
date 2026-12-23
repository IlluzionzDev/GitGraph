import { joinMessage, plural } from '../../lib/format'
import { getRepo } from '../state'
import { clearWarnings, confirm, toast } from '../ui'
import { run } from './run'

/** Warnings about conflicts no longer apply once the operation is over. */
function clearWhenOver(path: string): void {
  if (!getRepo(path)?.meta.operation) clearWarnings()
}

export async function continueOperation(path: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo?.meta.operation) return
  const { status, message, meta } = repo
  if (status.conflicts.length > 0) return toast('info', `Resolve ${plural(status.conflicts.length, 'conflicted file')} first`)
  const text = meta.operation?.kind === 'merge' && message ? joinMessage(message) : ''
  await run(path, 'Continuing', (api) => api.continueOperation(text || null), { success: 'All done', resumes: true })
  clearWhenOver(path)
}

export async function skipOperation(path: string): Promise<void> {
  await run(path, 'Skipping', (api) => api.skipOperation(), { success: 'All done', resumes: true })
  clearWhenOver(path)
}

export async function abortOperation(path: string): Promise<void> {
  const kind = getRepo(path)?.meta.operation?.kind
  if (!kind) return
  const body = 'Everything goes back to how it was before. Conflicts you have already resolved will be lost.'
  if (!(await confirm(`Abort the ${kind}?`, body, `Abort ${kind}`, 'danger'))) return
  await run(path, 'Aborting', (api) => api.abortOperation(), { success: `Aborted the ${kind}` })
  clearWhenOver(path)
}
