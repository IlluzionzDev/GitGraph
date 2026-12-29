import type { RefInfo, RepoMeta } from '../../../shared/types'

let last: { refs: RefInfo[]; name: string | null; branch: RefInfo | undefined } | null = null

/** The branch that is checked out. Many parts of the interface ask, so the last answer is kept. */
export function currentBranch({ head, refs }: Pick<RepoMeta, 'head' | 'refs'>): RefInfo | undefined {
  if (last?.refs !== refs || last.name !== head.branch) {
    last = { refs, name: head.branch, branch: refs.find((r) => r.kind === 'local' && r.name === head.branch) }
  }
  return last.branch
}

/** The remote branch that a local one follows, if it has another name. Push asks before it goes there. */
export function otherUpstream({ remotes }: Pick<RepoMeta, 'remotes'>, { name, upstream }: RefInfo): string | null {
  return upstream && !remotes.some((remote) => upstream === `${remote.name}/${name}`) ? upstream : null
}
