import { ArrowDown, ArrowUp } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { Resolution } from '../../../shared/ipc'
import { parseConflicts, resolveConflicts, type ConflictPick, type MergeSegment } from '../../../shared/conflict'
import type { ConflictContent } from '../../../shared/types'
import { plural } from '../lib/format'
import { patchRepo, useRepo, useRepoPath, type MergeWork } from '../store/state'
import { IconButton, Splitter } from './bits'
import { tip } from './Tooltip'

type Conflict = Extract<MergeSegment, { kind: 'conflict' }>
type Side = ConflictPick['side']

const CONTEXT = 3
/** Stands in the result for a conflict that has not been decided yet. */
const placeholder = (id: number): string => `<<<<<<< conflict ${id + 1} is not resolved >>>>>>>`
/** Also finds one that has been edited a little. */
const PLACEHOLDER = /<{7} conflict \d|\d is not resolved/g

function Common({ lines, first, last }: { lines: string[]; first: boolean; last: boolean }) {
  const [open, setOpen] = useState(false)
  const head = first ? 0 : CONTEXT
  const tail = last ? 0 : CONTEXT
  if (open || lines.length <= head + tail + 1) return <pre className="merge-common">{lines.join('\n')}</pre>
  return (
    <>
      {head > 0 && <pre className="merge-common">{lines.slice(0, head).join('\n')}</pre>}
      <button type="button" className="merge-fold" onClick={() => setOpen(true)}>
        Show {plural(lines.length - head - tail, 'unchanged line')}
      </button>
      {tail > 0 && <pre className="merge-common">{lines.slice(-tail).join('\n')}</pre>}
    </>
  )
}

interface SideProps {
  conflict: Conflict
  side: Side
  picks: ConflictPick[]
  disabled: boolean
  onChange: (picks: ConflictPick[]) => void
}

function ConflictSide({ conflict, side, picks, disabled, onChange }: SideProps) {
  const lines = conflict[side]
  const chosen = new Set(picks.filter((p) => p.side === side).map((p) => p.line))
  const all = lines.length > 0 && chosen.size === lines.length
  const others = picks.filter((p) => p.side !== side)
  return (
    <div className={`merge-side is-${side}`}>
      <label className="merge-side-head">
        <input
          type="checkbox"
          checked={all}
          disabled={disabled || lines.length === 0}
          ref={(el) => {
            if (el) el.indeterminate = chosen.size > 0 && !all
          }}
          onChange={() => onChange(all ? others : [...others, ...lines.map((_, line) => ({ side, line }))])}
        />
        {lines.length === 0 ? 'Nothing on this side' : `Take ${plural(lines.length, 'line')}`}
      </label>
      {lines.map((text, line) => (
        // Lines never move while a conflict is open, so the position identifies them.
        // eslint-disable-next-line react/no-array-index-key
        <label key={line} className={`merge-line ${chosen.has(line) ? 'is-picked' : ''}`}>
          <input
            type="checkbox"
            checked={chosen.has(line)}
            disabled={disabled}
            aria-label={`Take line ${line + 1}`}
            onChange={() => {
              if (chosen.has(line)) return onChange(picks.filter((p) => p.side !== side || p.line !== line))
              const mine = [...picks.filter((p) => p.side === side), { side, line }].toSorted((a, b) => a.line - b.line)
              const sideFirst = picks[0] === undefined || picks[0].side === side
              onChange(sideFirst ? [...mine, ...others] : [...others, ...mine])
            }}
          />
          <pre>{text || ' '}</pre>
        </label>
      ))}
    </div>
  )
}

const UNTOUCHED: Pick<MergeWork, 'picks' | 'neither' | 'manual'> = { picks: {}, neither: [], manual: null }

/** Text fields turn Windows line endings into plain ones. Puts them back if the file uses them. */
function withLineEndings(text: string, original: string): string {
  const windows = original.split('\r\n').length - 1
  const all = original.split('\n').length - 1
  return windows > all / 2 ? text.replace(/\r?\n/g, '\r\n') : text
}

const EDITED = 'You have edited the result by hand. Drop those edits to use this again.'

export function TextMerge({ content, onResolve }: { content: ConflictContent; onResolve: (r: Resolution) => void }) {
  const path = useRepoPath()
  const operation = useRepo((r) => r.meta.operation)
  const ours = operation?.ours ?? 'current'
  const theirs = operation?.theirs ?? 'incoming'
  const segments = useMemo(() => parseConflicts(content.merged), [content.merged])
  const conflicts = useMemo(() => segments.filter((s): s is Conflict => s.kind === 'conflict'), [segments])
  const saved = useRepo((r) => r.merges[content.path])
  const { picks, neither, manual } = saved?.merged === content.merged ? saved : UNTOUCHED
  const update = (patch: Partial<MergeWork>): void =>
    patchRepo(path, ({ merges }) => ({
      merges: { ...merges, [content.path]: { merged: content.merged, picks, neither, manual, ...patch } }
    }))
  const [height, setHeight] = useState(240)
  const top = useRef<HTMLDivElement>(null)
  const position = useRef(-1)

  const decided = (id: number): boolean => (picks[id]?.length ?? 0) > 0 || neither.includes(id)
  const open = conflicts.filter((c) => !decided(c.id))
  const generated = useMemo(() => {
    const shown = segments.map((s): MergeSegment =>
      s.kind === 'conflict' && !(picks[s.id]?.length || neither.includes(s.id)) ? { kind: 'common', lines: [placeholder(s.id)] } : s
    )
    return resolveConflicts(shown, picks)
  }, [segments, picks, neither])
  const text = manual ?? generated
  const unresolved = new Set(text.split('\n').filter((line) => line.match(PLACEHOLDER))).size

  const pick = (id: number, next: ConflictPick[]): void =>
    update({ picks: { ...picks, [id]: next }, neither: neither.filter((n) => n !== id) })
  const takeNeither = (id: number): void =>
    update({ picks: { ...picks, [id]: [] }, neither: [...neither.filter((n) => n !== id), id] })
  const takeAll = (side: Side): void =>
    update({
      neither: conflicts.filter((c) => c[side].length === 0).map((c) => c.id),
      picks: Object.fromEntries(conflicts.map((c) => [c.id, c[side].map((_, line) => ({ side, line }))]))
    })
  const takeAllHint = (from: string): string =>
    manual === null ? `Settles every conflict in this file with the version from ${from}.` : EDITED
  const step = (by: number): void => {
    if (conflicts.length === 0) return
    position.current = (position.current + by + conflicts.length) % conflicts.length
    top.current?.querySelectorAll('.merge-conflict')[position.current]?.scrollIntoView({ block: 'center' })
  }

  return (
    <>
      <div className="merge-heads">
        <div className="is-ours"><b>A</b> <span className="ellipsis">{ours}</span><button type="button" className="text-button" disabled={manual !== null} {...tip('Take all of A', { text: takeAllHint(ours) })} onClick={() => takeAll('ours')}>Take all of A</button></div>
        <div className="is-theirs"><b>B</b> <span className="ellipsis">{theirs}</span><button type="button" className="text-button" disabled={manual !== null} {...tip('Take all of B', { text: takeAllHint(theirs) })} onClick={() => takeAll('theirs')}>Take all of B</button></div>
      </div>
      <div className="scroll merge-body" ref={top}>
        {segments.map((segment, i) =>
          segment.kind === 'common' ? (
            // eslint-disable-next-line react/no-array-index-key -- segments never move
            <Common key={i} lines={segment.lines} first={i === 0} last={i === segments.length - 1} />
          ) : (
            <section key={`c${segment.id}`} className={`merge-conflict ${decided(segment.id) ? 'is-decided' : ''}`} aria-label={`Conflict ${segment.id + 1}`}>
              <header>
                <span>Conflict {segment.id + 1} of {conflicts.length}</span>
                <button
                  type="button"
                  className="text-button"
                  disabled={manual !== null}
                  {...tip('Take neither', { text: manual === null ? 'Leaves both versions of this part out of the file.' : EDITED })}
                  onClick={() => takeNeither(segment.id)}
                >
                  {neither.includes(segment.id) ? 'Taking neither' : 'Take neither'}
                </button>
              </header>
              <div className="merge-sides">
                {(['ours', 'theirs'] as const).map((side) => (
                  <ConflictSide key={side} conflict={segment} side={side} picks={picks[segment.id] ?? []} disabled={manual !== null} onChange={(next) => pick(segment.id, next)} />
                ))}
              </div>
            </section>
          )
        )}
      </div>
      <Splitter direction="y" label="Result height" value={height} min={100} max={700} invert onChange={setHeight} />
      <div className="merge-result" style={{ height }}>
        <div className="list-head">
          <span>Result</span>
          <span className={unresolved > 0 ? 'is-conflict' : 'is-added'}>
            {unresolved > 0 ? `${plural(unresolved, 'conflict')} left` : 'All conflicts resolved'}
          </span>
          {manual !== null && <button type="button" className="text-button" {...tip('Drop my edits', { text: 'Builds the result from the picks above again. What you typed below is lost.' })} onClick={() => update({ manual: null })}>Drop my edits and use picks</button>}
          <span className="spacer" />
          <IconButton label="Previous conflict" onClick={() => step(-1)}><ArrowUp size={14} /></IconButton>
          <IconButton label="Next conflict" onClick={() => step(1)}><ArrowDown size={14} /></IconButton>
          <button
            type="button"
            className="button is-small is-primary"
            disabled={unresolved > 0 || (manual === null && open.length > 0)}
            {...tip('Save and mark resolved', { text: unresolved > 0 ? 'Choose what to keep for every conflict first, or edit the result by hand.' : 'Writes the result to the file and stages it.' })}
            onClick={() => onResolve({ kind: 'content', text: manual === null ? text : withLineEndings(text, content.merged) })}
          >
            Save and mark resolved
          </button>
        </div>
        <textarea spellCheck={false} aria-label="Merge result" value={text} onChange={(e) => update({ manual: e.target.value })} />
      </div>
    </>
  )
}
