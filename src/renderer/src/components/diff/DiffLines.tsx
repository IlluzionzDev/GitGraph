import { ArrowDown, ArrowUp } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { hunkKeys, lineKey, type FileDiff, type LineKey } from '../../../../shared/diff'
import type { DiffSide, LineRange } from '../../../../shared/provider'
import type { Highlighted } from '../../lib/highlight'
import type { Gap } from '../../lib/rowGeometry'
import { useRowWindow } from '../../lib/useRowWindow'
import { registerDiffKey } from '../../store/commands'
import { IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Code, type CodeProps } from './Code'
import { lineFinder, markFinder, rangeBetween, type Model, type Spot } from './model'

/** Something that is shown below a line, such as a conversation about it. */
export interface DiffNote {
  id: string
  side: DiffSide
  /** Null when the line is not in the diff any more. It is then shown at the top. */
  line: number | null
  node: ReactNode
}

export interface DiffNotes {
  items: DiffNote[]
  /** The lines that are being written about. */
  range: LineRange | null
  /** Runs once someone has picked lines to write about. Null when that is not possible. */
  onRange: ((range: LineRange) => void) | null
  /** The one to scroll to. */
  reveal: string | null
}

const NO_NOTES: DiffNotes = { items: [], range: null, onRange: null, reveal: null }

/** Tells how high the notes below one line are, so that the lines after them can make room. */
function NoteBox({ row, top, onHeight, children }: { row: number; top: number; onHeight: (row: number, height: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = box.current!
    const measure = (): void => onHeight(row, element.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      onHeight(row, 0)
    }
  }, [row, onHeight])
  return <div ref={box} className="note-box" style={{ top }}>{children}</div>
}

interface DiffLinesProps {
  diff: FileDiff
  model: Model
  split: boolean
  before: Highlighted | null
  after: Highlighted | null
  fontSize: number
  tabSize: number
  working: 'staged' | 'unstaged' | null
  picked: ReadonlySet<LineKey>
  onPick: (keys: ReadonlySet<LineKey>) => void
  onAct: (keys: ReadonlySet<LineKey>, target: 'stage' | 'unstage' | 'discard') => void
  notes?: DiffNotes | undefined
}

export function DiffLines({ diff, model, split, before, after, fontSize, tabSize, working, picked, onPick, onAct, notes = NO_NOTES }: DiffLinesProps) {
  const rowHeight = Math.round(fontSize * 1.65)
  const { rows, changes, partners, width } = model
  const hasNotes = notes !== NO_NOTES
  const finder = useMemo(() => (hasNotes ? lineFinder(diff, rows) : null), [hasNotes, diff, rows])
  const notesByRow = useMemo(() => {
    const groups = new Map<number, DiffNote[]>()
    for (const note of notes.items) {
      const row = finder!.rowOf(note.side, note.line)
      groups.set(row, [...(groups.get(row) ?? []), note])
    }
    return [...groups]
  }, [notes.items, finder])
  const [heights, setHeights] = useState<ReadonlyMap<number, number>>(new Map())
  const onHeight = useCallback((row: number, height: number) => {
    setHeights((old) => ((old.get(row) ?? 0) === height ? old : new Map([...old, [row, height]])))
  }, [])
  const gaps = useMemo<Gap[]>(() => [...heights].flatMap(([row, size]) => (size ? [{ after: row, height: size }] : [])), [heights])
  const { ref, start, end, topOf, height, onScroll, reveal } = useRowWindow(rows.length, rowHeight, gaps.length ? gaps : undefined)
  const frame = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const drag = useRef<{ from: LineKey; base: ReadonlySet<LineKey>; add: boolean } | null>(null)

  // Open at the first change when showing the full file, but stay there when lines are staged.
  const firstChange = changes[0]?.start ?? 0
  const isFull = rows[0]?.kind !== 'hunk'
  useLayoutEffect(() => {
    if (isFull) reveal(firstChange, 'center')
    // oxlint-disable-next-line react/exhaustive-deps
  }, [isFull])

  const stepChange = useCallback(
    (step: number) => {
      const element = ref.current
      if (!element) return
      const middle = element.scrollTop + element.clientHeight / 2
      const next = step > 0 ? changes.find((c) => topOf(c.start) > middle + rowHeight) : changes.findLast((c) => topOf(c.end) < middle - rowHeight)
      if (!next) return
      element.scrollTop = (topOf(next.start) + topOf(next.end)) / 2 - element.clientHeight / 2
      onScroll()
    },
    [changes, onScroll, ref, rowHeight, topOf]
  )
  useEffect(() => registerDiffKey('stepChange', stepChange), [stepChange])

  // Scrolls to a conversation, and again when those above it have made room for themselves.
  const sought = useRef<string | null>(null)
  useLayoutEffect(() => {
    sought.current = notes.reveal
    const stop = setTimeout(() => (sought.current = null), 500)
    return () => clearTimeout(stop)
  }, [notes.reveal])
  useLayoutEffect(() => {
    const row = sought.current && notesByRow.find(([, group]) => group.some(({ id }) => id === sought.current))?.[0]
    if (typeof row !== 'number' || !ref.current) return
    ref.current.scrollTop = Math.max(0, topOf(Math.max(row, 0)) - 4 * rowHeight)
    onScroll()
  }, [notes.reveal, notesByRow, topOf, onScroll, ref, rowHeight])

  // ---- Picking lines to comment on ----
  const noting = useRef<{ from: Spot; range: LineRange } | null>(null)
  const [dragged, setDragged] = useState<LineRange | null>(null)
  const spotAt = (target: EventTarget): Spot | null => {
    const gutter = (target as HTMLElement).closest?.<HTMLElement>('[data-key]')
    if (!gutter) return null
    const [hunk, index] = gutter.dataset.key!.split(':').map(Number) as [number, number]
    const { side } = gutter.dataset
    return { hunk, index, side: side === 'both' ? (diff.hunks[hunk]!.lines[index]!.kind === 'del' ? 'old' : 'new') : (side as DiffSide) }
  }
  const extendNote = (to: Spot | null): void => {
    const { current } = noting
    // On two sides, a drag stays on the side it started on.
    if (!current || !to || (split && to.side !== current.from.side)) return
    const range = rangeBetween(diff, current.from, to)
    if (!range) return
    current.range = range
    setDragged(range)
  }
  const startNote = (from: Spot): void => {
    const range = rangeBetween(diff, from, from)
    if (!range) return
    noting.current = { from, range }
    setDragged(range)
    const finish = (): void => {
      const done = noting.current
      noting.current = null
      setDragged(null)
      if (done) notes.onRange?.(done.range)
    }
    window.addEventListener('mouseup', finish, { once: true })
  }
  const noted = dragged ?? notes.range
  const [noteFrom, noteTo] = noted && finder ? [finder.find(noted.startSide, noted.startLine), finder.find(noted.side, noted.line)] : [null, null]
  const isNoted = (hunk: number, index: number, side: CodeProps['side']): boolean =>
    noteFrom !== null && noteTo !== null && hunk === noteFrom.hunk && index >= noteFrom.index && index <= noteTo.index && (side === 'both' || side === noteTo.side)

  const marksFor = useMemo(() => markFinder(diff, partners), [diff, partners])

  const { keysInOrder, positions } = useMemo(() => {
    const keys: LineKey[] = []
    diff.hunks.forEach((hunk, h) => hunk.lines.forEach((line, i) => line.kind !== 'context' && keys.push(lineKey(h, i))))
    return { keysInOrder: keys, positions: new Map(keys.map((key, i) => [key, i])) }
  }, [diff])
  const keyAt = (target: EventTarget): LineKey | null =>
    ((target as HTMLElement).closest?.<HTMLElement>('[data-key]')?.dataset.key as LineKey | undefined) ?? null
  const extend = (to: LineKey): void => {
    if (!drag.current) return
    const { from, base, add } = drag.current
    const [a, b] = [positions.get(from) ?? 0, positions.get(to) ?? 0]
    const next = new Set(base)
    for (const key of keysInOrder.slice(Math.min(a, b), Math.max(a, b) + 1)) {
      if (add) next.add(key)
      else next.delete(key)
    }
    onPick(next)
  }

  const code = (hunk: number, index: number | null, side: CodeProps['side']): ReactNode => {
    const line = index === null ? null : diff.hunks[hunk]!.lines[index]!
    const key = index === null ? null : lineKey(hunk, index)
    return (
      <Code
        line={line}
        side={side}
        selected={key !== null && (picked.has(key) || isNoted(hunk, index!, side))}
        selectable={working ? line !== null && line.kind !== 'context' : notes.onRange !== null && index !== null && finder!.canComment(hunk, index)}
        dataKey={key}
        before={before}
        after={after}
        marks={line && line.kind !== 'context' ? marksFor(hunk, index!) : undefined}
      />
    )
  }

  return (
    <div
      ref={frame}
      className={`diff-frame ${split ? 'is-split' : ''} ${notes.onRange ? 'is-reviewed' : ''}`}
      style={{ fontSize, tabSize, ['--row' as string]: `${rowHeight}px`, ['--columns' as string]: width }}
    >
      <div
        className="scroll diff-rows"
        ref={ref}
        tabIndex={0}
        aria-label="Diff"
        onScroll={onScroll}
        onWheel={(event) => {
          if (scroller.current) scroller.current.scrollLeft += event.deltaX || (event.shiftKey ? event.deltaY : 0)
        }}
        onMouseDown={(event) => {
          const key = keyAt(event.target)
          if (!key || event.button !== 0) return
          event.preventDefault()
          if (!working) return startNote(spotAt(event.target)!)
          drag.current = { from: key, base: picked, add: !picked.has(key) }
          extend(key)
          window.addEventListener('mouseup', () => (drag.current = null), { once: true })
        }}
        onMouseOver={(event) => {
          if (noting.current) return extendNote(spotAt(event.target))
          const key = drag.current && keyAt(event.target)
          if (key) extend(key)
        }}
      >
        <div style={{ height, position: 'relative' }}>
          {rows.slice(start, end).map((row, i) => {
            const top = topOf(start + i)
            if (row.kind === 'hunk') {
              const hunk = diff.hunks[row.hunk]!
              return (
                <div key={`h${row.hunk}`} className="hunk-row" style={{ top }}>
                  <span className="ellipsis">
                    Lines {hunk.newStart}–{hunk.newStart + Math.max(0, hunk.newCount - 1)} <span className="muted">{hunk.section}</span>
                  </span>
                  {working === 'unstaged' && (
                    <>
                      <button type="button" className="text-button is-danger" {...tip('Discard hunk', { text: 'Removes this block of changes from the file. You can undo this.' })} onClick={() => onAct(hunkKeys(diff, row.hunk), 'discard')}>Discard hunk</button>
                      <button type="button" className="text-button" {...tip('Stage hunk', { text: 'Adds only this block of changes to the next commit. To pick single lines, click or drag over their numbers.' })} onClick={() => onAct(hunkKeys(diff, row.hunk), 'stage')}>Stage hunk</button>
                    </>
                  )}
                  {working === 'staged' && <button type="button" className="text-button" onClick={() => onAct(hunkKeys(diff, row.hunk), 'unstage')}>Unstage hunk</button>}
                </div>
              )
            }
            if (row.kind === 'line') return <div key={`${row.hunk}:${row.index}`} className="diff-row" style={{ top }}>{code(row.hunk, row.index, 'both')}</div>
            return (
              <div key={`${row.hunk}:${row.left}:${row.right}`} className="diff-row" style={{ top }}>
                {code(row.hunk, row.left, 'old')}
                {code(row.hunk, row.right, 'new')}
              </div>
            )
          })}
          {notesByRow.map(([row, group]) => (
            <NoteBox key={row} row={row} top={topOf(row + 1) - (heights.get(row) ?? 0)} onHeight={onHeight}>
              {group.map(({ id, node }) => <div key={id}>{node}</div>)}
            </NoteBox>
          ))}
        </div>
      </div>
      <div className="overview" aria-hidden="true">
        {rows.length > 60 && changes.slice(0, 500).map((c) => (
          <i key={c.start} style={{ top: `${(topOf(c.start) / height) * 100}%`, height: `max(3px, ${((topOf(c.end) - topOf(c.start)) / height) * 100}%)` }} />
        ))}
      </div>
      <div className="code-scroll" ref={scroller} onScroll={(e) => frame.current?.style.setProperty('--sx', `${e.currentTarget.scrollLeft}px`)}>
        <div />
      </div>
      {changes.length > 1 && (
        <div className="change-steps">
          <IconButton label="Previous change" command="diff.previousChange" onClick={() => stepChange(-1)}><ArrowUp size={14} /></IconButton>
          <IconButton label="Next change" command="diff.nextChange" onClick={() => stepChange(1)}><ArrowDown size={14} /></IconButton>
        </div>
      )}
    </div>
  )
}
