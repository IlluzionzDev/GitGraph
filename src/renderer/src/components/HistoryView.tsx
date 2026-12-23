import { useState } from 'react'
import type { FileHistoryEntry } from '../../../shared/types'
import { git } from '../lib/api'
import { formatDate, plural, shortSha } from '../lib/format'
import { useRowWindow } from '../lib/useRowWindow'
import { goToCommit } from '../store/navigate'
import { useApp, useRepoPath } from '../store/state'
import { Avatar, Empty } from './bits'
import { DiffView } from './diff/DiffView'
import { StatusIcon } from './FileList'
import { Head, useLoaded, useWorkingVersion } from './fileView'

const HISTORY_ROW = 50

export default function HistoryView({ file, rev }: { file: string; rev: string | null }) {
  const path = useRepoPath()
  const relative = useApp((s) => s.settings.relativeDates)
  const version = useWorkingVersion(rev)
  const { value: entries, error } = useLoaded(() => git(path).fileHistory(file, rev), `${path}\0${file}\0${rev}\0${version}`)
  const [position, setPosition] = useState(0)
  const { ref, start, end, onScroll, reveal } = useRowWindow(entries?.length ?? 0, HISTORY_ROW)
  const entry: FileHistoryEntry | undefined = entries?.[position]
  if (error) return <Empty title="File history is not available"><p>{error}</p></Empty>
  return (
    <div className="history">
      <Head file={file} note={entries ? `${plural(entries.length, 'commit')} changed this file` : 'Loading history'} />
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
