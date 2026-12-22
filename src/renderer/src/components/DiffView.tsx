import { ArrowDown, ArrowLeft, ArrowUp, Columns2, FileText, History, Pilcrow, Rows2, UserRound } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import {
  buildPatch,
  changedRanges,
  hunkKeys,
  lineKey,
  parseDiff,
  type DiffLine,
  type FileDiff,
  type LineKey,
  type Range
} from '../../../shared/diff'
import type { DiffPayload, DiffSource } from '../../../shared/types'
import { errorInfo, git } from '../lib/api'
import { plural, shortSha, splitPath } from '../lib/format'
import { useHighlight, type Highlighted } from '../lib/highlight'
import { discardHint } from '../lib/hints'
import { useRowWindow } from '../lib/useRowWindow'
import { applyLines, discard, stage, unstage } from '../store/actions'
import { commandKeys, registerDiffKeys } from '../store/commands'
import { setView } from '../store/repos'
import { getRepo, useApp, useRepo, useRepoPath } from '../store/state'
import { updateSettings } from '../store/ui'
import { Empty, IconButton } from './bits'
import { tip } from './Tooltip'

const usePrefs = create<{ ignoreWhitespace: boolean; fullFile: boolean }>()(() => ({ ignoreWhitespace: false, fullFile: false }))

type Row =
  | { kind: 'hunk'; hunk: number }
  | { kind: 'line'; hunk: number; index: number }
  | { kind: 'pair'; hunk: number; left: number | null; right: number | null }

interface Model {
  rows: Row[]
  /** First row of each group of changes. */
  changes: { start: number; end: number }[]
  /** For each changed line, the line it replaced or was replaced by. */
  partners: Map<LineKey, number>
  width: number
}

function buildModel(diff: FileDiff, split: boolean, fullFile: boolean, tabSize: number): Model {
  const rows: Row[] = []
  const changes: Model['changes'] = []
  const partners = new Map<LineKey, number>()
  let width = 0
  diff.hunks.forEach((hunk, h) => {
    if (!fullFile) rows.push({ kind: 'hunk', hunk: h })
    const { lines } = hunk
    for (const { text } of lines) {
      const tabs = text.includes('\t') ? text.split('\t').length - 1 : 0
      width = Math.max(width, text.length + tabs * (tabSize - 1))
    }
    let i = 0
    while (i < lines.length) {
      if (lines[i]!.kind === 'context') {
        rows.push(split ? { kind: 'pair', hunk: h, left: i, right: i } : { kind: 'line', hunk: h, index: i })
        i++
        continue
      }
      const start = rows.length
      const removed: number[] = []
      const added: number[] = []
      for (; i < lines.length && lines[i]!.kind !== 'context'; i++) (lines[i]!.kind === 'del' ? removed : added).push(i)
      for (let n = 0; n < Math.min(removed.length, added.length); n++) {
        partners.set(lineKey(h, removed[n]!), added[n]!)
        partners.set(lineKey(h, added[n]!), removed[n]!)
      }
      if (split) {
        for (let n = 0; n < Math.max(removed.length, added.length); n++) {
          rows.push({ kind: 'pair', hunk: h, left: removed[n] ?? null, right: added[n] ?? null })
        }
      } else for (const index of [...removed, ...added]) rows.push({ kind: 'line', hunk: h, index })
      changes.push({ start, end: rows.length })
    }
  })
  return { rows, changes, partners, width }
}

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

interface CodeProps {
  line: DiffLine | null
  side: 'old' | 'new' | 'both'
  selected: boolean
  selectable: boolean
  dataKey: LineKey | null
  before: Highlighted | null
  after: Highlighted | null
  marks: Range[] | undefined
}

const Code = memo(function Code({ line, side, selected, selectable, dataKey, before, after, marks }: CodeProps) {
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

function useDiff(path: string, source: DiffSource, force: boolean) {
  const { ignoreWhitespace, fullFile } = usePrefs()
  const working = source.kind === 'staged' || source.kind === 'unstaged'
  const revision = useRepo((r) => (working ? r.revision : 0))
  const key = JSON.stringify([source, ignoreWhitespace, fullFile, force])
  const [state, setState] = useState<{ key: string; revision: number; payload: DiffPayload | null; error: string | null }>({ key: '', revision: 0, payload: null, error: null })
  useEffect(() => {
    let current = true
    git(path)
      .diff(source, { ignoreWhitespace, fullFile, force })
      .then((payload) => {
        if (!current) return
        // Keep the same payload when nothing changed, so scroll position and selection survive.
        setState((old) => {
          const same = old.key === key && old.payload?.patch === payload.patch && old.payload.newText === payload.newText
          return { key, revision, payload: same ? old.payload : payload, error: null }
        })
      })
      .catch((error: unknown) => current && setState({ key, revision, payload: null, error: errorInfo(error).message }))
    return () => {
      current = false
    }
    // `key` stands for every input to the diff.
    // eslint-disable-next-line react/exhaustive-deps
  }, [path, key, revision])
  const fresh = state.key === key
  return { payload: state.payload, error: state.error, fresh, current: fresh && state.revision === revision }
}

function describe(source: DiffSource): string {
  if (source.kind === 'unstaged') return 'Unstaged changes'
  if (source.kind === 'staged') return 'Staged changes'
  if (source.kind === 'commit') return shortSha(source.sha)
  return `${shortSha(source.from)} to ${shortSha(source.to)}`
}

const NOTHING: ReadonlySet<LineKey> = new Set()

export function DiffView({ source, embedded }: { source: DiffSource; embedded?: boolean }) {
  const path = useRepoPath()
  const split = useApp((s) => s.settings.diffSplit)
  const fontSize = useApp((s) => s.settings.diffFontSize)
  const tabSize = useApp((s) => s.settings.tabSize)
  const dark = useDark()
  const prefs = usePrefs()
  const [force, setForce] = useState(false)
  const { payload, error, fresh, current } = useDiff(path, source, force)
  const diff = useMemo(() => (payload ? parseDiff(payload.patch) : null), [payload])
  const model = useMemo(() => (diff ? buildModel(diff, split, prefs.fullFile, tabSize) : null), [diff, split, prefs.fullFile, tabSize])
  const oldPath = 'oldPath' in source && source.oldPath ? source.oldPath : source.path
  const before = useHighlight(payload?.oldText ?? null, oldPath, dark)
  const after = useHighlight(payload?.newText ?? null, source.path, dark)

  const working = source.kind === 'staged' || source.kind === 'unstaged' ? source.kind : null
  // Hidden whitespace changes would make a partial patch that does not apply.
  const selectable = working !== null && !prefs.ignoreWhitespace
  const file = useRepo((r) => (working ? r.status[working].find((f) => f.path === source.path) : undefined))

  // A selection belongs to the diff it was made in, and goes away with it.
  const [selection, setSelection] = useState<{ diff: FileDiff | null; keys: ReadonlySet<LineKey> }>({ diff: null, keys: NOTHING })
  const picked = selection.diff === diff ? selection.keys : NOTHING
  const setPicked = useCallback((keys: ReadonlySet<LineKey>) => setSelection({ diff, keys }), [diff])

  // Line numbers only mean something in the diff they came from, so wait for each change to load.
  const applying = useRef(false)
  const act = useCallback(
    (keys: ReadonlySet<LineKey>, target: 'stage' | 'unstage' | 'discard') => {
      if (!diff || !current || applying.current) return
      applying.current = true
      void applyLines(path, buildPatch(diff, source.path, keys, target !== 'stage'), target, source.path).finally(() => {
        applying.current = false
      })
    },
    [diff, current, path, source.path]
  )
  const primary = useCallback(() => {
    if (!working) return
    const target = working === 'staged' ? 'unstage' : 'stage'
    if (picked.size > 0) act(picked, target)
    else if (file) void (working === 'staged' ? unstage : stage)(path, [file])
  }, [working, picked, act, file, path])

  const stageTip = (what: 'file' | 'lines') =>
    tip(`${working === 'staged' ? 'Unstage' : 'Stage'} ${what}`, {
      text:
        working === 'staged'
          ? `Takes ${what === 'file' ? 'this file' : 'the selected lines'} out of the next commit. The changes stay in your files.`
          : `Adds ${what === 'file' ? 'this file' : 'only the selected lines'} to the next commit.`,
      keys: commandKeys('diff.stage')
    })

  const additions = diff?.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === 'add').length, 0) ?? 0
  const deletions = diff?.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === 'del').length, 0) ?? 0
  const { dir, name } = splitPath(source.path)
  const rev = source.kind === 'commit' ? source.sha : source.kind === 'range' ? source.to : null

  const body = (): ReactNode => {
    if (error) return <Empty title="This diff could not be loaded"><p>{error}</p></Empty>
    if (!payload || !diff || !model) return <div className="empty" />
    if (payload.image) return <ImageDiff image={payload.image} />
    if (payload.tooLarge) {
      return (
        <Empty title="This diff is very large">
          <button type="button" className="button" onClick={() => setForce(true)}>Load it anyway</button>
        </Empty>
      )
    }
    if (payload.binary) return <Empty title="Binary file"><p>There is no text to compare.</p></Empty>
    if (diff.hunks.length === 0) {
      const mode = diff.oldMode && diff.newMode ? `File mode changed from ${diff.oldMode} to ${diff.newMode}.` : null
      const text = mode ?? (prefs.ignoreWhitespace ? 'Only whitespace differs.' : diff.isNew ? 'The file is empty.' : 'The contents are the same.')
      return <Empty title="No text changes"><p>{text}</p></Empty>
    }
    return (
      <Lines
        diff={diff}
        model={model}
        split={split}
        before={before}
        after={after}
        fontSize={fontSize}
        tabSize={tabSize}
        working={selectable ? working : null}
        picked={picked}
        onPick={setPicked}
        onAct={act}
        onPrimary={primary}
      />
    )
  }

  return (
    <div className={`diff ${fresh ? '' : 'is-stale'}`}>
      <div className="view-head">
        {!embedded && (
          <IconButton label="Back to graph" command="diff.close" onClick={() => setView(path, { kind: 'graph' })}>
            <ArrowLeft size={16} />
          </IconButton>
        )}
        <div className="view-title">
          <span className="ellipsis" {...tip(source.path, { slow: true })}><span className="muted">{dir}</span>{name}</span>
          <span className="muted">{describe(source)}</span>
        </div>
        <span className="file-stat">
          {additions > 0 && <span className="is-added">+{additions}</span>}
          {deletions > 0 && <span className="is-removed">−{deletions}</span>}
        </span>
        <span className="spacer" />
        {picked.size > 0 && working ? (
          <>
            <span className="muted">{plural(picked.size, 'line')} selected</span>
            {working === 'unstaged' && <button type="button" className="button is-small is-danger" {...tip('Discard lines', { text: 'Removes the selected changes from the file. You can undo this.' })} onClick={() => act(picked, 'discard')}>Discard lines</button>}
            <button type="button" className="button is-small is-primary" {...stageTip('lines')} onClick={primary}>{working === 'staged' ? 'Unstage lines' : 'Stage lines'}</button>
          </>
        ) : (
          file && (
            <>
              {working === 'unstaged' && <button type="button" className="button is-small" {...tip('Discard file', { text: discardHint([file]) })} onClick={() => void discard(path, [file])}>Discard file</button>}
              <button type="button" className="button is-small is-primary" {...stageTip('file')} onClick={primary}>{working === 'staged' ? 'Unstage file' : 'Stage file'}</button>
            </>
          )
        )}
        <span className="head-divider" />
        <IconButton label={prefs.fullFile ? 'Show only changes' : 'Show full file'} hint={prefs.fullFile ? 'Hides the parts of the file that did not change.' : 'Also shows the parts of the file that did not change.'} active={prefs.fullFile} onClick={() => usePrefs.setState({ fullFile: !prefs.fullFile })}><FileText size={15} /></IconButton>
        <IconButton label="Ignore whitespace" hint={prefs.ignoreWhitespace ? 'On. Click to see changes to spaces and tabs again.' : 'Hides changes that only touch spaces and tabs.'} active={prefs.ignoreWhitespace} onClick={() => usePrefs.setState({ ignoreWhitespace: !prefs.ignoreWhitespace })}><Pilcrow size={15} /></IconButton>
        <IconButton label={split ? 'Unified view' : 'Split view'} hint={split ? 'Shows old and new lines in one column.' : 'Shows the old version on the left and the new one on the right.'} command="diff.split" onClick={() => updateSettings({ diffSplit: !split })}>{split ? <Rows2 size={15} /> : <Columns2 size={15} />}</IconButton>
        {!embedded && file?.status !== '?' && (
          <>
            <IconButton label="File history" hint="Lists every commit that changed this file." onClick={() => setView(path, { kind: 'history', path: source.path, rev })}><History size={15} /></IconButton>
            <IconButton label="Blame" hint="Shows who last changed each line, and in which commit." onClick={() => setView(path, { kind: 'blame', path: source.path, rev })}><UserRound size={15} /></IconButton>
          </>
        )}
      </div>
      {body()}
    </div>
  )
}

export function useDark(): boolean {
  const theme = useApp((s) => s.settings.theme)
  const [system, setSystem] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const update = (): void => setSystem(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return theme === 'system' ? system : theme === 'dark'
}

/** Finds which characters changed in a line. Works them out on demand, for the lines that come into view. */
function markFinder(diff: FileDiff, partners: Model['partners']): (hunk: number, index: number) => Range[] | undefined {
  const marks = new Map<LineKey, Range[] | undefined>()
  return (hunk, index) => {
    const key = lineKey(hunk, index)
    if (marks.has(key)) return marks.get(key)
    const partner = partners.get(key)
    if (partner === undefined) return undefined
    const lines = diff.hunks[hunk]!.lines
    const isOld = lines[index]!.kind === 'del'
    const [a, b] = isOld ? [index, partner] : [partner, index]
    const found = changedRanges(lines[a]!.text, lines[b]!.text)
    marks.set(lineKey(hunk, a), found?.before)
    marks.set(lineKey(hunk, b), found?.after)
    return isOld ? found?.before : found?.after
  }
}

interface LinesProps {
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
  onPrimary: () => void
}

function Lines({ diff, model, split, before, after, fontSize, tabSize, working, picked, onPick, onAct, onPrimary }: LinesProps) {
  const rowHeight = Math.round(fontSize * 1.65)
  const { rows, changes, partners, width } = model
  const { ref, start, end, onScroll, reveal } = useRowWindow(rows.length, rowHeight)
  const frame = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const drag = useRef<{ from: LineKey; base: ReadonlySet<LineKey>; add: boolean } | null>(null)

  // Open at the first change when showing the full file.
  const firstChange = changes[0]?.start ?? 0
  const isFull = rows[0]?.kind !== 'hunk'
  useLayoutEffect(() => {
    if (isFull) reveal(firstChange, 'center')
  }, [isFull, firstChange, reveal])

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
  useEffect(() => registerDiffKeys({ stepChange, primary: onPrimary }), [stepChange, onPrimary])

  const marksFor = useMemo(() => markFinder(diff, partners), [diff, partners])

  const keysInOrder = useMemo(() => {
    const keys: LineKey[] = []
    diff.hunks.forEach((hunk, h) => hunk.lines.forEach((line, i) => line.kind !== 'context' && keys.push(lineKey(h, i))))
    return keys
  }, [diff])
  const keyAt = (target: EventTarget): LineKey | null =>
    ((target as HTMLElement).closest?.<HTMLElement>('[data-key]')?.dataset.key as LineKey | undefined) ?? null
  const extend = (to: LineKey): void => {
    if (!drag.current) return
    const { from, base, add } = drag.current
    const [a, b] = [keysInOrder.indexOf(from), keysInOrder.indexOf(to)]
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

function ImageDiff({ image }: { image: NonNullable<DiffPayload['image']> }) {
  const [sizes, setSizes] = useState<Record<string, string>>({})
  const side = (title: string, url: string | null) => (
    <figure>
      <figcaption>{title} {url && sizes[title] && <span className="muted">{sizes[title]}</span>}</figcaption>
      {url ? (
        <img src={url} alt={title} onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setSizes((s) => ({ ...s, [title]: `${w} × ${h}` })) }} />
      ) : (
        <p className="muted">{title === 'Before' ? 'Did not exist' : 'Deleted'}</p>
      )}
    </figure>
  )
  return <div className="image-diff">{side('Before', image.before)}{side('After', image.after)}</div>
}

/** The diff that belongs to the current view. */
export function CurrentDiff() {
  const path = useRepoPath()
  const view = useRepo((r) => r.view)
  if (view.kind !== 'diff' || !getRepo(path)) return null
  const { source } = view
  return <DiffView key={`${source.kind}:${source.path}`} source={source} />
}
