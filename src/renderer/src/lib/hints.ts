import type { FileChange, PullMode, RefInfo, RepoMeta } from '../../../shared/types'
import { currentBranch, otherUpstream } from './branches'
import { plural } from './format'

/** Tooltip texts that depend on the state of the repository. */

type State = Pick<RepoMeta, 'head' | 'refs' | 'remotes'>

/** What a pull does when both sides have new commits. */
const COMBINES: Record<PullMode, string> = {
  'ff-only': 'it asks how to combine them',
  merge: 'it adds a merge commit',
  rebase: 'yours go on top'
}

export function fetchHint({ remotes }: Pick<State, 'remotes'>, everyMinutes: number): string {
  if (remotes.length === 0) return 'This repository has no remotes yet. Add one in the left panel.'
  const every = everyMinutes === 60 ? 'hour' : everyMinutes === 1 ? 'minute' : `${everyMinutes} minutes`
  const automatic = everyMinutes > 0 ? ` Also runs by itself every ${every}.` : ''
  return `Downloads new commits and branches. Your own branches and files stay as they are.${automatic}`
}

export function pullHint(state: State, mode: PullMode): string {
  const { head, remotes } = state
  const branch = currentBranch(state)
  if (remotes.length === 0) return 'This repository has no remotes yet. Add one in the left panel.'
  if (!head.branch) return 'Check out a branch first. There is nothing to pull into.'
  if (!branch?.upstream) return `${head.branch} does not follow a remote branch yet. Push it first, or right-click it to set an upstream.`
  if (branch.upstreamGone) return `${branch.upstream} no longer exists on the remote.`
  if (branch.behind === 0) {
    return `Checks ${branch.upstream} for new commits and brings them into ${branch.name}. If you have new commits too, ${COMBINES[mode]}.`
  }
  const what = `Brings ${plural(branch.behind, 'commit')} from ${branch.upstream} into ${branch.name}.`
  return branch.ahead > 0 ? `${what} You have ${plural(branch.ahead, 'new commit')} too, so ${COMBINES[mode]}.` : what
}

export function pushHint(state: State): string {
  const { head, remotes } = state
  const branch = currentBranch(state)
  if (remotes.length === 0) return 'This repository has no remotes yet. Add one in the left panel.'
  if (!head.sha) return 'Make the first commit before you push.'
  if (!head.branch) return 'Check out a branch first.'
  if (!branch?.upstream) return `Publishes ${head.branch} to a remote for the first time.`
  if (otherUpstream(state, branch)) return `${branch.name} follows ${branch.upstream}. Asks where to push it, unless you chose that before.`
  if (branch.upstreamGone) return `${branch.upstream} no longer exists on the remote. This creates it again.`
  if (branch.behind > 0) return `${branch.upstream} has ${plural(branch.behind, 'commit')} that you do not have. Pull first.`
  if (branch.ahead > 0) return `Uploads ${plural(branch.ahead, 'commit')} from ${branch.name} to ${branch.upstream}.`
  return `${branch.upstream} already has all of your commits.`
}

/** Where a local branch stands compared to its remote copy. */
export function trackingHint(ref: RefInfo): string {
  if (ref.upstreamGone) return `${ref.upstream} no longer exists on the remote.`
  if (!ref.upstream) return 'Only on this computer.'
  const changes = [ref.ahead > 0 && `${ref.ahead} to push`, ref.behind > 0 && `${ref.behind} to pull`].filter(Boolean)
  return `Follows ${ref.upstream}: ${changes.join(', ') || 'up to date'}.`
}

/** Describes a branch or tag, and what the mouse can do with it. */
export function refHint(ref: RefInfo, isHead: boolean): string {
  if (ref.kind === 'tag') return 'Tag. Double-click to check out this version.'
  const lines: string[] = []
  if (isHead) lines.push('You are on this branch.')
  lines.push(ref.kind === 'remote' ? `Branch on ${ref.remote ?? 'a remote'}, as of the last fetch.` : trackingHint(ref))
  if (ref.worktree && !isHead) lines.push(`Checked out in ${ref.worktree}.`)
  lines.push(`${isHead ? '' : 'Double-click to check out. '}Drag it onto another branch to merge or rebase.`)
  return lines.join('\n')
}

export function discardHint(files: FileChange[]): string {
  const untracked = files.filter((f) => f.status === '?').length
  if (untracked === files.length) return `Moves ${files.length === 1 ? 'this new file' : 'these new files'} to the trash.`
  const back = 'Goes back to the last staged or committed version. You can undo this.'
  return untracked === 0 ? back : `${back} New files go to the trash.`
}
