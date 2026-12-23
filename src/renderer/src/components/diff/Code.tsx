import { memo, type ReactNode } from 'react'
import type { DiffLine, LineKey, Range } from '../../../../shared/diff'
import type { Highlighted } from '../../lib/highlight'
import { tip } from '../Tooltip'

/** Splits a line into styled parts from its syntax colours and changed ranges. */
function renderText(text: string, tokens: number[] | undefined, colors: string[], marks: Range[] | undefined): ReactNode {
  if (!tokens?.length && !marks?.length) return text
  const cuts = new Set([0, text.length])
  for (let i = 0; tokens && i < tokens.length; i += 3) {
    cuts.add(Math.min(tokens[i]!, text.length))
    cuts.add(Math.min(tokens[i + 1]!, text.length))
  }
  for (const [start, end] of marks ?? []) {
    cuts.add(start)
    cuts.add(end)
  }
  const points = [...cuts].toSorted((a, b) => a - b)
  const parts: ReactNode[] = []
  let token = 0
  for (let i = 0; i < points.length - 1; i++) {
    const [start, end] = [points[i]!, points[i + 1]!]
    while (tokens && token < tokens.length && tokens[token + 1]! <= start) token += 3
    const color = tokens && token < tokens.length && tokens[token]! <= start ? colors[tokens[token + 2]!] : undefined
    const marked = marks?.some(([a, b]) => a <= start && end <= b)
    const part = text.slice(start, end)
    parts.push(
      color || marked ? (
        <span key={start} className={marked ? 'mark' : undefined} style={color ? { color } : undefined}>{part}</span>
      ) : (
        part
      )
    )
  }
  return parts
}

export interface CodeProps {
  line: DiffLine | null
  side: 'old' | 'new' | 'both'
  selected: boolean
  selectable: boolean
  dataKey: LineKey | null
  before: Highlighted | null
  after: Highlighted | null
  marks: Range[] | undefined
}

export const Code = memo(function Code({ line, side, selected, selectable, dataKey, before, after, marks }: CodeProps) {
  if (!line) return <div className="code-half is-void" />
  const source = line.kind === 'del' || side === 'old' ? before : after
  const number = line.kind === 'del' || side === 'old' ? line.oldLine : line.newLine
  const text = line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text
  const changed = line.kind !== 'context'
  return (
    <div className={`code-half is-${line.kind} ${selected ? 'is-picked' : ''}`}>
      <div className={`gutter ${selectable && changed ? 'is-selectable' : ''}`} data-key={selectable && changed ? dataKey : undefined}>
        {side === 'both' && <span>{line.oldLine}</span>}
        <span>{side === 'old' ? line.oldLine : line.newLine}</span>
        <i>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</i>
      </div>
      <div className="code">
        <pre>{renderText(text, source?.lines?.[(number ?? 0) - 1], source?.colors ?? [], marks)}</pre>
        {line.noNewline && <span className="no-newline" {...tip('No newline at end of file')}>⊘</span>}
      </div>
    </div>
  )
})
