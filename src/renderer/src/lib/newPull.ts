import type { NewChanges, Project, PullForm } from '../../../shared/provider'
import type { RefInfo } from '../../../shared/types'

/** The branch that a new pull request is about, as the provider will see it. */
export interface Head {
  project: Project
  /** Its name there. */
  branch: string
  /** What is there now. Null when it was never pushed. */
  published: RefInfo | null
  /** The last commit that the pull request gets. */
  sha: string
  /** The local branch that has to be pushed first. Null when everything is there already. */
  push: string | null
}

/** The name of a branch on its remote, or here for a local one. */
export const branchName = (ref: RefInfo): string => (ref.kind === 'remote' ? ref.name.slice(ref.remote!.length + 1) : ref.name)

/**
 * Finds where a branch is on the provider, or where it goes. That is always under its own name: what
 * a branch follows can also be the one that it was started from, and nobody wants to push to that.
 */
export function headOf(ref: RefInfo, refs: RefInfo[], projects: Project[], target: Project, to: string | null): Head | null {
  const on = (remote: string | undefined): Project | undefined => projects.find((project) => project.remote === remote)
  if (ref.kind === 'remote') {
    const project = on(ref.remote)
    return project ? { project, branch: branchName(ref), published: ref, sha: ref.sha, push: null } : null
  }
  const pushed = refs.filter((one) => one.kind === 'remote' && on(one.remote) && branchName(one) === ref.name)
  const followed = refs.find((one) => one.kind === 'remote' && one.name === ref.upstream)?.remote
  // In a fork that is where changes go, while the project itself is often called upstream.
  const order = [to, followed, 'origin', target.remote, ...pushed.map((one) => one.remote)]
  const published = order.flatMap((remote) => pushed.find((one) => one.remote === remote) ?? [])[0] ?? null
  const project = on(published?.remote) ?? on(to ?? undefined) ?? on('origin') ?? target
  // Someone else may have added commits. Those are part of it, and there is nothing to push.
  const isBehind = published !== null && ref.upstream === published.name && ref.ahead === 0
  if (published && (isBehind || published.sha === ref.sha)) return { project, branch: ref.name, published, sha: published.sha, push: null }
  return { project, branch: ref.name, published, sha: ref.sha, push: ref.name }
}

/** The branches of the project that changes can go into, and the one to start with. */
export function basesOf(refs: RefInfo[], target: Project, form: PullForm): { bases: RefInfo[]; base: RefInfo | null } {
  const bases = refs.filter((ref) => ref.kind === 'remote' && ref.remote === target.remote)
  const named = (name: string | null): RefInfo | undefined => bases.find((ref) => branchName(ref) === name)
  return { bases, base: named(form.defaultBranch) ?? named('main') ?? named('master') ?? null }
}

/** Branches that can have changes: local ones, and those on a remote that are not here as well. */
export function headsOf(refs: RefInfo[], projects: Project[]): { local: RefInfo[]; remote: RefInfo[] } {
  const local = refs.filter((ref) => ref.kind === 'local')
  const here = new Set(local.map((ref) => ref.name))
  const remotes = new Set(projects.map((project) => project.remote))
  return { local, remote: refs.filter((ref) => ref.kind === 'remote' && remotes.has(ref.remote!) && !here.has(branchName(ref))) }
}

/** A title to start with: the only commit, or else the name of the branch in words. */
export function suggestTitle(branch: string, { commits, total }: Pick<NewChanges, 'commits' | 'total'>): string {
  if (total === 0) return ''
  if (total === 1) return commits[0]!.subject
  const name = branch.slice(branch.lastIndexOf('/') + 1)
  // The number of a ticket is written with its dash.
  const ticket = /^[A-Z][A-Z\d]+-\d+(?=[-_]|$)/.exec(name)?.[0] ?? ''
  const words = name.slice(ticket.length).replace(/[-_]+/g, ' ').trim()
  return ticket ? `${ticket} ${words}`.trim() : words.charAt(0).toUpperCase() + words.slice(1)
}

/** The template that a project uses when nobody chooses one. Others only make sense when they are picked. */
export const usualTemplate = ({ templates }: PullForm): string | null =>
  (templates.length === 1 ? templates[0] : templates.find(({ name }) => /^pull_request_template\b/i.test(name)))?.name ?? null

/** A description to start with: what the only commit says, and the template of the project. */
export function suggestBody({ message, total }: Pick<NewChanges, 'message' | 'total'>, form: PullForm, template: string | null): string {
  return [total === 1 ? message.trim() : '', form.templates.find(({ name }) => name === template)?.text ?? ''].filter(Boolean).join('\n\n')
}
