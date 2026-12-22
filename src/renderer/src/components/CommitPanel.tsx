import { ArrowRight, Copy, ShieldCheck } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Commit, CommitDetails, DiffSource, FileChange } from '../../../shared/types'
import { git } from '../lib/api'
import { formatDate, fullDate, plural, shortSha } from '../lib/format'
import { commandKeys, registerFileStepper } from '../store/commands'
import { fileMenu } from '../store/menus'
import { goToCommit, setView } from '../store/repos'
import { WIP, getRepo, useApp, useRepo, useRepoPath } from '../store/state'
import { copy, openMenu, showError } from '../store/ui'
import { Avatar } from './bits'
import { FileList, TreeToggle, displayOrder } from './FileList'
import { tip } from './Tooltip'

const CACHE_LIMIT = 200
const cache = new Map<string, CommitDetails>()

function useDetails(path: string, sha: string): CommitDetails | null {
  const key = `${path}\0${sha}`
  const [, loaded] = useState(0)
  useEffect(() => {
    if (cache.has(key)) return
    let current = true
    // Wait briefly, so holding an arrow key does not start git for every row passed.
    const timer = setTimeout(async () => {
      try {
        const details = await git(path).commitDetails(sha)
        cache.set(key, details)
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
        if (current) loaded((n) => n + 1)
      } catch (error) {
        if (current) showError(error)
      }
    }, 50)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key, path, sha])
  return cache.get(key) ?? null
}

/** The file whose diff is open, if it belongs to this list. */
function useOpenPath(matches: (source: DiffSource) => boolean): string | null {
  const view = useRepo((r) => r.view)
  return view.kind === 'diff' && matches(view.source) ? view.source.path : null
}

function useStepper(files: FileChange[], openPath: string | null, open: (file: FileChange) => void): void {
  const tree = useApp((s) => s.settings.fileTree)
  useEffect(
    () =>
      registerFileStepper((step) => {
        const order = displayOrder(files, tree)
        const position = order.findIndex((f) => f.path === openPath)
        const next = order[position === -1 ? 0 : Math.min(Math.max(position + step, 0), order.length - 1)]
        if (next) open(next)
      }),
    [files, openPath, open, tree]
  )
}

export function FileListHeader({ files }: { files: FileChange[] }) {
  const additions = files.reduce((sum, f) => sum + (f.additions ?? 0), 0)
  const deletions = files.reduce((sum, f) => sum + (f.deletions ?? 0), 0)
  return (
    <div className="list-head">
      <span>{plural(files.length, 'changed file')}</span>
      <span className="file-stat">
        {additions > 0 && <span className="is-added">+{additions.toLocaleString()}</span>}
        {deletions > 0 && <span className="is-removed">−{deletions.toLocaleString()}</span>}
      </span>
      <TreeToggle />
    </div>
  )
}

function Person({ name, email, verb, date }: { name: string; email: string; verb: string; date: number }) {
  const relative = useApp((s) => s.settings.relativeDates)
  return (
    <div className="person">
      <Avatar name={name} email={email} size={30} />
      <div className="person-text">
        <span className="person-name ellipsis" {...tip(name, { text: email })}>{name}</span>
        <span className="muted" {...tip(fullDate(date))}>{verb} {formatDate(date, relative)}</span>
      </div>
    </div>
  )
}

const NO_FILES: FileChange[] = []

function SingleCommit({ commit }: { commit: Commit }) {
  const path = useRepoPath()
  const details = useDetails(path, commit.sha)
  const files = details?.files ?? NO_FILES
  const openPath = useOpenPath(
    (source) => source.kind === 'commit' && (source.sha === commit.sha || files.some((f) => f.stashTree === source.sha))
  )
  const open = useMemo(
    () => (file: FileChange) =>
      setView(path, {
        kind: 'diff',
        source: {
          kind: 'commit',
          sha: file.stashTree ?? commit.sha,
          parent: file.stashTree ? null : (commit.parents[0] ?? null),
          path: file.path,
          ...(file.oldPath && { oldPath: file.oldPath })
        }
      }),
    [path, commit]
  )
  useStepper(files, openPath, open)

  const showCommitter = details && (details.committer !== commit.author || details.commitDate !== commit.authorDate)
  return (
    <>
      <div className="commit-info">
        <div className="commit-ids">
          <button type="button" className="sha-button" {...tip('Copy full SHA', { text: commit.sha })} onClick={() => void copy(commit.sha, shortSha(commit.sha))}>
            {shortSha(commit.sha)} <Copy size={11} />
          </button>
          {commit.parents.map((parent, i) => (
            <button key={parent} type="button" className="link" {...tip(i === 0 ? 'Go to parent commit' : 'Go to merged commit', { text: i === 0 ? 'The commit this one was made on top of.' : 'The last commit of the branch that was merged in.', keys: i === 0 ? commandKeys('graph.parent') : undefined })} onClick={() => void goToCommit(path, parent)}>
              <ArrowRight size={11} /> {shortSha(parent)}
            </button>
          ))}
        </div>
        <h2>{commit.subject || '(no message)'}</h2>
        {details?.body && <pre className="commit-body">{details.body}</pre>}
        <Person name={commit.author} email={commit.email} verb="authored" date={commit.authorDate} />
        {showCommitter && details.committer !== commit.author && (
          <Person name={details.committer} email={details.committerEmail} verb="committed" date={details.commitDate} />
        )}
        {details?.signature && (
          <p className="muted signature"><ShieldCheck size={13} /> {details.signature}</p>
        )}
      </div>
      <FileListHeader files={files} />
      <FileList
        label="Changed files"
        files={files}
        openPath={openPath}
        onOpen={open}
        onMenu={(event, picked) => openMenu(event, fileMenu(path, picked, { rev: commit.sha }))}
      />
    </>
  )
}

function Comparison({ from, to, count }: { from: Commit; to: Commit; count: number }) {
  const path = useRepoPath()
  const [files, setFiles] = useState<FileChange[]>(NO_FILES)
  useEffect(() => {
    let current = true
    git(path)
      .rangeFiles(from.sha, to.sha)
      .then((result) => current && setFiles(result))
      .catch(showError)
    return () => {
      current = false
    }
  }, [path, from.sha, to.sha])
  const openPath = useOpenPath((s) => s.kind === 'range' && s.from === from.sha && s.to === to.sha)
  const open = useMemo(
    () => (file: FileChange) =>
      setView(path, {
        kind: 'diff',
        source: { kind: 'range', from: from.sha, to: to.sha, path: file.path, ...(file.oldPath && { oldPath: file.oldPath }) }
      }),
    [path, from.sha, to.sha]
  )
  useStepper(files, openPath, open)
  return (
    <>
      <div className="commit-info">
        <h2>Comparing {count === 2 ? 'two commits' : `the ends of ${count} commits`}</h2>
        {[from, to].map((commit, i) => (
          <button key={commit.sha} type="button" className="compare-end" onClick={() => void goToCommit(path, commit.sha)}>
            <span className="muted">{i === 0 ? 'From' : 'To'}</span>
            <code>{shortSha(commit.sha)}</code>
            <span className="ellipsis">{commit.subject}</span>
          </button>
        ))}
      </div>
      <FileListHeader files={files} />
      <FileList label="Changed files" files={files} openPath={openPath} onOpen={open} onMenu={(event, picked) => openMenu(event, fileMenu(path, picked, { rev: to.sha }))} />
    </>
  )
}

export function CommitPanel() {
  const path = useRepoPath()
  const selection = useRepo((r) => r.selection)
  const commits = useRepo((r) => r.commits)
  const picked = useMemo(() => {
    const repo = getRepo(path)
    const rows = selection.filter((sha) => sha !== WIP).map((sha) => repo?.rowOf.get(sha) ?? -1)
    // Higher rows are older, so comparisons read from old to new.
    return rows.toSorted((a, b) => b - a).flatMap((row) => commits[row] ?? [])
  }, [selection, commits, path])
  if (picked.length === 0) return null
  if (picked.length === 1) return <SingleCommit key={picked[0]!.sha} commit={picked[0]!} />
  return <Comparison from={picked[0]!} to={picked.at(-1)!} count={picked.length} />
}
