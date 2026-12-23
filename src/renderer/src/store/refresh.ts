import { layoutGraph } from '../../../shared/graph'
import { appendHistory, applyHistory, openEnds, visibleTips } from '../../../shared/history'
import { FIRST_PAGE, type Commit, type DiffSource, type RepoSnapshot } from '../../../shared/types'
import { errorInfo, git } from '../lib/api'
import { joinMessage } from '../lib/format'
import { WIP, getRepo, hasWipRow, isDirty, patchRepo, workingSource, type Draft, type RepoTab, type View } from './state'
import { showError } from './ui'

/** The most commits to read at once while scrolling. */
const LARGE_PAGE = 30_000

type RefreshKind = 'all' | 'files'
const running = new Map<string, { again: RefreshKind | null; done: Promise<void> }>()
/** The last problem shown for each repository, which would otherwise come back with every refresh. */
const reported = new Map<string, string>()

/** Re-reads a repository. Calls made while one is running are merged into a single follow-up. */
export function refresh(path: string, kind: RefreshKind = 'all'): Promise<void> {
  const current = running.get(path)
  if (current) {
    if (current.again !== 'all') current.again = kind
    return current.done
  }
  const entry = { again: null as RefreshKind | null, done: Promise.resolve() }
  running.set(path, entry)
  entry.done = (async () => {
    let next: RefreshKind | null = kind
    while (next) {
      entry.again = null
      try {
        if (await read(path, next)) entry.again = 'all'
        reported.delete(path)
      } catch (error) {
        report(path, error)
      }
      next = entry.again
    }
  })().finally(() => running.delete(path))
  return entry.done
}

/** Refreshes because someone asked for it, so a problem is shown again. */
export function refreshNow(path: string): Promise<void> {
  reported.delete(path)
  return refresh(path)
}

function report(path: string, error: unknown): void {
  const repo = getRepo(path)
  if (!repo) return
  const { message } = errorInfo(error)
  if (!repo.versions) patchRepo(path, { loading: false, error: message })
  else if (reported.get(path) !== message) {
    reported.set(path, message)
    showError(error)
  }
}

/** Returns true when it has to be done again. */
async function read(path: string, kind: RefreshKind): Promise<boolean> {
  const repo = getRepo(path)
  if (!repo) return false
  const { versions, hidden, solo } = repo
  if (kind === 'files' && versions) {
    const { version, status } = await git(path).status(versions.status)
    patchRepo(path, (old) => {
      // Files can change without the list of changed files changing.
      const next = { ...old, revision: old.revision + 1 }
      if (!status) return next
      return settle(old, { ...next, status, versions: { ...versions, status: version } })
    })
    return false
  }
  const limit = Math.max(FIRST_PAGE.limit, repo.commits.length)
  const snapshot = await git(path).snapshot({ limit, hidden, solo }, versions)
  patchRepo(path, (old) => settle(old, applySnapshot(old, snapshot, { hidden, solo })))
  return snapshot.meta !== undefined && forgetMissingRefs(path)
}

/** Branches that were hidden, or shown on their own, can be renamed or deleted. */
function forgetMissingRefs(path: string): boolean {
  const repo = getRepo(path)
  if (!repo || (repo.hidden.length === 0 && repo.solo.length === 0)) return false
  const names = new Set(repo.meta.refs.map((ref) => ref.full))
  const [hidden, solo] = [repo.hidden, repo.solo].map((refs) => refs.filter((ref) => names.has(ref))) as [string[], string[]]
  if (hidden.length === repo.hidden.length && solo.length === repo.solo.length) return false
  patchRepo(path, { hidden, solo })
  return true
}

function applySnapshot(
  old: RepoTab,
  { versions, meta = old.meta, status = old.status, history }: RepoSnapshot,
  shown: Pick<RepoTab, 'hidden' | 'solo'>
): RepoTab {
  const next = { ...old, versions, meta, status, loading: false, error: null, revision: old.revision + 1 }
  return history ? { ...next, ...applyHistory(old, history, visibleTips(meta, shown)) } : next
}

/** Updates the parts of a tab that follow from its data: graph lines, selection and open file. */
function settle(old: RepoTab, next: RepoTab): RepoTab {
  const wip = hasWipRow(next)
  if (next.commits !== old.commits || next.meta.head.sha !== old.meta.head.sha || wip !== hasWipRow(old)) {
    next.layout = layoutGraph(next.commits, {
      head: next.meta.head.sha,
      workingTree: wip,
      dashed: new Set(next.meta.stashes.map((s) => s.sha)),
      rowOf: next.rowOf
    })
  }

  let selection = next.selection.filter((sha) => sha === WIP || next.rowOf.has(sha))
  if (selection.length === 0) {
    const head = next.meta.head.sha
    selection = isDirty(next) || !head ? [WIP] : [next.rowOf.has(head) ? head : (next.commits[0]?.sha ?? WIP)]
  }
  if (selection.length !== next.selection.length || selection[0] !== next.selection[0]) next.selection = selection
  if (next.status !== old.status) {
    next.view = followFile(old, next)
    next.merges = keepOpenMerges(next)
  }
  const operation = next.meta.operation
  if (operation?.kind !== old.meta.operation?.kind || operation?.message !== old.meta.operation?.message) next.message = null
  if (next.draft.amend !== null && next.draft.amend !== next.meta.head.sha) next.draft = stopAmending(next.draft)
  return next
}

/** Leaves the typed message alone, but not the one that was filled in from the commit. */
export function stopAmending(draft: Draft): Draft {
  const text = joinMessage(draft) === draft.loaded ? { summary: '', body: '' } : {}
  return { ...draft, amend: null, loaded: null, ...text }
}

function keepOpenMerges({ merges, status }: RepoTab): RepoTab['merges'] {
  const open = new Set(status.conflicts.map((file) => file.path))
  const entries = Object.entries(merges).filter(([path]) => open.has(path))
  return entries.length === Object.keys(merges).length ? merges : Object.fromEntries(entries)
}

/** Keeps the diff view sensible when its file is staged, unstaged, discarded or resolved. */
function followFile(old: RepoTab, next: RepoTab): View {
  const { view, status } = next
  if (view.kind === 'merge') {
    return status.conflicts.some((c) => c.path === view.path) ? view : { kind: 'graph' }
  }
  if (view.kind !== 'diff') return view
  const { source } = view
  if (source.kind !== 'staged' && source.kind !== 'unstaged') return view
  const list = status[source.kind]
  const current = list.find((file) => file.path === source.path)
  if (current) {
    // It can have become tracked, or a rename of another file.
    const now = workingSource(current, source.kind)
    return isSameSource(now, source) ? view : { kind: 'diff', source: now }
  }
  // Move on to the file that took this one's place.
  const position = old.status[source.kind].findIndex((file) => file.path === source.path)
  const file = list[Math.min(Math.max(position, 0), list.length - 1)]
  if (!file) return { kind: 'graph' }
  return { kind: 'diff', source: workingSource(file, source.kind) }
}

function isSameSource(a: DiffSource, b: DiffSource): boolean {
  const fields = (source: DiffSource): unknown[] => [
    source.kind,
    source.path,
    ('untracked' in source && source.untracked) || false,
    ('oldPath' in source && source.oldPath) || null
  ]
  return fields(a).every((field, i) => field === fields(b)[i])
}

const paging = new Map<string, Promise<void>>()

/** Loads further back, to where the history goes on below the graph. */
export function loadMore(path: string, atLeast = 0): Promise<void> {
  const current = paging.get(path)
  if (current) return current
  const page = readPage(path, atLeast)
    .catch(showError)
    .finally(() => paging.delete(path))
  paging.set(path, page)
  return page
}

async function readPage(path: string, atLeast: number): Promise<void> {
  const repo = getRepo(path)
  if (!repo?.hasMore) return
  const ends = openEnds(repo, visibleTips(repo.meta, repo))
  let limit = Math.max(FIRST_PAGE.limit, atLeast, Math.min(repo.commits.length, LARGE_PAGE))
  let found: Commit[] = []
  let hasMore = ends.length > 0
  while (hasMore && found.length === 0) {
    const page = await git(path).commitsFrom(ends, limit)
    // Wrong clocks can make a page start with commits that are loaded already. Then read past them.
    found = page.commits.filter((commit) => !repo.rowOf.has(commit.sha))
    hasMore = page.hasMore
    limit *= 4
  }
  patchRepo(path, (old) => {
    // After a refresh that changed the history, this may not be where it ends any more.
    if (old.commits !== repo.commits) return {}
    return settle(old, { ...old, ...appendHistory(old, found, hasMore) })
  })
}

/** Loads further back until a commit is in the graph. Returns false when it is not there. */
export async function ensureLoaded(path: string, sha: string): Promise<boolean> {
  for (;;) {
    const repo = getRepo(path)
    if (!repo) return false
    if (repo.rowOf.has(sha)) return true
    if (!repo.hasMore) return false
    await loadMore(path, LARGE_PAGE)
    // Nothing was added, because reading failed or a refresh got in between.
    if (getRepo(path)?.commits === repo.commits && getRepo(path)?.hasMore) return false
  }
}
