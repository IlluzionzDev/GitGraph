import { useMemo } from 'react'
import type { BlameLine } from '../../../shared/types'
import { git } from '../lib/api'
import { formatDate, fullDate, shortSha } from '../lib/format'
import { useHighlight } from '../lib/highlight'
import { useDark } from '../lib/theme'
import { useRowWindow } from '../lib/useRowWindow'
import { goToCommit } from '../store/navigate'
import { useApp, useRepoPath } from '../store/state'
import { Empty } from './bits'
import { Head, useLoaded, useWorkingVersion } from './fileView'
import { tip } from './Tooltip'

const BLAME_ROW = 20

export default function BlameView({ file, rev }: { file: string; rev: string | null }) {
  const path = useRepoPath()
  const dark = useDark()
  const relative = useApp((s) => s.settings.relativeDates)
  const version = useWorkingVersion(rev)
  const { value: lines, error } = useLoaded(() => git(path).blame(file, rev), `${path}\0${file}\0${rev}\0${version}`)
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
