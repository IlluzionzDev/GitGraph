import type { PushInput } from '../../../../shared/ipc'
import type { PullMode, RefInfo, RemoteInfo } from '../../../../shared/types'
import { otherUpstream } from '../../lib/branches'
import { refNameProblem } from '../../lib/format'
import { getApp, getRepo, type Field, type RepoTab } from '../state'
import { ask, confirm, toast } from '../ui'
import { run } from './run'

export async function fetchAll(path: string, remote: string | null = null): Promise<void> {
  if (getRepo(path)?.meta.remotes.length === 0) return toast('info', 'This repository has no remotes')
  await run(path, `Fetching ${remote ?? 'all remotes'}`, (api) => api.fetch(remote), { success: 'Fetched' })
}

export async function pull(path: string, mode: PullMode = getApp().settings.pullMode): Promise<void> {
  const head = getRepo(path)?.meta.head
  await run(path, 'Pulling', (api) => api.pull(mode), {
    success: 'Pulled',
    unchanged: 'Already up to date',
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
}

type PushOptions = Pick<PushInput, 'force' | 'allow'>

const localBranch = (repo: RepoTab | null, name: string): RefInfo | undefined => repo?.meta.refs.find((r) => r.kind === 'local' && r.name === name)

export async function push(path: string, branch?: string, options: PushOptions = {}): Promise<void> {
  const repo = getRepo(path)
  const name = branch ?? repo?.meta.head.branch
  if (!repo || !name) return toast('info', 'Check out a branch before pushing')
  if (options.force) {
    const ref = localBranch(repo, name)
    const other = ref && otherUpstream(repo.meta, ref)
    const body = `This replaces the remote history of ${name}${other ? `, which follows ${other}` : ''}. It stops if the remote has commits that your branch never had.`
    if (!(await confirm(`Force push ${name}?`, body, 'Force push', 'danger'))) return
  }
  await sendBranch(path, name, options)
}

async function sendBranch(path: string, name: string, options: PushOptions): Promise<void> {
  await run(path, `Pushing ${name}`, (api) => api.push({ branch: name, ...options }), {
    success: `Pushed ${name}`,
    onError: async (error) => {
      if (error.code === 'no-upstream') {
        await publish(path, name)
        return true
      }
      if (error.code === 'other-name') {
        await chooseTarget(path, name, options.force)
        return true
      }
      if (error.code !== 'non-fast-forward' || options.force) return false
      const result = await ask({
        title: 'The remote has commits you do not have',
        body: `Pull them into ${name} first, or replace the remote history with yours.`,
        actions: [
          { id: 'force', label: 'Force push…', kind: 'danger' },
          { id: 'pull', label: 'Pull', kind: 'primary' }
        ]
      })
      if (result?.action === 'pull') await pull(path)
      if (result?.action === 'force') await push(path, name, { ...options, force: true })
      return true
    }
  })
}

/** Asks where a branch goes that follows one with another name, often because it was made from that. */
async function chooseTarget(path: string, name: string, force?: boolean): Promise<void> {
  const upstream = localBranch(getRepo(path), name)?.upstream
  if (!upstream) return publish(path, name)
  const effect = force ? 'its commits would replace the ones there' : 'its commits would be added there'
  const result = await ask({
    title: `Where should ${name} go?`,
    body: `It follows ${upstream}, so ${effect}. Publish it to give it a remote branch of its own.`,
    fields: [{ name: 'always', label: `Do not ask again for ${name}`, type: 'checkbox', value: false }],
    actions: [
      { id: 'upstream', label: `${force ? 'Force push' : 'Push'} to ${upstream}`, kind: force ? 'danger' : 'plain' },
      { id: 'publish', label: 'Publish…', kind: 'primary' }
    ]
  })
  if (result?.action === 'publish') await publish(path, name)
  if (result?.action === 'upstream') await sendBranch(path, name, { force, allow: { upstream, always: result.values.always === true } })
}

export async function publish(path: string, branch: string): Promise<void> {
  const repo = getRepo(path)
  const remotes = repo?.meta.remotes ?? []
  if (remotes.length === 0) {
    toast('info', 'Add a remote before pushing')
    return addRemote(path)
  }
  const upstream = localBranch(repo, branch)?.upstream
  const result = await ask({
    title: `Publish ${branch}`,
    body: upstream ? `It follows the new branch from then on, instead of ${upstream}.` : 'This branch is not on a remote yet.',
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
  const target = { remote: String(result.values.remote), name: String(result.values.name).trim(), track: true }
  await pushTo(path, branch, target, { success: `Published ${branch} to ${target.remote}` })
}

/** Pushes a branch to one place, whatever it follows. Returns whether its commits are there now. */
export async function pushTo(path: string, branch: string, target: { remote: string; name: string; track: boolean }, { force = false, success }: { force?: boolean; success?: string } = {}): Promise<boolean> {
  let forced = false
  const pushed = await run(path, `Pushing ${branch}`, (api) => api.push({ branch, publish: target, force }), {
    success,
    onError: async (error) => {
      if (error.code !== 'non-fast-forward' || force) return false
      const there = `${target.remote}/${target.name}`
      const body = `Pull them into ${branch} first, or replace the history of ${there} with yours.`
      if (await confirm(`${there} has commits that are not in ${branch}`, body, 'Force push', 'danger')) forced = await pushTo(path, branch, target, { force: true, success })
      return true
    }
  })
  return pushed || forced
}

const remoteFields = (repo: RepoTab, remote?: Pick<RemoteInfo, 'name' | 'fetchUrl'>): Field[] => {
  const taken = new Set(repo.meta.remotes.map((r) => r.name).filter((name) => name !== remote?.name))
  return [
    { name: 'name', label: 'Name', value: remote?.name ?? (taken.has('origin') ? '' : 'origin'), validate: (v) => refNameProblem(v.trim(), taken) },
    { name: 'url', label: 'URL', value: remote?.fetchUrl ?? '', placeholder: 'git@host:team/project.git', validate: (v) => (v.trim() ? null : 'Enter a URL') }
  ]
}

export async function addRemote(path: string, suggested?: Pick<RemoteInfo, 'name' | 'fetchUrl'>): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  const result = await ask({ title: 'Add a remote', fields: remoteFields(repo, suggested), actions: [{ id: 'ok', label: 'Add remote', kind: 'primary' }] })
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
