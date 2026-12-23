/**
 * Keeps a loaded history up to date without reading it again from the start.
 *
 * Git lists commits by date, starting from the tips. That list can be continued from the parents
 * that have not been listed yet, and updated by merging in the commits that only new tips lead to.
 */

import type { Commit, LogQuery, RepoMeta, RepoSnapshot } from './types'

type HistoryUpdate = NonNullable<RepoSnapshot['history']>

/** The commits the graph starts from: every branch and tag that is shown, stashes, and HEAD. */
export function visibleTips(
  { refs, head, stashes }: Pick<RepoMeta, 'refs' | 'head' | 'stashes'>,
  { hidden, solo }: Pick<LogQuery, 'hidden' | 'solo'>
): Set<string> {
  const only = new Set(solo)
  const without = new Set(hidden)
  const tips = new Set<string>()
  for (const ref of refs) if (only.size > 0 ? only.has(ref.full) : !without.has(ref.full)) tips.add(ref.sha)
  if (only.size === 0) {
    if (head.sha) tips.add(head.sha)
    for (const stash of stashes) tips.add(stash.sha)
  }
  return tips
}

export interface History {
  /** Children always come before their parents. */
  commits: Commit[]
  rowOf: ReadonlyMap<string, number>
}

function numberRows(commits: Commit[]): Map<string, number> {
  const rowOf = new Map<string, number>()
  for (let row = 0; row < commits.length; row++) rowOf.set(commits[row]!.sha, row)
  return rowOf
}

/** Numbers the rows, and moves commits whose dates put them above their own children. */
function indexHistory(commits: Commit[]): History {
  const rowOf = numberRows(commits)
  const wrong = commits.some((commit, row) => commit.parents.some((parent) => (rowOf.get(parent) ?? row) < row))
  if (!wrong) return { commits, rowOf }
  const ordered = childrenFirst(commits, rowOf)
  return { commits: ordered, rowOf: numberRows(ordered) }
}

/** Orders commits by date like `git log --date-order`: newest first, but never before a child. */
function childrenFirst(commits: Commit[], rowOf: ReadonlyMap<string, number>): Commit[] {
  const waitingFor = new Uint32Array(commits.length)
  for (const { parents } of commits) {
    for (const parent of parents) {
      const row = rowOf.get(parent)
      if (row !== undefined) waitingFor[row]!++
    }
  }
  // A binary heap of rows. Rows with the same date keep their order.
  const heap: number[] = []
  const before = (a: number, b: number): boolean => {
    const newer = commits[a]!.commitDate - commits[b]!.commitDate
    return newer > 0 || (newer === 0 && a < b)
  }
  const swap = (a: number, b: number): void => {
    const row = heap[a]!
    heap[a] = heap[b]!
    heap[b] = row
  }
  const push = (row: number): void => {
    let at = heap.push(row) - 1
    while (at > 0) {
      const parent = (at - 1) >> 1
      if (!before(heap[at]!, heap[parent]!)) break
      swap(at, parent)
      at = parent
    }
  }
  const pop = (): number => {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length === 0) return top
    heap[0] = last
    for (let at = 0; ; ) {
      const left = at * 2 + 1
      let next = at
      if (left < heap.length && before(heap[left]!, heap[next]!)) next = left
      if (left + 1 < heap.length && before(heap[left + 1]!, heap[next]!)) next = left + 1
      if (next === at) return top
      swap(at, next)
      at = next
    }
  }

  waitingFor.forEach((children, row) => children === 0 && push(row))
  const ordered: Commit[] = []
  while (heap.length > 0) {
    const commit = commits[pop()]!
    ordered.push(commit)
    for (const parent of commit.parents) {
      const row = rowOf.get(parent)
      if (row !== undefined && --waitingFor[row]! === 0) push(row)
    }
  }
  return ordered
}

export interface LoadedHistory extends History {
  /** Whether it goes on further back than what is loaded. */
  hasMore: boolean
}

/** Applies what a snapshot says about the history. `tips` are the commits the graph starts from now. */
export function applyHistory(old: LoadedHistory, update: HistoryUpdate, tips: Iterable<string>): LoadedHistory {
  if (update.kind === 'replace') return { ...indexHistory(update.commits), hasMore: update.hasMore }
  return { ...indexHistory(updateHistory(old.commits, update.commits, tips, old.hasMore)), hasMore: old.hasMore }
}

/** Adds a page from further back. */
export const appendHistory = (old: History, page: Commit[], hasMore: boolean): LoadedHistory => ({
  ...indexHistory([...old.commits, ...page]),
  hasMore
})

/** Where to go on reading: the tips and parents that are not loaded yet. */
export function openEnds({ commits, rowOf }: History, tips: Iterable<string>): string[] {
  const ends = new Set<string>()
  for (const tip of tips) if (!rowOf.has(tip)) ends.add(tip)
  for (const { parents } of commits) for (const parent of parents) if (!rowOf.has(parent)) ends.add(parent)
  return [...ends]
}

/**
 * Merges in the commits that only the new tips lead to, and drops those that no tip leads to any
 * more. The result is what reading the same number of commits again would give.
 */
function updateHistory(loaded: Commit[], added: Commit[], tips: Iterable<string>, hasMore: boolean): Commit[] {
  const reachable = new Set(tips)
  const isNew = new Set(added.map((commit) => commit.sha))
  const keep = (commit: Commit): boolean => {
    if (!reachable.has(commit.sha)) return false
    for (const parent of commit.parents) reachable.add(parent)
    return true
  }
  // New commits are never parents of older ones, so going through them first sees every child
  // before its parents.
  const fresh = added.filter(keep)
  const old = loaded.filter((commit) => !isNew.has(commit.sha) && keep(commit))
  if (fresh.length === 0) return old

  const rowOf = new Map<string, number>()
  const parents = new Set(fresh.flatMap((commit) => commit.parents))
  old.forEach((commit, row) => parents.has(commit.sha) && rowOf.set(commit.sha, row))
  /** The row in `old` that each new commit goes in front of. */
  const places: number[] = []
  const firstNotNewer = (date: number): number => {
    let [low, high] = [0, old.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (old[middle]!.commitDate > date) low = middle + 1
      else high = middle
    }
    return low
  }
  let limit = old.length
  for (let i = fresh.length - 1; i >= 0; i--) {
    const commit = fresh[i]!
    const parentRows = commit.parents.map((parent) => rowOf.get(parent) ?? old.length)
    limit = Math.min(limit, firstNotNewer(commit.commitDate), ...parentRows)
    places[i] = limit
  }

  const merged: Commit[] = []
  let row = 0
  fresh.forEach((commit, i) => {
    while (row < places[i]!) merged.push(old[row++]!)
    // Commits older than everything loaded so far belong to a later page.
    if (places[i]! < old.length || !hasMore || old.length === 0) merged.push(commit)
  })
  while (row < old.length) merged.push(old[row++]!)
  return merged
}
