import { errorInfo, git } from '../lib/api'
import { ensureLoaded, refresh } from './refresh'
import { EMPTY_SEARCH, WIP, getRepo, hasWipRow, patchRepo, type View } from './state'
import { showError } from './ui'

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

/** Shows every branch when that is what it takes to reach a commit. */
async function findInHidden(path: string, sha: string): Promise<boolean> {
  const repo = getRepo(path)
  if (!repo) return false
  const { hidden, solo } = repo
  if (hidden.length === 0 && solo.length === 0) return false
  patchRepo(path, { hidden: [], solo: [] })
  await refresh(path)
  if (await ensureLoaded(path, sha)) return true
  patchRepo(path, { hidden, solo })
  await refresh(path)
  return false
}

export async function goToCommit(path: string, sha: string): Promise<void> {
  if (sha !== WIP && !(await ensureLoaded(path, sha)) && !(await findInHidden(path, sha))) {
    return showError(new Error(`${sha.slice(0, 7)} is not on any branch or tag`))
  }
  patchRepo(path, { section: 'code', view: { kind: 'graph' }, selection: [sha] })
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
  patchRepo(path, { section: 'code', view })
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

const searchTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function search(path: string, query: string): void {
  clearTimeout(searchTimers.get(path))
  if (!query.trim()) return patchRepo(path, { search: { ...EMPTY_SEARCH, query } })
  patchRepo(path, ({ search: old }) => ({ search: { ...old, query, running: true } }))
  const timer = setTimeout(async () => {
    searchTimers.delete(path)
    try {
      const results = await git(path).search(query)
      if (getRepo(path)?.search.query !== query) return
      patchRepo(path, { search: { query, running: false, results, matches: new Set(results), position: 0 } })
      // Stay where someone is deciding on something. The results can be stepped through later.
      const { kind } = getRepo(path)!.view
      if (results[0] && kind !== 'merge' && kind !== 'rebase') await goToCommit(path, results[0])
    } catch (error) {
      if (errorInfo(error).code === 'cancelled' || getRepo(path)?.search.query !== query) return
      patchRepo(path, { search: { ...EMPTY_SEARCH, query, results: [] } })
    }
  }, 220)
  searchTimers.set(path, timer)
}

export function stepSearch(path: string, step: number): void {
  const current = getRepo(path)?.search
  // These are the results of the search before this one.
  if (!current?.results?.length || current.running) return
  const position = (current.position + step + current.results.length) % current.results.length
  patchRepo(path, { search: { ...current, position } })
  void goToCommit(path, current.results[position]!)
}
