import { ArrowLeft, Columns2, FileText, History, Pilcrow, Rows2, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { buildPatch, parseDiff, type FileDiff, type LineKey } from '../../../../shared/diff'
import type { DiffPayload, DiffSource } from '../../../../shared/types'
import { errorInfo, git } from '../../lib/api'
import { plural, shortSha } from '../../lib/format'
import { firstLines, useHighlight } from '../../lib/highlight'
import { discardHint } from '../../lib/hints'
import { useDark } from '../../lib/theme'
import { applyLines, discard, stage, unstage } from '../../store/actions'
import { commandKeys, registerDiffKey } from '../../store/commands'
import { setView } from '../../store/navigate'
import { getRepo, useApp, useRepo, useRepoPath } from '../../store/state'
import { updateSettings } from '../../store/ui'
import { Empty, FileTitle, IconButton } from '../bits'
import { tip } from '../Tooltip'
import { DiffLines, type DiffNotes } from './DiffLines'
import { ImageDiff } from './ImageDiff'
import { buildModel } from './model'

const usePrefs = create<{ ignoreWhitespace: boolean; fullFile: boolean }>()(() => ({ ignoreWhitespace: false, fullFile: false }))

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

function countLines(diff: FileDiff | null): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const { lines } of diff?.hunks ?? []) {
    for (const { kind } of lines) {
      if (kind === 'add') additions++
      else if (kind === 'del') deletions++
    }
  }
  return { additions, deletions }
}

/** Both versions of the file, up to the last line that the diff shows. */
function shownText(payload: DiffPayload | null, diff: FileDiff | null): [string | null, string | null] {
  const last = diff?.hunks.at(-1)
  if (!payload || !last) return [null, null]
  return [
    payload.oldText && firstLines(payload.oldText, last.oldStart + last.oldCount),
    payload.newText && firstLines(payload.newText, last.newStart + last.newCount)
  ]
}

const NOTHING: ReadonlySet<LineKey> = new Set()

interface DiffViewProps {
  source: DiffSource
  /** Leaves out the ways to other views. */
  embedded?: boolean
  /** Shown beside the name of the file, instead of where the diff is from. */
  about?: string
  /** Conversations about the lines. */
  notes?: DiffNotes
  /** More buttons for the bar above the diff. */
  children?: ReactNode
}

export function DiffView({ source, embedded, about, notes, children }: DiffViewProps) {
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
  const [oldText, newText] = useMemo(() => shownText(payload, diff), [payload, diff])
  const before = useHighlight(oldText, oldPath, dark)
  const after = useHighlight(newText, source.path, dark)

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

  useEffect(() => registerDiffKey('primary', primary), [primary])

  const stageTip = (what: 'file' | 'lines') =>
    tip(`${working === 'staged' ? 'Unstage' : 'Stage'} ${what}`, {
      text:
        working === 'staged'
          ? `Takes ${what === 'file' ? 'this file' : 'the selected lines'} out of the next commit. The changes stay in your files.`
          : `Adds ${what === 'file' ? 'this file' : 'only the selected lines'} to the next commit.`,
      keys: commandKeys('diff.stage')
    })

  const { additions, deletions } = useMemo(() => countLines(diff), [diff])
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
      <DiffLines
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
        notes={notes}
      />
    )
  }
  const lines = payload && !payload.image && !payload.tooLarge && !payload.binary && (diff?.hunks.length ?? 0) > 0

  return (
    <div className={`diff ${fresh ? '' : 'is-stale'}`}>
      <div className="view-head">
        {!embedded && (
          <IconButton label="Back to graph" command="diff.close" onClick={() => setView(path, { kind: 'graph' })}>
            <ArrowLeft size={16} />
          </IconButton>
        )}
        <div className="view-title">
          <FileTitle path={source.path} />
          <span className="muted">{about ?? describe(source)}</span>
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
        {children}
        <span className="head-divider" />
        <IconButton label={prefs.fullFile ? 'Show only changes' : 'Show full file'} hint={prefs.fullFile ? 'Hides the parts of the file that did not change.' : 'Also shows the parts of the file that did not change.'} active={prefs.fullFile} onClick={() => usePrefs.setState({ fullFile: !prefs.fullFile })}><FileText size={15} /></IconButton>
        <IconButton label="Ignore whitespace" hint={prefs.ignoreWhitespace ? 'On. Click to see changes to spaces and tabs again.' : 'Hides changes that only touch spaces and tabs.'} active={prefs.ignoreWhitespace} onClick={() => usePrefs.setState({ ignoreWhitespace: !prefs.ignoreWhitespace })}><Pilcrow size={15} /></IconButton>
        <IconButton label={split ? 'Unified view' : 'Split view'} hint={split ? 'Shows old and new lines in one column.' : 'Shows the old version on the left and the new one on the right.'} command="diff.split" onClick={() => updateSettings({ diffSplit: !split })}>{split ? <Rows2 size={15} /> : <Columns2 size={15} />}</IconButton>
        {!embedded && file?.status !== '?' && (
          <>
            <IconButton label="File history" hint="Lists every commit that changed this file." onClick={() => setView(path, { kind: 'history', path: working ? oldPath : source.path, rev })}><History size={15} /></IconButton>
            <IconButton label="Blame" hint="Shows who last changed each line, and in which commit." onClick={() => setView(path, { kind: 'blame', path: source.path, rev })}><UserRound size={15} /></IconButton>
          </>
        )}
      </div>
      {/* Without lines to put them below, they come first. */}
      {payload && !lines && notes && notes.items.length > 0 && <div className="scroll note-list">{notes.items.map(({ id, node }) => <div key={id}>{node}</div>)}</div>}
      {body()}
    </div>
  )
}

/** The diff that belongs to the current view. */
export function CurrentDiff() {
  const path = useRepoPath()
  const view = useRepo((r) => r.view)
  if (view.kind !== 'diff' || !getRepo(path)) return null
  const { source } = view
  return <DiffView key={`${source.kind}:${source.path}`} source={source} />
}
