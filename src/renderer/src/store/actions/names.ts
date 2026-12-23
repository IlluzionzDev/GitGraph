import type { RefInfo } from '../../../../shared/types'
import type { RepoTab } from '../state'

/** Names that are taken, for checking a new one. */
export const namesOf = (repo: RepoTab, kind: RefInfo['kind']): Set<string> =>
  new Set(repo.meta.refs.filter((r) => r.kind === kind).map((r) => r.name))
