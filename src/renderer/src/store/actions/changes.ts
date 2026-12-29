import type { RepoApi } from '../../../../shared/ipc'
import type { FileChange } from '../../../../shared/types'
import { git } from '../../lib/api'
import { joinMessage, plural, splitMessage } from '../../lib/format'
import { refresh, stopAmending } from '../refresh'
import { EMPTY_DRAFT, WIP, getRepo, patchRepo, setApp } from '../state'
import { confirm, showError, toast } from '../ui'
import { continueOperation } from './operations'
import { push } from './remotes'
import { lastStep, run, undoButton } from './run'

/** Both names of a renamed file, because git sees a rename as a deleted and an added file. */
export const allPaths = (files: FileChange[]): string[] => files.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path]))

const staging = new Map<string, Promise<boolean>>()

/**
 * Staging is quick and frequent, so it skips the busy indicator. A commit waits for it to finish.
 * Returns false when it failed.
 */
function quietly(path: string, work: (api: RepoApi) => Promise<void>): Promise<boolean> {
  const job = (async () => {
    let worked = true
    try {
      await work(git(path))
    } catch (error) {
      worked = false
      showError(error)
    }
    await refresh(path, 'files')
    return worked
  })().finally(() => {
    if (staging.get(path) === job) staging.delete(path)
  })
  staging.set(path, job)
  return job
}

export const stage = (path: string, files: FileChange[]) => quietly(path, (api) => api.stage(allPaths(files)))
export const unstage = (path: string, files: FileChange[]) => quietly(path, (api) => api.unstage(allPaths(files)))
export const stageAll = (path: string) => quietly(path, (api) => api.stageAll())
export const unstageAll = (path: string) => quietly(path, (api) => api.unstageAll())

export async function applyLines(
  path: string,
  patch: string | null,
  target: 'stage' | 'unstage' | 'discard',
  file: string
): Promise<void> {
  if (!patch) return
  const step = lastStep(path)
  const worked = await quietly(path, (api) => api.applyPatch(patch, target, file))
  if (!worked || target !== 'discard') return
  await refresh(path)
  toast('success', 'Discarded', undoButton(path, step))
}

export async function discard(path: string, files: FileChange[]): Promise<void> {
  if (files.length === 0) return
  const tracked = files.filter((f) => f.status !== '?').map((f) => f.path)
  const untracked = files.filter((f) => f.status === '?').map((f) => f.path)
  const title = files.length === 1 ? `Discard changes in ${files[0]!.path}?` : `Discard changes in ${files.length} files?`
  const body = [
    tracked.length > 0 && 'Tracked files go back to their last staged or committed version. You can undo this.',
    untracked.length > 0 && `${plural(untracked.length, 'untracked file')} will move to the trash.`
  ].filter(Boolean)
  if (!(await confirm(title, body.join(' '), 'Discard changes', 'danger'))) return
  await run(path, 'Discarding changes', (api) => api.discard(tracked, untracked), {
    success: `Discarded ${plural(files.length, 'file')}`
  })
}

export async function ignore(path: string, pattern: string): Promise<void> {
  await run(path, 'Updating .gitignore', (api) => api.ignore(pattern), { success: `Added ${pattern} to .gitignore` })
}

export async function commitStaged(path: string, options: { stageAll?: boolean; push?: boolean } = {}): Promise<void> {
  await staging.get(path)
  if (!getRepo(path)?.meta.operation && !joinMessage(getRepo(path)?.draft ?? EMPTY_DRAFT)) {
    toast('info', 'Write a commit message first')
    focusCommitMessage(path)
    return
  }
  if (options.stageAll && !(await stageAll(path))) return
  const repo = getRepo(path)
  if (!repo) return
  if (repo.meta.operation) return continueOperation(path)
  const { amend, noVerify } = repo.draft
  if (repo.status.staged.length === 0 && !amend) return toast('info', 'Stage some changes first')

  const message = joinMessage(repo.draft)
  const done = await run(path, amend ? 'Amending commit' : 'Committing', (api) => api.commit({ message, amend, noVerify }), {
    success: amend ? 'Commit amended' : 'Committed'
  })
  if (!done) return
  // Hooks can take a while. Keep what was written for the next commit in the meantime.
  patchRepo(path, ({ draft }) => ({ draft: joinMessage(draft) === message ? EMPTY_DRAFT : stopAmending(draft) }))
  if (options.push) await push(path)
}

export function focusCommitMessage(path: string): void {
  setApp({ details: true })
  patchRepo(path, (repo) => ({ section: 'code', selection: [WIP], view: repo.view.kind === 'diff' ? repo.view : { kind: 'graph' } }))
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-commit-summary]')?.focus())
}

export async function setAmend(path: string, on: boolean): Promise<void> {
  if (!on) return patchRepo(path, ({ draft }) => ({ draft: stopAmending(draft) }))
  const amend = getRepo(path)?.meta.head.sha
  if (!amend) return
  patchRepo(path, ({ draft }) => ({ draft: { ...draft, amend } }))
  const message = await git(path).headMessage().catch(() => '')
  patchRepo(path, ({ draft }) => {
    if (draft.amend !== amend || draft.summary || draft.body) return {}
    const parts = splitMessage(message)
    return { draft: { ...draft, ...parts, loaded: joinMessage(parts) } }
  })
}
