import type { Commit, FileChange, RefInfo, RemoteInfo, StashInfo, WorktreeInfo } from '../../../shared/types'
import { app } from '../lib/api'
import { ignorePattern, plural, shortSha, splitPath } from '../lib/format'
import * as actions from './actions'
import { writePull } from './hosting'
import { setSolo, setView, toggleHidden } from './navigate'
import { openRepo } from './tabs'
import { getApp, getRepo, type MenuItem } from './state'
import { copy, showError } from './ui'

const isMac = navigator.platform.startsWith('Mac')
const REVEAL = isMac ? 'Reveal in Finder' : 'Show in file manager'

const DETACHED = 'Shows the files as they were then. You will not be on a branch, so create one before you commit.'
const INTERACTIVE = 'Lets you reorder, combine, reword or drop the commits first.'

const attempt = (work: Promise<unknown>): void => void work.catch(showError)

/** Actions for combining one branch with another. Used by menus and by dragging branches. */
export function combineItems(path: string, source: RefInfo, target: RefInfo): MenuItem[] {
  const items: MenuItem[] = []
  const from = source.name
  const to = target.name
  if (target.kind === 'local') {
    items.push(
      { label: `Merge ${from} into ${to}`, hint: `Brings the commits of ${from} into ${to}. Adds a merge commit only if ${to} has new commits of its own.`, run: () => void actions.merge(path, from, to) },
      { label: `Merge ${from} into ${to}, always with a merge commit`, hint: `Keeps it visible in the history that ${from} was a separate branch.`, run: () => void actions.merge(path, from, to, 'no-ff') },
      { label: `Squash ${from} into ${to}`, hint: `Stages every change of ${from} on ${to}, for you to commit as one.`, run: () => void actions.merge(path, from, to, 'squash') },
      { label: `Fast-forward ${to} to ${from}`, hint: `Moves ${to} forward to the same commit as ${from}. Only works if ${to} has no new commits of its own.`, run: () => void actions.fastForward(path, to, from) }
    )
  }
  if (source.kind === 'local') {
    items.push('separator', { label: `Rebase ${from} onto ${to}`, hint: `Puts the commits of ${from} on top of ${to}. This rewrites them, so avoid it for commits that others already use.`, run: () => void actions.rebase(path, to, from) })
    if (getRepo(path)?.meta.head.branch === from) {
      items.push({
        label: `Interactive rebase ${from} onto ${to}…`,
        hint: INTERACTIVE,
        run: () => setView(path, { kind: 'rebase', base: target.sha, baseLabel: to })
      })
    }
  }
  if (source.kind === 'local' && target.kind === 'remote' && target.name === source.upstream) {
    items.push('separator', { label: `Push ${from} to ${to}`, run: () => void actions.push(path, from, { allow: { upstream: to, always: false } }) })
  }
  return items
}

export function refMenu(path: string, ref: RefInfo): MenuItem[] {
  const repo = getRepo(path)
  if (!repo) return []
  const { head, remotes, refs } = repo.meta
  const isHead = ref.kind === 'local' && head.branch === ref.name
  const current = refs.find((r) => r.kind === 'local' && r.name === head.branch)
  const items: MenuItem[] = [{ heading: ref.name }]

  if (!isHead) items.push({ label: ref.kind === 'tag' ? `Checkout ${ref.name} (detached)` : `Checkout ${ref.name}`, hint: ref.kind === 'tag' ? DETACHED : undefined, run: () => void actions.checkoutRef(path, ref) })
  if (ref.kind === 'local') {
    items.push({ label: ref.upstream && !ref.upstreamGone ? 'Push' : 'Publish…', run: () => void actions.push(path, ref.name) })
    if (isHead) {
      items.push({ label: 'Pull', disabled: !ref.upstream, run: () => void actions.pull(path) })
      items.push({ label: 'Force push…', hint: 'Replaces the remote history with yours. Stops if the remote has commits that this branch never had.', danger: true, disabled: !ref.upstream, run: () => void actions.push(path, ref.name, { force: true }) })
    } else if (ref.upstream && ref.behind > 0) {
      items.push({ label: `Fast-forward to ${ref.upstream}`, disabled: ref.ahead > 0, run: () => void actions.fastForward(path, ref.name, ref.upstream!) })
    }
  }
  if (ref.kind !== 'tag' && remotes.length > 0) {
    items.push({ label: 'New pull request…', hint: `Asks for ${ref.name} to be merged into another branch on GitHub.`, run: () => writePull(path, ref.full) })
  }
  if (!isHead && current) items.push('separator', ...combineItems(path, ref, current).filter((i) => i !== 'separator').slice(0, 3))
  if (!isHead && current && ref.kind !== 'tag') {
    items.push(
      { label: `Rebase ${current.name} onto ${ref.name}`, hint: `Puts the commits of ${current.name} on top of ${ref.name}. This rewrites them, so avoid it for commits that others already use.`, run: () => void actions.rebase(path, ref.name, current.name) },
      { label: `Interactive rebase ${current.name} onto ${ref.name}…`, hint: INTERACTIVE, run: () => setView(path, { kind: 'rebase', base: ref.sha, baseLabel: ref.name }) }
    )
  }
  items.push('separator', { label: 'Create branch here…', run: () => void actions.createBranch(path, ref.sha, ref.name) })
  if (ref.kind !== 'tag') items.push({ label: 'Create tag here…', run: () => void actions.createTag(path, ref.sha) })
  if (ref.kind === 'local') {
    items.push(
      { label: 'Add worktree for this branch…', hint: ref.worktree ? `Already checked out in ${ref.worktree}.` : 'Checks it out in its own folder, so you can work on both branches at once.', disabled: Boolean(ref.worktree), run: () => void actions.addWorktree(path, ref) },
      { label: 'Set upstream…', hint: 'Chooses the remote branch that Pull and Push use. Push asks first if it has another name.', run: () => void actions.setUpstream(path, ref) },
      { label: 'Rename…', run: () => void actions.renameBranch(path, ref) }
    )
  }
  if (ref.kind === 'tag') {
    for (const { name } of remotes) items.push({ label: `Push tag to ${name}`, run: () => void actions.pushTag(path, name, ref.name) })
  }
  items.push(
    'separator',
    { label: repo.hidden.includes(ref.full) ? 'Show in graph' : 'Hide from graph', run: () => toggleHidden(path, [ref.full]) },
    repo.solo.length > 0
      ? { label: 'Show all branches', run: () => setSolo(path, []) }
      : { label: 'Show only this in graph', hint: 'Hides the other branches until you show them again. Nothing is deleted.', run: () => setSolo(path, [ref.full]) },
    { label: 'Copy name', run: () => void copy(ref.name, ref.name) },
    'separator'
  )
  if (ref.kind === 'tag') {
    items.push({ label: 'Delete tag', danger: true, run: () => void actions.deleteTag(path, ref) })
    for (const { name } of remotes) items.push({ label: `Delete tag from ${name}…`, danger: true, run: () => void actions.deleteRemoteTag(path, name, ref.name) })
  } else items.push({ label: 'Delete…', hint: isHead ? 'You are on this branch. Check out another one to delete it.' : undefined, danger: true, disabled: isHead, run: () => void actions.deleteBranch(path, ref) })
  return items
}

export function commitMenu(path: string, commits: Commit[]): MenuItem[] {
  const repo = getRepo(path)
  if (!repo || commits.length === 0) return []
  if (commits.length > 1) {
    const count = plural(commits.length, 'commit')
    return [
      { heading: count },
      { label: `Cherry-pick ${count}`, run: () => void actions.cherryPick(path, commits, true) },
      { label: 'Cherry-pick without committing', run: () => void actions.cherryPick(path, commits, false) },
      'separator',
      { label: 'Copy SHAs', run: () => void copy(commits.map((c) => c.sha).join('\n'), count) }
    ]
  }
  const commit = commits[0]!
  if (commit.stash !== undefined) return stashMenu(path, repo.meta.stashes.find((s) => s.sha === commit.sha))
  const branch = repo.meta.head.branch ?? 'HEAD'
  const isHead = repo.meta.head.sha === commit.sha
  const parent = commit.parents[0]
  return [
    { heading: `${shortSha(commit.sha)} ${commit.subject}` },
    { label: 'Checkout this commit (detached)', hint: DETACHED, disabled: isHead && repo.meta.head.detached, run: () => void actions.checkoutCommit(path, commit.sha) },
    { label: 'Create branch here…', run: () => void actions.createBranch(path, commit.sha) },
    { label: 'Create tag here…', run: () => void actions.createTag(path, commit.sha) },
    'separator',
    { label: 'Cherry-pick', hint: `Copies this commit onto ${branch}.`, disabled: isHead, run: () => void actions.cherryPick(path, [commit], true) },
    { label: 'Cherry-pick without committing', hint: 'Copies only its changes, and leaves them staged.', disabled: isHead, run: () => void actions.cherryPick(path, [commit], false) },
    { label: 'Revert', hint: 'Adds a new commit that takes back what this one did.', run: () => void actions.revert(path, commit) },
    'separator',
    {
      label: `Reset ${branch} to here`,
      submenu: [
        { label: 'Soft: keep changes staged', hint: `Moves ${branch} here. The changes of later commits become staged.`, run: () => void actions.reset(path, commit.sha, 'soft') },
        { label: 'Mixed: keep changes unstaged', hint: `Moves ${branch} here. The changes of later commits stay in your files, unstaged.`, run: () => void actions.reset(path, commit.sha, 'mixed') },
        { label: 'Hard: discard changes', hint: `Moves ${branch} here and makes your files match. Later commits and uncommitted changes go away. You can undo this.`, danger: true, run: () => void actions.reset(path, commit.sha, 'hard') }
      ]
    },
    { label: `Rebase ${branch} onto this commit`, hint: `Puts the commits of ${branch} on top of this one. This rewrites them, so avoid it for commits that others already use.`, disabled: isHead, run: () => void actions.rebase(path, commit.sha, branch) },
    {
      label: 'Interactive rebase from here…',
      hint: INTERACTIVE,
      disabled: !parent,
      run: () => setView(path, { kind: 'rebase', base: parent!, baseLabel: shortSha(parent!) })
    },
    'separator',
    { label: 'Copy SHA', run: () => void copy(commit.sha, shortSha(commit.sha)) },
    { label: 'Copy message', run: () => void copy(commit.subject, 'message') },
    { label: 'Save as patch…', hint: commit.parents.length > 1 ? 'A merge has no changes of its own. Save the commits that were merged instead.' : 'Writes this commit to a file that others can apply.', disabled: commit.parents.length > 1, run: () => void actions.exportPatch(path, commit) }
  ]
}

export function stashMenu(path: string, stash: StashInfo | undefined): MenuItem[] {
  if (!stash) return []
  return [
    { heading: stash.message },
    { label: 'Apply and keep', hint: 'Brings the changes back and leaves the stash in the list.', run: () => void actions.stashApply(path, stash) },
    { label: 'Pop', hint: 'Brings the changes back and removes the stash.', run: () => void actions.stashPop(path, stash) },
    { label: 'Create branch from its base…', run: () => void actions.createBranch(path, stash.parent) },
    'separator',
    { label: 'Drop', hint: 'Deletes the stash without applying it. You can undo this.', danger: true, run: () => void actions.stashDrop(path, stash) }
  ]
}

export function wipMenu(path: string): MenuItem[] {
  const repo = getRepo(path)
  if (!repo) return []
  return [
    { label: 'Stage all changes', disabled: repo.status.unstaged.length === 0, run: () => void actions.stageAll(path) },
    { label: 'Unstage all changes', disabled: repo.status.staged.length === 0, run: () => void actions.unstageAll(path) },
    { label: 'Stash changes…', run: () => void actions.stashPush(path) },
    'separator',
    { label: 'Discard all unstaged changes…', danger: true, disabled: repo.status.unstaged.length === 0, run: () => void actions.discard(path, repo.status.unstaged) }
  ]
}

export function remoteMenu(path: string, remote: RemoteInfo): MenuItem[] {
  const refs = getRepo(path)?.meta.refs.filter((r) => r.remote === remote.name).map((r) => r.full) ?? []
  return [
    { heading: remote.name },
    { label: 'Fetch', run: () => void actions.fetchAll(path, remote.name) },
    { label: 'Show or hide its branches in graph', disabled: refs.length === 0, run: () => toggleHidden(path, refs) },
    'separator',
    { label: 'Copy URL', run: () => void copy(remote.fetchUrl, 'URL') },
    { label: 'Edit…', run: () => void actions.editRemote(path, remote) },
    { label: 'Remove…', danger: true, run: () => void actions.removeRemote(path, remote) }
  ]
}

export function worktreeMenu(path: string, tree: WorktreeInfo): MenuItem[] {
  return [
    { heading: tree.branch ?? shortSha(tree.sha) },
    { label: 'Open in a tab', disabled: tree.isCurrent, run: () => void openRepo(tree.path) },
    { label: REVEAL, run: () => attempt(app.reveal(tree.path)) },
    { label: 'Copy path', run: () => void copy(tree.path, 'path') },
    'separator',
    { label: 'Remove…', danger: true, disabled: tree.isMain || tree.isCurrent, run: () => void actions.removeWorktree(path, tree.path) }
  ]
}

/** File actions. `rev` is the commit being viewed, or null for the working tree. */
export function fileMenu(
  path: string,
  files: FileChange[],
  origin: 'staged' | 'unstaged' | 'conflict' | { rev: string }
): MenuItem[] {
  const file = files[0]
  if (!file) return []
  const single = files.length === 1
  const full = `${path}/${file.path}`
  const items: MenuItem[] = [{ heading: single ? file.path : plural(files.length, 'file') }]
  if (origin === 'unstaged') {
    items.push(
      { label: 'Stage', run: () => void actions.stage(path, files) },
      { label: 'Stash…', run: () => void actions.stashPush(path, files) },
      { label: 'Discard changes…', danger: true, run: () => void actions.discard(path, files) }
    )
    if (single && file.status === '?') {
      const { dir, name } = splitPath(file.path)
      const extension = name.includes('.', 1) ? name.slice(name.lastIndexOf('.')) : null
      const patterns = [`/${ignorePattern(file.path)}`, ...(dir ? [`/${ignorePattern(dir)}`] : []), ...(extension ? [`*${ignorePattern(extension)}`] : [])]
      items.push({ label: 'Ignore', submenu: patterns.map((p) => ({ label: p, run: () => void actions.ignore(path, p) })) })
    }
  }
  if (origin === 'staged') items.push({ label: 'Unstage', run: () => void actions.unstage(path, files) })
  if (!single) return items
  // A stash keeps its untracked files in a commit of their own.
  const rev = typeof origin === 'object' ? (file.stashTree ?? origin.rev) : null
  // Commits only know the file by the name it had before.
  const committed = rev === null ? (file.oldPath ?? file.path) : file.path
  if (file.status !== '?') {
    items.push(
      'separator',
      { label: 'File history', hint: 'Lists every commit that changed this file.', run: () => setView(path, { kind: 'history', path: committed, rev }) },
      { label: 'Blame', hint: 'Shows who last changed each line, and in which commit.', disabled: file.status === 'D', run: () => setView(path, { kind: 'blame', path: file.path, rev }) }
    )
  }
  if (rev) {
    items.push({
      label: `Restore this version (${shortSha(rev)})`,
      hint: 'Puts the file back to how it was in this commit. You can undo this.',
      disabled: file.status === 'D',
      run: () =>
        void actions.run(path, 'Restoring file', (api) => api.restoreFile(rev, file.path), {
          success: `Restored ${file.path}`,
          unchanged: `${file.path} is already like that`
        })
    })
  }
  items.push(
    'separator',
    { label: 'Open in editor', run: () => attempt(app.openInEditor(full)) },
    { label: 'Open with default app', run: () => attempt(app.openWithSystem(full)) },
    { label: REVEAL, run: () => attempt(app.reveal(full)) },
    { label: 'Copy path', run: () => void copy(file.path, 'path') }
  )
  return items
}

export function pullMenu(path: string): MenuItem[] {
  const { pullMode } = getApp().settings
  const mark = (mode: string, label: string): string => (pullMode === mode ? `${label} (default)` : label)
  return [
    { label: 'Fetch all', run: () => void actions.fetchAll(path) },
    'separator',
    { label: mark('ff-only', 'Pull, fast-forward only'), hint: 'Takes the new commits if you have none of your own. Otherwise asks how to combine them.', run: () => void actions.pull(path, 'ff-only') },
    { label: mark('merge', 'Pull with merge'), hint: 'Adds a merge commit if you have new commits too.', run: () => void actions.pull(path, 'merge') },
    { label: mark('rebase', 'Pull with rebase'), hint: 'If you have new commits too, puts them on top of the remote ones.', run: () => void actions.pull(path, 'rebase') }
  ]
}
