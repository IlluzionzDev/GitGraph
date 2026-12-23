import type { Commit, ResetMode } from '../../../../shared/types'
import { app, git } from '../../lib/api'
import { plural, shortSha } from '../../lib/format'
import { getRepo, isDirty } from '../state'
import { confirm, showError, toast } from '../ui'
import { run } from './run'

export async function cherryPick(path: string, commits: Commit[], commit: boolean): Promise<void> {
  const oldestFirst = commits
    .toSorted((a, b) => (getRepo(path)?.rowOf.get(b.sha) ?? 0) - (getRepo(path)?.rowOf.get(a.sha) ?? 0))
    .map((c) => c.sha)
  const label = commits.length === 1 ? shortSha(commits[0]!.sha) : plural(commits.length, 'commit')
  await run(path, `Cherry-picking ${label}`, (api) => api.cherryPick(oldestFirst, commit), {
    offerStash: true,
    success: `Cherry-picked ${label}`
  })
}

export async function revert(path: string, commit: Commit): Promise<void> {
  await run(path, 'Reverting', (api) => api.revert(commit.sha), {
    offerStash: true,
    success: `Reverted ${shortSha(commit.sha)}`
  })
}

export async function reset(path: string, sha: string, mode: ResetMode): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const branch = repo.meta.head.branch ?? 'HEAD'
  if (mode === 'hard' && isDirty(repo)) {
    const body = `${branch} moves to ${shortSha(sha)} and changes to tracked files are removed. You can undo this.`
    if (!(await confirm('Discard uncommitted changes?', body, 'Hard reset', 'danger'))) return
  }
  await run(path, `Resetting ${branch}`, (api) => api.reset(sha, mode), {
    success: `Reset ${branch} to ${shortSha(sha)}`
  })
}

export async function exportPatch(path: string, commit: Commit): Promise<void> {
  try {
    const patch = await git(path).exportPatch(commit.sha)
    const slug = commit.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50)
    if (await app.saveFile(`${shortSha(commit.sha)}-${slug}.patch`, patch)) toast('success', 'Patch saved')
  } catch (error) {
    showError(error)
  }
}

export async function applyPatchFile(path: string): Promise<void> {
  const file = await app.pickFile('Choose a patch file')
  if (file) await run(path, 'Applying patch', (api) => api.applyPatchFile(file), { success: 'Patch applied' })
}
