import { layoutGraph } from '../../../shared/graph'
import type { Commit, RepoMeta } from '../../../shared/types'
import { app, errorInfo, git } from '../lib/api'
import {
  EMPTY_REPO,
  EMPTY_SEARCH,
  WIP,
  getApp,
  getRepo,
  hasWipRow,
  isDirty,
  patchRepo,
  setApp,
  type RepoTab,
  type View
} from './state'
import { showError, updateSettings } from './ui'

const MAX_COMMITS = 500_000

// ---- Loading ---------------------------------------------------------------------------------------

type RefreshKind = 'all' | 'files'
const running = new Map<string, { again: RefreshKind | null; done: Promise<void> }>()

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
        await load(path, next)
      } catch (error) {
        const { message } = errorInfo(error)
        patchRepo(path, (repo) => ({ loading: false, error: repo.logKey ? repo.error : message }))
      }
      next = entry.again
    }
  })().finally(() => running.delete(path))
  return entry.done
}

async function load(path: string, kind: RefreshKind): Promise<void> {
  const repo = getRepo(path)
  if (!repo) return
  if (kind === 'files' && repo.logKey) {
    const status = await git(path).status()
    // The same content keeps the same object, so nothing re-renders for a no-op change.
    patchRepo(path, (old) => {
      const same = JSON.stringify(old.status) === JSON.stringify(status)
      const next = { ...old, status: same ? old.status : status }
      return { ...afterLoad(old, next), revision: old.revision + 1 }
    })
    return
  }

  const { limit, hidden, solo, logKey } = repo
  const snapshot = await git(path).snapshot({ limit, hidden, solo }, logKey)
  patchRepo(path, (old) => {
    const next: RepoTab = {
      ...old,
      meta: snapshot.meta,
      status: snapshot.status,
      loading: false,
      error: null,
      revision: old.revision + 1,
      ...(snapshot.commits && {
        commits: snapshot.commits,
        rowOf: new Map(snapshot.commits.map((commit, row) => [commit.sha, row])),
        hasMore: snapshot.hasMore && limit < MAX_COMMITS,
        logKey: snapshot.logKey
      })
    }
    return afterLoad(old, next)
  })
}

/** Updates the parts of a tab that follow from its data: graph lines, selection and open file. */
function afterLoad(old: RepoTab, next: RepoTab): RepoTab {
  const wip = hasWipRow(next)
  if (next.commits !== old.commits || next.meta.head.sha !== old.meta.head.sha || wip !== hasWipRow(old)) {
    next.layout = computeLayout(next.commits, next.meta, wip)
  }

  let selection = next.selection.filter((sha) => sha === WIP || next.rowOf.has(sha))
  if (selection.length === 0) {
    const head = next.meta.head.sha
    selection = isDirty(next) || !head ? [WIP] : [next.rowOf.has(head) ? head : (next.commits[0]?.sha ?? WIP)]
  }
  if (selection.length !== next.selection.length) next.selection = selection
  next.view = followFile(old, next)
  return next
}

function computeLayout(commits: Commit[], meta: RepoMeta, workingTree: boolean) {
  return layoutGraph(commits, {
    head: meta.head.sha,
    workingTree,
    dashed: new Set(meta.stashes.map((s) => s.sha))
  })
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
    const untracked = current.status === '?'
    if (source.kind === 'unstaged' && Boolean(source.untracked) !== untracked) {
      return { kind: 'diff', source: { kind: 'unstaged', path: source.path, untracked } }
    }
    return view
  }
  // Move on to the file that took this one's place.
  const position = old.status[source.kind].findIndex((file) => file.path === source.path)
  const file = list[Math.min(Math.max(position, 0), list.length - 1)]
  if (!file) return { kind: 'graph' }
  return { kind: 'diff', source: workingSource(file, source.kind) }
}

export function workingSource(file: { path: string; oldPath?: string; status: string }, kind: 'staged' | 'unstaged') {
  return kind === 'staged'
    ? ({ kind, path: file.path, ...(file.oldPath && { oldPath: file.oldPath }) } as const)
    : ({ kind, path: file.path, untracked: file.status === '?' } as const)
}

export async function loadMore(path: string, factor = 3): Promise<void> {
  const repo = getRepo(path)
  if (!repo?.hasMore || running.has(path)) return
  patchRepo(path, { limit: Math.min(repo.limit * factor, MAX_COMMITS) })
  await refresh(path)
}

/** Loads further back until a commit is in the graph. */
async function ensureLoaded(path: string, sha: string): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    const repo = getRepo(path)
    if (!repo) return false
    if (repo.rowOf.has(sha)) return true
    if (!repo.hasMore) return false
    await running.get(path)?.done
    // Each step reads the history again from the top, so take few, large ones.
    await loadMore(path, 10)
  }
  return getRepo(path)?.rowOf.has(sha) ?? false
}

// ---- Tabs ------------------------------------------------------------------------------------------

function saveTabs(): void {
  const { tabs, active } = getApp()
  updateSettings({ openTabs: tabs, activeTab: active })
}

export async function openRepo(path: string, activate = true): Promise<boolean> {
  try {
    const repo = await app.openRepo(path)
    setApp((state) => ({
      tabs: state.tabs.includes(repo.path) ? state.tabs : [...state.tabs, repo.path],
      repos: state.repos[repo.path] ? state.repos : { ...state.repos, [repo.path]: { ...EMPTY_REPO, ...repo } },
      active: activate ? repo.path : state.active,
      settings: {
        ...state.settings,
        recent: [
          { ...repo, openedAt: Date.now() },
          ...state.settings.recent.filter((item) => item.path !== repo.path)
        ].slice(0, 30)
      }
    }))
    saveTabs()
    await refresh(repo.path)
    return true
  } catch (error) {
    showError(error)
    return false
  }
}

export function activateTab(path: string | null): void {
  setApp({ active: path, menu: null })
  saveTabs()
  if (path) void refresh(path)
}

export function closeTab(path: string): void {
  void app.closeRepo(path)
  setApp((state) => {
    const position = state.tabs.indexOf(path)
    const tabs = state.tabs.filter((tab) => tab !== path)
    const repos = { ...state.repos }
    delete repos[path]
    const active = state.active === path ? (tabs[Math.min(position, tabs.length - 1)] ?? null) : state.active
    return { tabs, repos, active }
  })
  saveTabs()
}

export function moveTab(from: string, to: string): void {
  setApp((state) => {
    const tabs = state.tabs.filter((tab) => tab !== from)
    tabs.splice(state.tabs.indexOf(to), 0, from)
    return { tabs }
  })
  saveTabs()
}

// ---- Selection and views ---------------------------------------------------------------------------

type Reveal = (sha: string, align: 'nearest' | 'center') => void
const revealers = new Map<string, Reveal>()

/** The graph registers itself here so that commands can scroll it. */
export function registerReveal(path: string, reveal: Reveal): () => void {
  revealers.set(path, reveal)
  return () => revealers.delete(path)
}

export function select(path: string, sha: string, mode: 'replace' | 'toggle' | 'range' = 'replace'): void {
  patchRepo(path, (repo) => {
    if (mode === 'replace' || sha === WIP || repo.selection.includes(WIP)) return { selection: [sha] }
    if (mode === 'toggle') {
      const without = repo.selection.filter((s) => s !== sha)
      return { selection: without.length === repo.selection.length ? [...without, sha] : without.length ? without : [sha] }
    }
    const from = repo.rowOf.get(repo.selection[0]!) ?? 0
    const to = repo.rowOf.get(sha) ?? 0
    const rows = repo.commits.slice(Math.min(from, to), Math.max(from, to) + 1).map((c) => c.sha)
    return { selection: from <= to ? rows : rows.toReversed() }
  })
}

export async function goToCommit(path: string, sha: string): Promise<void> {
  if (sha !== WIP && !(await ensureLoaded(path, sha))) {
    // The commit may only be reachable from a hidden branch.
    patchRepo(path, { hidden: [], solo: [] })
    await refresh(path)
    if (!(await ensureLoaded(path, sha))) return showError(new Error(`${sha.slice(0, 7)} is not on any branch or tag`))
  }
  patchRepo(path, { view: { kind: 'graph' }, selection: [sha] })
  requestAnimationFrame(() => revealers.get(path)?.(sha, 'center'))
}

export function moveSelection(path: string, step: number): void {
  const repo = getRepo(path)
  if (!repo) return
  const offset = hasWipRow(repo) ? 1 : 0
  const last = repo.selection.at(-1)
  const row = last === WIP ? 0 : (repo.rowOf.get(last ?? '') ?? 0) + offset
  const next = Math.min(Math.max(row + step, 0), repo.commits.length - 1 + offset)
  const sha = next < offset ? WIP : repo.commits[next - offset]?.sha
  if (!sha) return
  select(path, sha)
  revealers.get(path)?.(sha, 'nearest')
}

export function setView(path: string, view: View): void {
  patchRepo(path, { view })
}

export function toggleHidden(path: string, refs: string[]): void {
  patchRepo(path, ({ hidden }) => {
    const all = refs.every((ref) => hidden.includes(ref))
    return { solo: [], hidden: all ? hidden.filter((ref) => !refs.includes(ref)) : [...new Set([...hidden, ...refs])] }
  })
  void refresh(path)
}

export function setSolo(path: string, refs: string[]): void {
  patchRepo(path, { solo: refs, hidden: [] })
  void refresh(path)
}

// ---- Search ----------------------------------------------------------------------------------------

let searchTimer: ReturnType<typeof setTimeout> | undefined

export function search(path: string, query: string): void {
  clearTimeout(searchTimer)
  if (!query.trim()) return patchRepo(path, { search: { ...EMPTY_SEARCH, query } })
  patchRepo(path, ({ search: old }) => ({ search: { ...old, query, running: true } }))
  searchTimer = setTimeout(async () => {
    try {
      const results = await git(path).search(query)
      if (getRepo(path)?.search.query !== query) return
      patchRepo(path, { search: { query, running: false, results, matches: new Set(results), position: 0 } })
      if (results[0]) await goToCommit(path, results[0])
    } catch (error) {
      if (errorInfo(error).code === 'cancelled' || getRepo(path)?.search.query !== query) return
      patchRepo(path, { search: { ...EMPTY_SEARCH, query, results: [] } })
    }
  }, 220)
}

export function stepSearch(path: string, step: number): void {
  const current = getRepo(path)?.search
  if (!current?.results?.length) return
  const position = (current.position + step + current.results.length) % current.results.length
  patchRepo(path, { search: { ...current, position } })
  void goToCommit(path, current.results[position]!)
}
