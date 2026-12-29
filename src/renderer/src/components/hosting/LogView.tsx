import { ChevronDown, ChevronRight, ChevronUp, CircleX, Copy, Search, X } from 'lucide-react'
import { memo, useCallback, useDeferredValue, useLayoutEffect, useMemo, useState } from 'react'
import { plural } from '../../lib/format'
import { colorSpans, findInLog, parseLog, plainText, visibleLines, type LogLine } from '../../lib/log'
import { useRowWindow } from '../../lib/useRowWindow'
import { copy } from '../../store/ui'
import { IconButton } from '../bits'

const ROW = 19

interface LineProps {
  line: LogLine
  index: number
  top: number
  open: boolean
  found: boolean
  current: boolean
  onToggle: (index: number) => void
}

const Line = memo(function Line({ line, index, top, open, found, current, onToggle }: LineProps) {
  const { kind, text, group } = line
  const className = `log-line is-${kind} ${group === null ? '' : 'is-nested'} ${found ? 'is-found' : ''} ${current ? 'is-current' : ''}`
  const spans = colorSpans(text)
  return (
    <div className={className} style={{ top, height: ROW }}>
      <span className="log-number">{index + 1}</span>
      {kind === 'group' ? (
        <button type="button" aria-expanded={open} onClick={() => onToggle(index)}><ChevronRight size={12} className={`chevron ${open ? 'is-open' : ''}`} /> {plainText(text)}</button>
      ) : (
        <pre>{spans.map((span, i) => (span.color === null && !span.bold ? span.text : <span key={i} className={`${span.color === null ? '' : `ansi-${span.color}`} ${span.bold ? 'is-bold' : ''}`}>{span.text}</span>))}</pre>
      )}
    </div>
  )
})

interface LogViewProps {
  text: string
  /** Scrolls to what was written from then on, in seconds. Another object asks for it again. */
  target: { at: number } | null
}

/** Shows a log, which can have hundreds of thousands of lines. */
export function LogView({ text, target }: LogViewProps) {
  const lines = useMemo(() => parseLog(text), [text])
  const longest = useMemo(() => lines.reduce((most, line) => Math.max(most, line.text.length), 0), [lines])
  const errors = useMemo(() => lines.flatMap(({ kind }, i) => (kind === 'error' ? [i] : [])), [lines])
  // What went wrong is at the end of a log, and rarely on the first screen.
  const [goal, setGoal] = useState<{ index: number } | null>(() => (errors[0] === undefined ? null : { index: errors[0] }))
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set(errors.slice(0, 1).flatMap((i) => lines[i]!.group ?? [])))
  const shown = useMemo(() => visibleLines(lines, open), [lines, open])
  const { ref, start, end, height, onScroll, reveal } = useRowWindow(shown.length, ROW)

  const [query, setQuery] = useState('')
  const wanted = useDeferredValue(query)
  const matches = useMemo(() => findInLog(lines, wanted), [lines, wanted])
  const matched = useMemo(() => new Set(matches), [matches])
  const [position, setPosition] = useState(0)
  /** The error to go to next. */
  const [errorAt, setErrorAt] = useState(errors.length > 1 ? 1 : 0)

  /** Scrolls to a line, and unfolds the heading that it is under. */
  const goTo = (index: number | undefined): void => {
    if (index === undefined) return
    const group = lines[index]?.group ?? null
    if (group !== null && !open.has(group)) setOpen(new Set([...open, group]))
    setGoal({ index })
  }
  useLayoutEffect(() => {
    if (!goal) return
    // The lines are in order, so half of them can be skipped every time.
    let [low, high] = [0, shown.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (shown[middle]! < goal.index) low = middle + 1
      else high = middle
    }
    reveal(low, 'center')
    // Only when asked to. Folding something should not scroll.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [goal])

  const [seenTarget, setSeenTarget] = useState<typeof target>(null)
  if (target !== seenTarget) {
    setSeenTarget(target)
    if (target) goTo(lines.findIndex(({ at }) => at !== null && at >= target.at))
  }
  const [seenMatches, setSeenMatches] = useState(matches)
  if (matches !== seenMatches) {
    setSeenMatches(matches)
    setPosition(0)
    goTo(matches[0])
  }

  const step = (by: number): void => {
    if (!matches.length) return
    const next = (position + by + matches.length) % matches.length
    setPosition(next)
    goTo(matches[next])
  }
  const nextError = (): void => {
    goTo(errors[errorAt])
    setErrorAt((errorAt + 1) % errors.length)
  }
  const toggle = useCallback((index: number) => {
    setOpen((old) => {
      const next = new Set(old)
      if (!next.delete(index)) next.add(index)
      return next
    })
  }, [])
  const current = matches[position]
  return (
    <section className="log" aria-label="Log">
      <header className="log-head">
        <span className="muted">{plural(lines.length, 'line')}</span>
        {errors.length > 0 && <button type="button" className="text-button is-danger" onClick={nextError}><CircleX size={12} /> {plural(errors.length, 'error')}</button>}
        <span className="spacer" />
        <div className="search" role="search">
          <Search size={13} />
          <input
            data-search
            value={query}
            placeholder="Find in this log"
            aria-label="Find in this log"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') step(event.shiftKey ? -1 : 1)
              if (event.key !== 'Escape') return
              event.stopPropagation()
              setQuery('')
              event.currentTarget.blur()
            }}
          />
          {query && (
            <>
              <span className="search-count" aria-live="polite">{matches.length ? `${position + 1}/${matches.length}` : 'None'}</span>
              <IconButton label="Previous match" disabled={!matches.length} onClick={() => step(-1)}><ChevronUp size={13} /></IconButton>
              <IconButton label="Next match" disabled={!matches.length} onClick={() => step(1)}><ChevronDown size={13} /></IconButton>
              <IconButton label="Clear search" onClick={() => setQuery('')}><X size={13} /></IconButton>
            </>
          )}
        </div>
        <IconButton label="Copy log" onClick={() => void copy(lines.map((line) => plainText(line.text)).join('\n'), 'log')}><Copy size={13} /></IconButton>
      </header>
      <div className="scroll log-lines" ref={ref} tabIndex={0} aria-label="Lines of the log" onScroll={onScroll}>
        <div style={{ height, position: 'relative', width: `max(100%, ${longest + 10}ch)` }}>
          {shown.slice(start, end).map((index, i) => (
            <Line
              key={index}
              line={lines[index]!}
              index={index}
              top={(start + i) * ROW}
              open={open.has(index)}
              found={matched.has(index)}
              current={index === current && wanted !== ''}
              onToggle={toggle}
            />
          ))}
        </div>
      </div>
    </section>
  )
}
