import { ArrowLeft } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { BlameLine, FileHistoryEntry } from '../../../shared/types'
import { errorInfo, git } from '../lib/api'
import { formatDate, fullDate, shortSha, splitPath } from '../lib/format'
import { useHighlight } from '../lib/highlight'
import { useRowWindow } from '../lib/useRowWindow'
import { goToCommit, setView } from '../store/repos'
import { useApp, useRepoPath } from '../store/state'
import { Avatar, Empty, IconButton } from './bits'
import { DiffView, useDark } from './DiffView'
import { StatusIcon } from './FileList'
import { tip } from './Tooltip'

function useLoaded<T>(load: () => Promise<T>, key: string): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null })
  useEffect(() => {
    let current = true
    load()
      .then((value) => current && setState({ value, error: null }))
      .catch((error: unknown) => current && setState({ value: null, error: errorInfo(error).message }))
    return () => {
      current = false
    }
    // `key` stands for everything `load` depends on.
    // eslint-disable-next-line react/exhaustive-deps
  }, [key])
  return state
}

function Head({ file, note }: { file: string; note: string }) {
  const path = useRepoPath()
  const { dir, name } = splitPath(file)
  return (
    <div className="view-head">
      <IconButton label="Back to graph" command="diff.close" onClick={() => setView(path, { kind: 'graph' })}><ArrowLeft size={16} /></IconButton>
      <div className="view-title">
        <span className="ellipsis"><span className="muted">{dir}</span>{name}</span>
        <span className="muted">{note}</span>
      </div>
    </div>
  )
}

const BLAME_ROW = 20

export function BlameView({ file, rev }: { file: string; rev: string | null }) {
  const path = useRepoPath()
  const dark = useDark()
  const relative = useApp((s) => s.settings.relativeDates)
  const { value: lines, error } = useLoaded(() => git(path).blame(file, rev), `${path}\0${file}\0${rev}`)
  const text = useMemo(() => lines?.map((l) => l.text).join('\n') ?? null, [lines])
  const highlighted = useHighlight(text, file, dark)
  const { ref, start, end, onScroll } = useRowWindow(lines?.length ?? 0, BLAME_ROW)
  const [oldest, newest] = useMemo(() => {
    const dates = (lines ?? []).map((l) => l.date)
    return [dates.reduce((a, b) => Math.min(a, b), Infinity), dates.reduce((a, b) => Math.max(a, b), 0)]
  }, [lines])

  const row = (line: BlameLine, index: number) => {
    const starts = index === 0 || lines![index - 1]!.sha !== line.sha
    const uncommitted = /^0+$/.test(line.sha)
    const age = newest > oldest ? (line.date - oldest) / (newest - oldest) : 1
    const tokens = highlighted?.lines?.[index]
    const parts = []
    let position = 0
    for (let i = 0; tokens && i < tokens.length; i += 3) {
      const [from, to, color] = [tokens[i]!, tokens[i + 1]!, tokens[i + 2]!]
      if (from > position) parts.push(line.text.slice(position, from))
      parts.push(<span key={from} style={{ color: highlighted!.colors[color] }}>{line.text.slice(from, to)}</span>)
      position = to
    }
    parts.push(line.text.slice(position))
    return (
      <div key={line.line} className={`blame-row ${starts ? 'is-start' : ''}`} style={{ top: index * BLAME_ROW, ['--age' as string]: `${Math.round(age * 100)}%` }}>
        <button
          type="button"
          className="blame-info"
          disabled={uncommitted}
          {...(uncommitted ? tip('Not committed yet', { slow: true }) : tip(line.summary, { text: `${line.author}, ${fullDate(line.date)}\nClick to show this commit in the graph.`, slow: true }))}
          onClick={() => void goToCommit(path, line.sha)}
        >
          {starts && (uncommitted ? <span>Not committed yet</span> : (
            <>
              <code>{shortSha(line.sha)}</code>
              <span className="ellipsis">{line.author}</span>
              <span className="muted">{formatDate(line.date, relative)}</span>
            </>
          ))}
        </button>
        <span className="blame-number">{line.line}</span>
        <pre>{parts}</pre>
      </div>
    )
  }

  return (
    <div className="blame">
      <Head file={file} note={`Blame${rev ? ` at ${shortSha(rev)}` : ''}`} />
      {error ? <Empty title="Blame is not available"><p>{error}</p></Empty> : (
        <div className="scroll" ref={ref} onScroll={onScroll} tabIndex={0} aria-label="Blame">
          <div style={{ height: (lines?.length ?? 0) * BLAME_ROW, position: 'relative', minWidth: 'max-content' }}>
            {lines?.slice(start, end).map((line, i) => row(line, start + i))}
          </div>
        </div>
      )}
    </div>
  )
}

const HISTORY_ROW = 50

export function HistoryView({ file, rev }: { file: string; rev: string | null }) {
  const path = useRepoPath()
  const relative = useApp((s) => s.settings.relativeDates)
  const { value: entries, error } = useLoaded(() => git(path).fileHistory(file, rev), `${path}\0${file}\0${rev}`)
  const [position, setPosition] = useState(0)
  const { ref, start, end, onScroll, reveal } = useRowWindow(entries?.length ?? 0, HISTORY_ROW)
  const entry: FileHistoryEntry | undefined = entries?.[position]
  if (error) return <Empty title="File history is not available"><p>{error}</p></Empty>
  return (
    <div className="history">
      <Head file={file} note={entries ? `${entries.length} commits changed this file` : 'Loading history'} />
      <div className="history-body">
        <div
          className="scroll history-list"
          ref={ref}
          role="listbox"
          aria-label="Commits that changed this file"
          tabIndex={0}
          onScroll={onScroll}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
            if (!step || !entries) return
            event.preventDefault()
            event.stopPropagation()
            const next = Math.min(Math.max(position + step, 0), entries.length - 1)
            setPosition(next)
            reveal(next)
          }}
        >
          <div style={{ height: (entries?.length ?? 0) * HISTORY_ROW, position: 'relative' }}>
            {entries?.slice(start, end).map(({ commit, status }, i) => {
              const index = start + i
              return (
                <div
                  key={commit.sha}
                  className={`history-row ${index === position ? 'is-selected' : ''}`}
                  role="option"
                  aria-selected={index === position}
                  style={{ top: index * HISTORY_ROW, height: HISTORY_ROW }}
                  onClick={() => setPosition(index)}
                  onDoubleClick={() => void goToCommit(path, commit.sha)}
                >
                  <Avatar name={commit.author} email={commit.email} size={26} />
                  <span className="history-text">
                    <span className="ellipsis">{commit.subject}</span>
                    <span className="muted ellipsis">{shortSha(commit.sha)} · {commit.author} · {formatDate(commit.authorDate, relative)}</span>
                  </span>
                  <StatusIcon status={status} explain />
                </div>
              )
            })}
          </div>
        </div>
        {entry && (
          <DiffView
            key={entry.commit.sha}
            embedded
            source={{ kind: 'commit', sha: entry.commit.sha, parent: entry.commit.parents[0] ?? null, path: entry.path, ...(entry.oldPath && { oldPath: entry.oldPath }) }}
          />
        )}
      </div>
    </div>
  )
}
