import { useCallback, useMemo } from 'react'
import type { Project, ProviderApi, PullDetails, Versioned } from '../../../shared/provider'
import { app, hosted } from '../lib/api'
import { live, useLive, type Live } from '../lib/live'
import { EMPTY_PULL_DRAFT, getApp, getRepo, patchRepo, useRepo, useRepoPath, type Hosted, type PullDraft, type PullPlace, type Section } from './state'
import { onTabClosed } from './tabs'

/** A project, seen from the repository that is open. */
export interface Host {
  path: string
  project: Project
  api: ProviderApi
  /** What the keys of everything that is read from it start with. */
  key: string
}

const keyOf = (path: string, project: Project): string => `${path}\0${project.slug}\0`
onTabClosed((path) => live.clear(`${path}\0`))

const never = (): number => Infinity

/** The projects that the remotes lead to. Null while that is looked up. */
export function useProjects(): Project[] | null {
  const loaded = useRepo((r) => r.versions !== null)
  const remotes = useRepo((r) => r.meta.remotes)
  const wanted = loaded ? remotes : null
  const load = async (): Promise<Versioned<Project[] | null>> => ({ version: '', value: wanted && (await app.projects(wanted)) })
  return useLive(`projects:${JSON.stringify(wanted)}`, load, never).value
}

/** The project that is shown. Null when there is none. */
export function useHost(projects: Project[] | null): Host | null {
  const path = useRepoPath()
  const slug = useRepo((r) => r.hosted.slug)
  const project = projects?.find((one) => one.slug === slug) ?? projects?.[0]
  return useMemo(() => (project ? { path, project, api: hosted(path, project), key: keyOf(path, project) } : null), [path, project])
}

/** Reads from a project for as long as this is on screen. */
export function useHosted<T>(
  { key, api }: Host,
  what: string,
  load: (api: ProviderApi, known: string | null) => Promise<Versioned<T>>,
  every: (value: T | null) => number
): Live<T> {
  return useLive(key + what, (known) => load(api, known), every)
}

/** How many rows of each list have been asked for. */
const counts = new Map<string, number>()
onTabClosed((path) => {
  for (const key of counts.keys()) if (key.startsWith(`${path}\0`)) counts.delete(key)
})

/** Reads a list that grows when someone comes near its end. */
export function useList<T>(
  host: Host,
  what: string,
  load: (api: ProviderApi, count: number, known: string | null) => Promise<Versioned<T>>,
  every: (value: T | null) => number
) {
  const key = host.key + what
  const loaded = useHosted(host, what, (api, known) => load(api, counts.get(key) ?? 0, known), every)
  const readTo = useCallback(
    (count: number) => {
      if (count <= (counts.get(key) ?? 0)) return
      counts.set(key, count)
      void live.refresh(key)
    },
    [key]
  )
  return { ...loaded, readTo }
}

const SECOND = 1000

// ---- Keys, which the actions use to change and refresh what is on screen ---------------------------

export const pullKey = (number: number): string => `pull:${number}:`
export const details = (number: number): string => `${pullKey(number)}details`
export const viewed = (number: number): string => `${pullKey(number)}viewed`
export const conversation = (number: number): string => `${pullKey(number)}conversation`
/** Starts like the lists, because it changes together with them. */
export const pullsFrom = (slug: string, branch: string): string => `pulls:from:${slug}:${branch}`

export const usePull = (host: Host, number: number): Live<PullDetails> =>
  useHosted(host, details(number), (api, known) => api.pull(number, known), (pull) => {
    // GitHub starts to work this out when it is asked, and is done a moment later.
    if (pull?.merge === 'unknown' && (pull.state === 'open' || pull.state === 'draft')) return 3 * SECOND
    return pull?.checks === 'queued' || pull?.checks === 'running' ? 10 * SECOND : 15 * SECOND
  })

export const useConversation = (host: Host, number: number) =>
  useHosted(host, conversation(number), (api, known) => api.conversation(number, known), () => 15 * SECOND)

export const useViewed = (host: Host, number: number) =>
  useHosted(host, viewed(number), (api, known) => api.viewedFiles(number, known), () => 60 * SECOND)

// ---- Where someone is ------------------------------------------------------------------------------

export function patchHosted(path: string, patch: Partial<Hosted> | ((hosted: Hosted) => Partial<Hosted>)): void {
  patchRepo(path, (repo) => ({ hosted: { ...repo.hosted, ...(typeof patch === 'function' ? patch(repo.hosted) : patch) } }))
}

export function showSection(path: string, section: Section): void {
  const repo = getRepo(path)
  if (!repo) return
  // Clicking on the section that is open goes back to its list.
  if (repo.section === section) patchHosted(path, section === 'pulls' ? { pull: null, newPull: null } : {})
  patchRepo(path, { section })
}

export function openPull(path: string, number: number, place: Partial<PullPlace> = {}): void {
  patchHosted(path, ({ pull }) => ({
    newPull: null,
    pull: { ...(pull?.number === number ? pull : { number, tab: 'overview', file: null, commit: null }), thread: null, ...place }
  }))
  patchRepo(path, { section: 'pulls' })
}

/** Opens the page for a new pull request, for the current branch unless another one is given. */
export function writePull(path: string, branch?: string): void {
  const current = getRepo(path)?.meta.head.branch
  const head = branch ?? (current ? `refs/heads/${current}` : '')
  patchHosted(path, ({ newPull }) => ({
    pull: null,
    newPull: newPull?.head === head ? newPull : { head, tab: 'overview', file: null, commit: null }
  }))
  patchRepo(path, { section: 'pulls' })
}

/** Keeps what someone fills in with the branch it is about, so that a look elsewhere does not lose it. */
export function patchDraft(path: string, head: string, patch: Partial<PullDraft>): void {
  patchHosted(path, ({ pullDrafts }) => ({ pullDrafts: { ...pullDrafts, [head]: { ...(pullDrafts[head] ?? EMPTY_PULL_DRAFT), ...patch } } }))
}

/** Goes on with another branch. Text that was typed comes along, unless there is some for that branch already. */
export function changeHead(path: string, from: string, to: string): void {
  patchHosted(path, ({ newPull, pullDrafts: { [from]: old, ...others } }) => ({
    newPull: newPull && { ...newPull, head: to, file: null, commit: null },
    pullDrafts: old ? { ...others, ...(others[to] ? { [from]: old } : { [to]: old }) } : others
  }))
}

export function openPipeline(path: string, id: number | null, job: number | null = null): void {
  patchHosted(path, { pipeline: id === null ? null : { id, job } })
  patchRepo(path, { section: 'pipelines' })
}

/** Reads everything that is on screen again. */
export function refreshHosted(path: string): Promise<void> {
  return live.refresh(`${path}\0`)
}

/** Starts over after someone signed in or out. */
export const forgetHosted = (): void => {
  for (const path of getApp().tabs) live.clear(`${path}\0`)
  live.clear('account')
}

/** Who is signed in. The app knows this itself, once GitHub has said it along with something else. */
export const useAccount = () =>
  useLive('account', async () => ({ version: '', value: await app.account('github') }), (account) => (!account ? 5 * SECOND : account.login ? Infinity : SECOND))
