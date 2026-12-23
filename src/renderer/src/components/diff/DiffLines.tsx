import { ArrowDown, ArrowUp } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { hunkKeys, lineKey, type FileDiff, type LineKey } from '../../../../shared/diff'
import type { Highlighted } from '../../lib/highlight'
import { useRowWindow } from '../../lib/useRowWindow'
import { registerDiffKey } from '../../store/commands'
import { IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Code, type CodeProps } from './Code'
import { markFinder, type Model } from './model'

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
}

export function DiffLines({ diff, model, split, before, after, fontSize, tabSize, working, picked, onPick, onAct }: DiffLinesProps) {
  const rowHeight = Math.round(fontSize * 1.65)
  const { rows, changes, partners, width } = model
  const { ref, start, end, onScroll, reveal } = useRowWindow(rows.length, rowHeight)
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
      const middle = (element.scrollTop + element.clientHeight / 2) / rowHeight
      const next = step > 0 ? changes.find((c) => c.start > middle + 1) : changes.findLast((c) => c.end < middle - 1)
      if (!next) return
      element.scrollTop = (next.start + (next.end - next.start) / 2) * rowHeight - element.clientHeight / 2
      onScroll()
    },
    [changes, onScroll, ref, rowHeight]
  )
  useEffect(() => registerDiffKey('stepChange', stepChange), [stepChange])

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
        selected={key !== null && picked.has(key)}
        selectable={working !== null}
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
      className={`diff-frame ${split ? 'is-split' : ''}`}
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
          drag.current = { from: key, base: picked, add: !picked.has(key) }
          extend(key)
          window.addEventListener('mouseup', () => (drag.current = null), { once: true })
        }}
        onMouseOver={(event) => {
          const key = drag.current && keyAt(event.target)
          if (key) extend(key)
        }}
      >
        <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
          {rows.slice(start, end).map((row, i) => {
            const top = (start + i) * rowHeight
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
        </div>
      </div>
      <div className="overview" aria-hidden="true">
        {rows.length > 60 && changes.slice(0, 500).map((c) => (
          <i key={c.start} style={{ top: `${(c.start / rows.length) * 100}%`, height: `max(3px, ${((c.end - c.start) / rows.length) * 100}%)` }} />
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
