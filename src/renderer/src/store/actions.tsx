import type { RepoApi } from '../../../shared/ipc'
import type {
  Commit,
  FileChange,
  GitErrorInfo,
  MergeMode,
  PullMode,
  RefInfo,
  RemoteInfo,
  ResetMode,
  StashInfo
} from '../../../shared/types'
import { app, errorInfo, git } from '../lib/api'
import { plural, refNameProblem, shortSha } from '../lib/format'
import { openRepo, refresh } from './repos'
import { EMPTY_DRAFT, WIP, getApp, getRepo, isDirty, patchRepo, setApp, type Field, type RepoTab } from './state'
import { ask, clearWarnings, confirm, showError, toast } from './ui'

interface RunOptions {
  success?: string
  /** Adds an Undo button to the success message. */
  undoable?: boolean
  /** When local changes are in the way, offers to stash them, try again and put them back. */
  offerStash?: boolean
  /** Returns true when the error has been dealt with. */
  onError?: (error: GitErrorInfo) => boolean | Promise<boolean>
}

/** Runs a git action with a busy indicator, a refresh afterwards and consistent error messages. */
export async function run(
  path: string,
  label: string,
  work: (api: RepoApi) => Promise<unknown>,
  options: RunOptions = {}
): Promise<boolean> {
  const { success, undoable, offerStash, onError } = options
  if (getRepo(path)?.busy) {
    toast('info', `Still busy: ${getRepo(path)?.busy}`)
    return false
  }
  patchRepo(path, { busy: label, progress: '' })
  let failure: unknown
  try {
    await work(git(path))
  } catch (error) {
    failure = error
  }
  await refresh(path)
  patchRepo(path, { busy: null, progress: '' })
  if (failure === undefined) {
    if (success) {
      toast('success', success, undoable ? { action: { label: 'Undo', run: () => void undo(path) } } : {})
    }
    return true
  }

  const info = errorInfo(failure)
  if (await onError?.(info)) return false
  if (info.code === 'conflict') {
    const count = getRepo(path)?.status.conflicts.length ?? 0
    if (count > 0) {
      patchRepo(path, { selection: [WIP], view: { kind: 'graph' } })
      toast('warning', `${plural(count, 'file')} ${count === 1 ? 'has' : 'have'} conflicts`, {
        detail: 'Resolve them in the panel on the right, then continue.'
      })
      return false
    }
  }
  if (info.code === 'dirty-worktree' && offerStash) {
    const body = 'GitGraph can stash your uncommitted changes, try again, then put them back.'
    if (!(await confirm('Your changes are in the way', body, 'Stash and try again'))) return false
    const input = { message: `Before: ${label.toLowerCase()}`, untracked: true, keepIndex: false }
    if (!(await run(path, 'Stashing', (api) => api.stashPush(input)))) return false
    const stash = getRepo(path)?.meta.stashes[0]
    const done = await run(path, label, work, { ...options, offerStash: false })
    if (done && stash) await run(path, 'Restoring your changes', (api) => api.stashApply(stash.sha, true))
    else toast('info', 'Your changes are saved as a stash', { detail: 'Pop it when you are ready.' })
    return done
  }
  if (info.code === 'identity') {
    await askIdentity(path)
    return false
  }
  showError(failure)
  return false
}

function blockedByChanges(error: GitErrorInfo): boolean {
  if (error.code !== 'dirty-worktree') return false
  toast('warning', 'Commit or stash your changes first', { detail: 'This step would overwrite uncommitted work.' })
  return true
}

export async function undo(path: string): Promise<void> {
  let label = ''
  if (await run(path, 'Undoing', async (api) => (label = await api.undo()), { onError: blockedByChanges })) toast('success', `Undid: ${label}`)
}

export async function redo(path: string): Promise<void> {
  let label = ''
  if (await run(path, 'Redoing', async (api) => (label = await api.redo()), { onError: blockedByChanges })) toast('success', `Redid: ${label}`)
}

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

// ---- Opening repositories --------------------------------------------------------------------------

export async function browseForRepo(): Promise<void> {
  const path = await app.pickDirectory('Open a repository')
  if (path) await openOrInit(path)
}

/** Opens a folder, offering to create a repository when it is not one yet. */
export async function openOrInit(path: string): Promise<void> {
  try {
    await app.openRepo(path)
  } catch (error) {
    if (errorInfo(error).code !== 'not-a-repo' || !/not a git repository/i.test(errorInfo(error).message)) return showError(error)
    const create = await confirm('This folder is not a git repository', path, 'Initialise repository here')
    if (!create) return
    try {
      await app.initRepo(path)
    } catch (initError) {
      return showError(initError)
    }
  }
  await openRepo(path)
}

export async function initRepo(): Promise<void> {
  const path = await app.pickDirectory('Choose a folder for the new repository')
  if (!path) return
  try {
    await app.initRepo(path)
    await openRepo(path)
  } catch (error) {
    showError(error)
  }
}

export async function cloneRepo(): Promise<void> {
  const { settings, info } = getApp()
  const result = await ask({
    title: 'Clone a repository',
    fields: [
      {
        name: 'url',
        label: 'Repository URL or path',
        placeholder: 'git@host:team/project.git',
        validate: (v) => (v.trim() ? null : 'Enter a URL or path')
      },
      {
        name: 'directory',
        label: 'Clone into',
        type: 'directory',
        value: settings.cloneDirectory || info?.home || '',
        hint: 'A folder named after the repository is created here.',
        validate: (v) => (v.trim() ? null : 'Choose a folder')
      }
    ],
    actions: [{ id: 'ok', label: 'Clone', kind: 'primary' }]
  })
  if (!result) return
  const directory = String(result.values.directory)
  setApp((state) => ({ clone: { text: 'Starting…' }, settings: { ...state.settings, cloneDirectory: directory } }))
  void app.saveSettings({ cloneDirectory: directory })
  try {
    const path = await app.clone(String(result.values.url), directory)
    setApp({ clone: null })
    await openRepo(path)
  } catch (error) {
    setApp({ clone: null })
    showError(error)
  }
}

// ---- Branches --------------------------------------------------------------------------------------

const names = (repo: RepoTab, kind: RefInfo['kind']): Set<string> =>
  new Set(repo.meta.refs.filter((r) => r.kind === kind).map((r) => r.name))

/** Offers to stash when local changes block a checkout. */
async function switchBranch(
  path: string,
  label: string,
  work: (api: RepoApi, changes: 'keep' | 'stash') => Promise<void>
): Promise<void> {
  await run(path, `Checking out ${label}`, (api) => work(api, 'keep'), {
    onError: async (error) => {
      if (error.code !== 'dirty-worktree') return false
      const stash = await confirm(
        'Your changes are in the way',
        `Checking out ${label} would overwrite uncommitted changes. GitGraph can stash them, switch, then put them back.`,
        'Stash and switch'
      )
      if (stash) await run(path, `Checking out ${label}`, (api) => work(api, 'stash'))
      return true
    }
  })
}

export function checkoutRef(path: string, ref: RefInfo): Promise<void> {
  if (ref.kind === 'tag') return checkoutCommit(path, ref.sha, ref.name)
  if (ref.kind === 'local') return switchBranch(path, ref.name, (api, changes) => api.checkout(ref.name, changes))
  const local = ref.name.slice((ref.remote?.length ?? -1) + 1)
  const repo = getRepo(path)
  const existing = repo?.meta.refs.find((r) => r.kind === 'local' && (r.name === local || r.upstream === ref.name))
  if (existing) return checkoutRef(path, existing)
  return switchBranch(path, local, (api, changes) => api.checkoutRemote(ref.name, local, changes))
}

export function checkoutCommit(path: string, sha: string, label = shortSha(sha)): Promise<void> {
  return switchBranch(path, label, (api, changes) => api.checkoutCommit(sha, changes))
}

export async function createBranch(path: string, start = 'HEAD', startLabel?: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = names(repo, 'local')
  const from = startLabel ?? (start === 'HEAD' ? (repo.meta.head.branch ?? 'HEAD') : shortSha(start))
  const result = await ask({
    title: 'Create a branch',
    body: `Starts at ${from}.`,
    fields: [
      { name: 'name', label: 'Branch name', placeholder: 'feature/name', validate: (v) => refNameProblem(v.trim(), taken) },
      { name: 'checkout', label: 'Check it out', type: 'checkbox', value: true }
    ],
    actions: [{ id: 'ok', label: 'Create branch', kind: 'primary' }]
  })
  if (!result) return
  const name = String(result.values.name).trim()
  await run(path, `Creating ${name}`, (api) => api.createBranch(name, start, result.values.checkout === true), {
    success: `Created ${name}`,
    undoable: true
  })
}

export async function renameBranch(path: string, ref: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = names(repo, 'local')
  const result = await ask({
    title: `Rename ${ref.name}`,
    fields: [{ name: 'name', label: 'New name', value: ref.name, validate: (v) => refNameProblem(v.trim(), taken) }],
    actions: [{ id: 'ok', label: 'Rename', kind: 'primary' }]
  })
  if (!result) return
  const name = String(result.values.name).trim()
  await run(path, `Renaming ${ref.name}`, (api) => api.renameBranch(ref.name, name), {
    success: `Renamed to ${name}`,
    undoable: true
  })
}

export async function deleteBranch(path: string, ref: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  if (ref.kind === 'remote') {
    const name = ref.name.slice(ref.remote!.length + 1)
    const body = `This deletes ${name} on ${ref.remote} for everyone. It cannot be undone from GitGraph.`
    if (!(await confirm(`Delete ${ref.name}?`, body, 'Delete from remote', 'danger'))) return
    await run(path, `Deleting ${ref.name}`, (api) => api.deleteRemoteBranch(ref.remote!, name), { success: `Deleted ${ref.name}` })
    return
  }
  const upstream = repo.meta.refs.find((r) => r.kind === 'remote' && r.name === ref.upstream)
  const result = await ask({
    title: `Delete ${ref.name}?`,
    fields: upstream ? [{ name: 'remote', label: `Also delete ${upstream.name} from the remote`, type: 'checkbox', value: false }] : [],
    actions: [{ id: 'ok', label: 'Delete branch', kind: 'danger' }]
  })
  if (!result) return
  const remove = (force: boolean) =>
    run(path, `Deleting ${ref.name}`, (api) => api.deleteBranch(ref.name, force), {
      success: `Deleted ${ref.name}`,
      undoable: true,
      onError: async (error) => {
        if (error.code !== 'not-merged') return false
        const body = `${ref.name} has commits that are not on its upstream or the current branch.`
        if (await confirm('This branch is not fully merged', body, 'Delete anyway', 'danger')) deleted = await remove(true)
        return true
      }
    })
  let deleted = false
  deleted = (await remove(false)) || deleted
  if (deleted && upstream && result.values.remote) {
    const name = upstream.name.slice(upstream.remote!.length + 1)
    await run(path, `Deleting ${upstream.name}`, (api) => api.deleteRemoteBranch(upstream.remote!, name), {
      success: `Deleted ${upstream.name}`
    })
  }
}

export async function setUpstream(path: string, ref: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const remotes = repo.meta.refs.filter((r) => r.kind === 'remote')
  const result = await ask({
    title: `Upstream for ${ref.name}`,
    fields: [
      {
        name: 'upstream',
        label: 'Track',
        type: 'select',
        value: ref.upstream ?? '',
        options: [{ value: '', label: 'Nothing' }, ...remotes.map((r) => ({ value: r.name, label: r.name }))]
      }
    ],
    actions: [{ id: 'ok', label: 'Save', kind: 'primary' }]
  })
  if (!result) return
  await run(path, 'Setting upstream', (api) => api.setUpstream(ref.name, String(result.values.upstream) || null))
}

export async function merge(path: string, source: string, target: string, mode: MergeMode = 'default'): Promise<void> {
  const label = mode === 'squash' ? 'Squashed' : 'Merged'
  await run(path, `Merging ${source}`, (api) => api.merge(source, target, mode), {
    offerStash: true,
    success: `${label} ${source} into ${target}`,
    undoable: mode !== 'squash'
  })
}

export async function rebase(path: string, onto: string, branch: string): Promise<void> {
  await run(path, `Rebasing ${branch}`, (api) => api.rebase(onto, branch), {
    success: `Rebased ${branch} onto ${onto}`,
    undoable: true
  })
}

export async function fastForward(path: string, branch: string, to: string): Promise<void> {
  await run(path, `Fast-forwarding ${branch}`, (api) => api.fastForward(branch, to), {
    offerStash: true,
    success: `${branch} is now at ${to}`,
    undoable: true
  })
}

// ---- Commits ---------------------------------------------------------------------------------------

export async function cherryPick(path: string, commits: Commit[], commit: boolean): Promise<void> {
  const oldestFirst = commits
    .toSorted((a, b) => (getRepo(path)?.rowOf.get(b.sha) ?? 0) - (getRepo(path)?.rowOf.get(a.sha) ?? 0))
    .map((c) => c.sha)
  const label = commits.length === 1 ? shortSha(commits[0]!.sha) : plural(commits.length, 'commit')
  await run(path, `Cherry-picking ${label}`, (api) => api.cherryPick(oldestFirst, commit), {
    offerStash: true,
    success: `Cherry-picked ${label}`,
    undoable: commit
  })
}

export async function revert(path: string, commit: Commit): Promise<void> {
  await run(path, 'Reverting', (api) => api.revert(commit.sha), {
    offerStash: true,
    success: `Reverted ${shortSha(commit.sha)}`,
    undoable: true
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
    success: `Reset ${branch} to ${shortSha(sha)}`,
    undoable: true
  })
}

export async function createTag(path: string, sha: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = names(repo, 'tag')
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
    success: `Created tag ${name}`,
    undoable: true
  })
}

export async function deleteTag(path: string, ref: RefInfo): Promise<void> {
  await run(path, `Deleting ${ref.name}`, (api) => api.deleteTag(ref.name), {
    success: `Deleted tag ${ref.name}`,
    undoable: true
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

export async function exportPatch(path: string, commit: Commit): Promise<void> {
  try {
    const text = await git(path).patchText(commit.sha)
    const slug = commit.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50)
    if (await app.saveText(`${shortSha(commit.sha)}-${slug}.patch`, text)) toast('success', 'Patch saved')
  } catch (error) {
    showError(error)
  }
}

export async function applyPatchFile(path: string): Promise<void> {
  const file = await app.pickFile('Choose a patch file')
  if (file) await run(path, 'Applying patch', (api) => api.applyPatchFile(file), { success: 'Patch applied' })
}

// ---- Working tree ----------------------------------------------------------------------------------

const allPaths = (files: FileChange[]): string[] => files.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path]))

const staging = new Map<string, Promise<void>>()

/** Staging is quick and frequent, so it skips the busy indicator. A commit waits for it to finish. */
function quietly(path: string, work: (api: RepoApi) => Promise<void>): Promise<void> {
  const job = (async () => {
    try {
      await work(git(path))
    } catch (error) {
      showError(error)
    }
    await refresh(path, 'files')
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
  await quietly(path, (api) => api.applyPatch(patch, target, file))
  if (target === 'discard') {
    await refresh(path)
    toast('success', 'Discarded', { action: { label: 'Undo', run: () => void undo(path) } })
  }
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
    success: `Discarded ${plural(files.length, 'file')}`,
    undoable: tracked.length > 0
  })
}

export async function ignore(path: string, pattern: string): Promise<void> {
  await run(path, 'Updating .gitignore', (api) => api.ignore(pattern), { success: `Added ${pattern} to .gitignore` })
}

export async function commitStaged(path: string, options: { stageAll?: boolean; push?: boolean } = {}): Promise<void> {
  await staging.get(path)
  const repo = getRepo(path)
  if (!repo) return
  const { draft, status, meta } = repo
  const message = [draft.summary.trim(), draft.body.trim()].filter(Boolean).join('\n\n')
  if (meta.operation) return continueOperation(path)
  if (!message) {
    toast('info', 'Write a commit message first')
    focusCommitMessage(path)
    return
  }
  if (options.stageAll) await stageAll(path)
  else if (status.staged.length === 0 && !draft.amend) return toast('info', 'Stage some changes first')

  const done = await run(
    path,
    draft.amend ? 'Amending commit' : 'Committing',
    (api) => api.commit({ message, amend: draft.amend, noVerify: draft.noVerify }),
    { success: draft.amend ? 'Commit amended' : 'Committed', undoable: true }
  )
  if (!done) return
  patchRepo(path, { draft: EMPTY_DRAFT })
  if (options.push) await push(path)
}

export function focusCommitMessage(path: string): void {
  setApp({ details: true })
  patchRepo(path, (repo) => ({ selection: [WIP], view: repo.view.kind === 'diff' ? repo.view : { kind: 'graph' } }))
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-commit-summary]')?.focus())
}

export async function setAmend(path: string, amend: boolean): Promise<void> {
  if (!amend) return patchRepo(path, { draft: EMPTY_DRAFT })
  patchRepo(path, ({ draft }) => ({ draft: { ...draft, amend } }))
  const repo = getRepo(path)
  if (!repo?.meta.head.sha || repo.draft.summary || repo.draft.body) return
  const [summary = '', ...body] = (await git(path).headMessage()).split('\n')
  patchRepo(path, ({ draft }) => ({ draft: { ...draft, summary, body: body.join('\n').trim() } }))
}

// ---- Operations in progress ------------------------------------------------------------------------

export async function continueOperation(path: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo?.meta.operation) return
  if (repo.status.conflicts.length > 0) {
    return toast('info', `Resolve ${plural(repo.status.conflicts.length, 'conflicted file')} first`)
  }
  const message = [repo.draft.summary.trim(), repo.draft.body.trim()].filter(Boolean).join('\n\n')
  const done = await run(path, 'Continuing', (api) => api.continueOperation(message || null))
  if (done) patchRepo(path, { draft: EMPTY_DRAFT })
  if (done && !getRepo(path)?.meta.operation) {
    clearWarnings()
    toast('success', 'All done')
  }
}

export async function skipOperation(path: string): Promise<void> {
  await run(path, 'Skipping', (api) => api.skipOperation())
}

export async function abortOperation(path: string): Promise<void> {
  const kind = getRepo(path)?.meta.operation?.kind
  if (!kind) return
  const body = 'Everything goes back to how it was before. Conflicts you have already resolved will be lost.'
  if (!(await confirm(`Abort the ${kind}?`, body, `Abort ${kind}`, 'danger'))) return
  if (await run(path, 'Aborting', (api) => api.abortOperation(), { success: `Aborted the ${kind}` })) {
    clearWarnings()
    patchRepo(path, { draft: EMPTY_DRAFT })
  }
}

// ---- Stashes ---------------------------------------------------------------------------------------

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
    { success: 'Changes stashed', undoable: keepIndex !== true }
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
  await run(path, 'Dropping stash', (api) => api.stashDrop(stash.sha), { success: 'Stash dropped', undoable: true })
}

// ---- Remotes ---------------------------------------------------------------------------------------

export async function fetchAll(path: string, remote: string | null = null): Promise<void> {
  if (getRepo(path)?.meta.remotes.length === 0) return toast('info', 'This repository has no remotes')
  await run(path, `Fetching ${remote ?? 'all remotes'}`, (api) => api.fetch(remote), { success: 'Fetched' })
}

export async function pull(path: string, mode: PullMode = getApp().settings.pullMode): Promise<void> {
  const head = getRepo(path)?.meta.head
  const before = head?.sha
  const done = await run(path, 'Pulling', (api) => api.pull(mode), {
    offerStash: true,
    onError: async (error) => {
      if (error.code === 'no-upstream') {
        toast('info', `${head?.branch ?? 'HEAD'} does not track a remote branch`, { detail: 'Push it first, or set an upstream from the branch menu.' })
        return true
      }
      if (error.code !== 'non-fast-forward') return false
      const result = await ask({
        title: 'Your branch and its remote have both moved on',
        body: 'Merge keeps both histories and adds a merge commit. Rebase replays your commits on top of the remote ones.',
        actions: [
          { id: 'merge', label: 'Merge', kind: 'plain' },
          { id: 'rebase', label: 'Rebase', kind: 'primary' }
        ]
      })
      if (result) await pull(path, result.action as PullMode)
      return true
    }
  })
  if (done) toast('success', getRepo(path)?.meta.head.sha === before ? 'Already up to date' : 'Pulled')
}

export async function push(path: string, branch?: string, force = false): Promise<void> {
  const name = branch ?? getRepo(path)?.meta.head.branch
  if (!name) return toast('info', 'Check out a branch before pushing')
  if (force) {
    const body = `This replaces the remote history of ${name}. It stops if the remote has commits that your branch never had.`
    if (!(await confirm(`Force push ${name}?`, body, 'Force push', 'danger'))) return
  }
  await run(path, `Pushing ${name}`, (api) => api.push({ branch: name, force }), {
    success: `Pushed ${name}`,
    onError: async (error) => {
      if (error.code === 'no-upstream') {
        await publish(path, name)
        return true
      }
      if (error.code !== 'non-fast-forward' || force) return false
      const result = await ask({
        title: 'The remote has commits you do not have',
        body: `Pull them into ${name} first, or replace the remote history with yours.`,
        actions: [
          { id: 'force', label: 'Force push…', kind: 'danger' },
          { id: 'pull', label: 'Pull', kind: 'primary' }
        ]
      })
      if (result?.action === 'pull') await pull(path)
      if (result?.action === 'force') await push(path, name, true)
      return true
    }
  })
}

export async function publish(path: string, branch: string): Promise<void> {
  const remotes = getRepo(path)?.meta.remotes ?? []
  if (remotes.length === 0) {
    toast('info', 'Add a remote before pushing')
    return addRemote(path)
  }
  const result = await ask({
    title: `Publish ${branch}`,
    body: 'This branch is not on a remote yet.',
    fields: [
      {
        name: 'remote',
        label: 'Remote',
        type: 'select',
        value: remotes.find((r) => r.name === 'origin')?.name ?? remotes[0]!.name,
        options: remotes.map((r) => ({ value: r.name, label: r.name }))
      },
      { name: 'name', label: 'Remote branch name', value: branch, validate: (v) => refNameProblem(v.trim()) }
    ],
    actions: [{ id: 'ok', label: 'Publish', kind: 'primary' }]
  })
  if (!result) return
  const target = { remote: String(result.values.remote), name: String(result.values.name).trim() }
  await run(path, `Publishing ${branch}`, (api) => api.push({ branch, publish: target }), {
    success: `Published ${branch} to ${target.remote}`
  })
}

const remoteFields = (repo: RepoTab, remote?: RemoteInfo): Field[] => {
  const taken = new Set(repo.meta.remotes.map((r) => r.name).filter((name) => name !== remote?.name))
  return [
    { name: 'name', label: 'Name', value: remote?.name ?? (taken.has('origin') ? '' : 'origin'), validate: (v) => refNameProblem(v.trim(), taken) },
    { name: 'url', label: 'URL', value: remote?.fetchUrl ?? '', placeholder: 'git@host:team/project.git', validate: (v) => (v.trim() ? null : 'Enter a URL') }
  ]
}

export async function addRemote(path: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const result = await ask({ title: 'Add a remote', fields: remoteFields(repo), actions: [{ id: 'ok', label: 'Add remote', kind: 'primary' }] })
  if (!result) return
  const [name, url] = [String(result.values.name).trim(), String(result.values.url).trim()]
  const added = await run(path, `Adding ${name}`, (api) => api.addRemote(name, url))
  if (added) await fetchAll(path, name)
}

export async function editRemote(path: string, remote: RemoteInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const result = await ask({ title: `Edit ${remote.name}`, fields: remoteFields(repo, remote), actions: [{ id: 'ok', label: 'Save', kind: 'primary' }] })
  if (!result) return
  const [name, url] = [String(result.values.name).trim(), String(result.values.url).trim()]
  await run(path, 'Saving remote', (api) => api.editRemote(remote.name, name, url), { success: `Saved ${name}` })
}

export async function removeRemote(path: string, remote: RemoteInfo): Promise<void> {
  const body = 'Its remote-tracking branches are removed from this repository. The remote itself is not changed.'
  if (!(await confirm(`Remove ${remote.name}?`, body, 'Remove remote', 'danger'))) return
  await run(path, `Removing ${remote.name}`, (api) => api.removeRemote(remote.name), { success: `Removed ${remote.name}` })
}

// ---- Worktrees and submodules ----------------------------------------------------------------------

export async function addWorktree(path: string, ref?: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = names(repo, 'local')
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
