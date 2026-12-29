import type { RepoApi } from '../../../../shared/ipc'
import type { GitErrorInfo, UndoResult } from '../../../../shared/types'
import { errorInfo, git } from '../../lib/api'
import { plural } from '../../lib/format'
import { refresh } from '../refresh'
import { WIP, getRepo, patchRepo, type Toast } from '../state'
import { ask, confirm, showError, toast } from '../ui'

interface RunOptions {
  /** Shown when it has worked, with an Undo button if it can be undone. */
  success?: string
  /** Shown instead when there was nothing to do. */
  unchanged?: string
  /** Set when this carries on with a merge, rebase or pick that had stopped. */
  resumes?: boolean
  /** When local changes are in the way, offers to stash them, try again and put them back. */
  offerStash?: boolean
  /** Returns true when the error has been dealt with. */
  onError?: (error: GitErrorInfo) => boolean | Promise<boolean>
}

/** Says so when another action is still running. */
export function isBusy(path: string): boolean {
  const busy = getRepo(path)?.busy
  if (busy) toast('info', `Still busy: ${busy}`)
  return Boolean(busy)
}

/** The last step that can be undone. Later ones have higher numbers. */
export const lastStep = (path: string): number => getRepo(path)?.meta.undo?.id ?? 0

/** An Undo button for the step that was added since then, if there is one. */
export function undoButton(path: string, since: number): Pick<Toast, 'action'> {
  const step = getRepo(path)?.meta.undo
  return step && step.id > since ? { action: { label: 'Undo', run: () => void undo(path, step.id) } } : {}
}

/** Runs a git action with a busy indicator, a refresh afterwards and consistent error messages. */
export async function run(
  path: string,
  label: string,
  work: (api: RepoApi) => Promise<unknown>,
  options: RunOptions = {}
): Promise<boolean> {
  if (isBusy(path)) return false
  const step = lastStep(path)
  const wasStopped = Boolean(getRepo(path)?.meta.operation) && !options.resumes
  patchRepo(path, { busy: label, progress: '' })
  let failure: { error: unknown } | null = null
  try {
    await work(git(path))
  } catch (error) {
    failure = { error }
  }
  await refresh(path)
  patchRepo(path, { busy: null, progress: '' })
  if (failure) {
    await explain(path, label, work, options, failure.error)
    return false
  }

  if (getRepo(path)?.meta.operation && !wasStopped) {
    toast('info', 'Stopped so you can edit this commit', { detail: 'Continue when you are done.' })
    return true
  }
  const undoing = undoButton(path, step)
  if (options.unchanged && !undoing.action) toast('info', options.unchanged)
  else if (options.success) toast('success', options.success, undoing)
  return true
}

/** Deals with an action that failed: by asking what to do, or by showing why. */
async function explain(
  path: string,
  label: string,
  work: (api: RepoApi) => Promise<unknown>,
  options: RunOptions,
  failure: unknown
): Promise<void> {
  const info = errorInfo(failure)
  if (await options.onError?.(info)) return
  const conflicts = getRepo(path)?.status.conflicts.length ?? 0
  if (info.code === 'conflict' && conflicts > 0) {
    patchRepo(path, { section: 'code', selection: [WIP], view: { kind: 'graph' } })
    toast('warning', `${plural(conflicts, 'file')} ${conflicts === 1 ? 'has' : 'have'} conflicts`, {
      detail: 'Resolve them in the panel on the right, then continue.'
    })
  } else if (info.code === 'dirty-worktree' && options.offerStash) await stashAndRetry(path, label, work, options)
  else if (info.code === 'identity') await askIdentity(path)
  else showError(failure)
}

async function stashAndRetry(
  path: string,
  label: string,
  work: (api: RepoApi) => Promise<unknown>,
  options: RunOptions
): Promise<void> {
  const body = 'GitGraph can stash your uncommitted changes, try again, then put them back.'
  if (!(await confirm('Your changes are in the way', body, 'Stash and try again'))) return
  const input = { message: `Before: ${label.toLowerCase()}`, untracked: true, keepIndex: false }
  if (!(await run(path, 'Stashing', (api) => api.stashPush(input)))) return
  const stash = getRepo(path)?.meta.stashes[0]
  const done = await run(path, label, work, { ...options, offerStash: false })
  if (done && stash) await run(path, 'Restoring your changes', (api) => api.stashApply(stash.sha, true))
  else toast('info', 'Your changes are saved as a stash', { detail: 'Pop it when you are ready.' })
}

function blockedByChanges(error: GitErrorInfo): boolean {
  if (error.code !== 'dirty-worktree') return false
  toast('warning', 'Commit or stash your changes first', { detail: 'This step would overwrite uncommitted work.' })
  return true
}

async function takeStep(path: string, label: string, verb: string, step: (api: RepoApi) => Promise<UndoResult>): Promise<void> {
  let result: UndoResult | null = null
  await run(path, label, async (api) => (result = await step(api)), { onError: blockedByChanges })
  // TypeScript does not see that the callback above sets it.
  const taken = result as UndoResult | null
  if (taken) toast(taken.note ? 'warning' : 'success', `${verb}: ${taken.label}`, taken.note ? { detail: taken.note } : {})
}

/** Takes back the last step. With an id, only if that is still the last one. */
export const undo = (path: string, id: number | null = null): Promise<void> =>
  takeStep(path, 'Undoing', 'Undid', (api) => api.undo(id))

export const redo = (path: string): Promise<void> => takeStep(path, 'Redoing', 'Redid', (api) => api.redo())

export async function askIdentity(path: string): Promise<void> {
  const current = await git(path).identity()
  const result = await ask({
    title: 'Set your name and email',
    body: 'Git records these on every commit you make.',
    fields: [
      { name: 'name', label: 'Name', value: current.name, validate: (v) => (v.trim() ? null : 'Enter your name') },
      { name: 'email', label: 'Email', value: current.email, validate: (v) => (v.trim() ? null : 'Enter your email') },
      { name: 'local', label: 'Only for this repository', type: 'checkbox', value: false }
    ],
    actions: [{ id: 'ok', label: 'Save', kind: 'primary' }]
  })
  if (!result) return
  const { name, email, local } = result.values
  await run(path, 'Saving', (api) => api.setIdentity({ name: String(name).trim(), email: String(email).trim() }, local ? 'local' : 'global'), {
    success: 'Name and email saved'
  })
}
