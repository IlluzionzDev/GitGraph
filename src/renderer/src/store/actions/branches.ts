import type { RepoApi } from '../../../../shared/ipc'
import type { MergeMode, RefInfo } from '../../../../shared/types'
import { refNameProblem, shortSha } from '../../lib/format'
import { getRepo, type RepoTab } from '../state'
import { ask, confirm } from '../ui'
import { namesOf } from './names'
import { run } from './run'

/** Offers to stash when local changes block a checkout. */
export async function switchBranch(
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

export async function checkoutRef(path: string, ref: RefInfo): Promise<void> {
  if (ref.kind === 'tag') return checkoutCommit(path, ref.sha, ref.name)
  if (ref.kind === 'local') return switchBranch(path, ref.name, (api, changes) => api.checkout(ref.name, changes))
  const local = ref.name.slice((ref.remote?.length ?? -1) + 1)
  const repo = getRepo(path)
  if (!repo) return
  const branches = repo.meta.refs.filter((r) => r.kind === 'local')
  const same = branches.find((r) => r.name === local)
  const tracking = same?.upstream === ref.name ? same : branches.find((r) => r.upstream === ref.name)
  // A branch without an upstream is most likely meant to be this one. Git thinks so too.
  const existing = tracking ?? (same?.upstream ? undefined : same)
  if (existing) return checkoutRef(path, existing)
  const name = same ? await askLocalName(repo, ref.name, local) : local
  if (name) await switchBranch(path, name, (api, changes) => api.checkoutRemote(ref.name, name, changes))
}

/** Asks what to call a branch whose name is in use for one that follows another remote. */
async function askLocalName(repo: RepoTab, remote: string, taken: string): Promise<string | null> {
  const names = namesOf(repo, 'local')
  const result = await ask({
    title: `Checkout ${remote}`,
    body: `${taken} already exists and follows another remote branch, so this one needs a different name.`,
    fields: [{ name: 'name', label: 'Branch name', value: remote.replaceAll('/', '-'), validate: (v) => refNameProblem(v.trim(), names) }],
    actions: [{ id: 'ok', label: 'Checkout', kind: 'primary' }]
  })
  return result && String(result.values.name).trim()
}

export function checkoutCommit(path: string, sha: string, label = shortSha(sha)): Promise<void> {
  return switchBranch(path, label, (api, changes) => api.checkoutCommit(sha, changes))
}

export async function createBranch(path: string, start = 'HEAD', startLabel?: string): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = namesOf(repo, 'local')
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
    success: `Created ${name}`
  })
}

export async function renameBranch(path: string, ref: RefInfo): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const taken = namesOf(repo, 'local')
  const result = await ask({
    title: `Rename ${ref.name}`,
    fields: [{ name: 'name', label: 'New name', value: ref.name, validate: (v) => refNameProblem(v.trim(), taken) }],
    actions: [{ id: 'ok', label: 'Rename', kind: 'primary' }]
  })
  if (!result) return
  const name = String(result.values.name).trim()
  await run(path, `Renaming ${ref.name}`, (api) => api.renameBranch(ref.name, name), {
    success: `Renamed to ${name}`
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
    ...(mode !== 'squash' && { unchanged: `${target} already has everything in ${source}` })
  })
}

export async function rebase(path: string, onto: string, branch: string): Promise<void> {
  await run(path, `Rebasing ${branch}`, (api) => api.rebase(onto, branch), {
    success: `Rebased ${branch} onto ${onto}`,
    unchanged: `${branch} is already on top of ${onto}`
  })
}

export async function fastForward(path: string, branch: string, to: string): Promise<void> {
  await run(path, `Fast-forwarding ${branch}`, (api) => api.fastForward(branch, to), {
    offerStash: true,
    success: `${branch} is now at ${to}`,
    unchanged: `${branch} is already at ${to}`
  })
}
