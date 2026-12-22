import { ChevronDown, Minus, Plus, TriangleAlert, Undo2 } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import type { ConflictCode, FileChange } from '../../../shared/types'
import { plural } from '../lib/format'
import { discardHint } from '../lib/hints'
import * as actions from '../store/actions'
import { commandKeys, openWorkingFile, registerFileStepper, runCommand } from '../store/commands'
import { fileMenu } from '../store/menus'
import { setView } from '../store/repos'
import { patchRepo, useApp, useRepo, useRepoPath, type Draft } from '../store/state'
import { openMenu, openMenuBelow } from '../store/ui'
import { IconButton } from './bits'
import { FileList, TreeToggle, displayOrder } from './FileList'
import { tip } from './Tooltip'

const CONFLICT_LABEL: Record<ConflictCode, string> = {
  UU: 'Both changed',
  AA: 'Both added',
  DD: 'Both deleted',
  AU: 'Added here',
  UA: 'Added there',
  DU: 'Deleted here',
  UD: 'Deleted there'
}

function Conflicts() {
  const path = useRepoPath()
  const conflicts = useRepo((r) => r.status.conflicts)
  const open = useRepo((r) => (r.view.kind === 'merge' ? r.view.path : null))
  if (conflicts.length === 0) return null
  return (
    <section className="conflicts">
      <div className="list-head is-conflict">
        <TriangleAlert size={14} />
        <span>{plural(conflicts.length, 'conflicted file')}</span>
      </div>
      <div className="conflict-list">
        {conflicts.map((file) => (
          <div key={file.path} className={`file-row is-static ${open === file.path ? 'is-selected' : ''}`} {...tip(file.path, { text: `${CONFLICT_LABEL[file.code]}. Click to choose what to keep.`, slow: true, beside: true })}>
            <button type="button" className="file-main" onClick={() => setView(path, { kind: 'merge', path: file.path })}>
              <span className="status status-U">!</span>
              <span className="file-name">
                <span className="file-base">{file.path.split('/').pop()}</span>
                <span className="file-dir">{CONFLICT_LABEL[file.code]}</span>
              </span>
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

function CommitForm() {
  const path = useRepoPath()
  const draft = useRepo((r) => r.draft)
  const staged = useRepo((r) => r.status.staged.length)
  const unstaged = useRepo((r) => r.status.unstaged.length)
  const conflicts = useRepo((r) => r.status.conflicts.length)
  const operation = useRepo((r) => r.meta.operation)
  const hasHead = useRepo((r) => r.meta.head.sha !== null)
  const branch = useRepo((r) => r.meta.head.branch)
  const busy = useRepo((r) => r.busy !== null)
  /** The remote branch that already has the last commit, if any. */
  const pushed = useRepo((r) => {
    const current = r.meta.refs.find((ref) => ref.kind === 'local' && ref.name === r.meta.head.branch)
    return current?.upstream && !current.upstreamGone && current.ahead === 0 ? current.upstream : null
  })
  const edit = (patch: Partial<Draft>): void => patchRepo(path, (repo) => ({ draft: { ...repo.draft, ...patch } }))

  // Start from the message git prepared for a merge, pick or revert.
  const prepared = operation && operation.kind !== 'rebase' ? operation.message : undefined
  useEffect(() => {
    if (!prepared) return
    patchRepo(path, (repo) => {
      if (repo.draft.summary || repo.draft.body) return {}
      const [summary = '', ...body] = prepared.split('\n')
      return { draft: { ...repo.draft, summary, body: body.join('\n').trim() } }
    })
  }, [prepared, path])

  if (operation) {
    const editable = operation.kind === 'merge'
    return (
      <form className="commit-form" onSubmit={(e) => { e.preventDefault(); void actions.continueOperation(path) }}>
        {editable && (
          <>
            <input data-commit-summary value={draft.summary} placeholder="Merge message" aria-label="Merge message" onChange={(e) => edit({ summary: e.target.value })} />
            <textarea value={draft.body} rows={3} placeholder="Description" aria-label="Description" onChange={(e) => edit({ body: e.target.value })} />
          </>
        )}
        <button type="submit" className="button is-primary is-wide" disabled={busy || conflicts > 0}>
          {conflicts > 0 ? `Resolve ${plural(conflicts, 'file')} to continue` : editable ? 'Commit merge' : `Continue ${operation.kind}`}
        </button>
      </form>
    )
  }

  const length = draft.summary.length
  const ready = draft.summary.trim() !== '' && (staged > 0 || draft.amend)
  const label = draft.amend ? 'Amend last commit' : staged > 0 ? `Commit ${plural(staged, 'file')}` : 'Commit'
  const amendHint = !hasHead
    ? 'There is no commit to change yet.'
    : `Replaces your last commit, to fix its message or add the staged changes.${pushed ? ` It is already on ${pushed}, so you will have to force push afterwards.` : ''}`
  const commitHint = !draft.summary.trim()
    ? 'Write a summary first.'
    : !ready
      ? 'Stage at least one file first.'
      : draft.amend
        ? amendHint
        : `Saves the staged changes on ${branch ?? 'a detached HEAD'}.`
  return (
    <form className="commit-form" onSubmit={(e) => { e.preventDefault(); void actions.commitStaged(path) }}>
      <div className="summary-field">
        <input
          data-commit-summary
          value={draft.summary}
          placeholder="Commit summary"
          aria-label="Commit summary"
          onChange={(e) => edit({ summary: e.target.value })}
        />
        <span className={`summary-count ${length > 72 ? 'is-over' : ''}`} {...tip(length > 72 ? `${length - 72} over` : `${72 - length} characters left`, { text: 'A summary of up to 72 characters is easy to read in logs.' })}>{72 - length}</span>
      </div>
      <textarea value={draft.body} rows={4} placeholder="Description" aria-label="Description" onChange={(e) => edit({ body: e.target.value })} />
      <div className="commit-options">
        <label className="check" {...tip('Amend last commit', { text: amendHint })}>
          <input type="checkbox" checked={draft.amend} disabled={!hasHead} onChange={(e) => void actions.setAmend(path, e.target.checked)} />
          Amend last commit
        </label>
        <label className="check" {...tip('Skip hooks', { text: 'Commits without the checks this repository runs first (its pre-commit and commit-msg hooks).' })}>
          <input type="checkbox" checked={draft.noVerify} onChange={(e) => edit({ noVerify: e.target.checked })} />
          Skip hooks
        </label>
      </div>
      <div className="button-pair">
        <button type="submit" className="button is-primary is-wide" disabled={busy || !ready} {...tip(label, { text: commitHint, keys: commandKeys('commit.run') })}>
          {label}
        </button>
        <button
          type="button"
          className="button is-primary button-caret"
          aria-label="More ways to commit"
          {...tip('More ways to commit', { text: 'Commit and push in one go, or stage everything first.' })}
          onClick={(e) =>
            openMenuBelow(e.currentTarget, [
              { label: 'Commit and push', keys: 'mod+alt+enter', disabled: !ready, run: () => runCommand('commit.push') },
              { label: 'Stage everything and commit', keys: 'mod+shift+enter', disabled: !draft.summary.trim() || staged + unstaged === 0, run: () => runCommand('commit.all') }
            ])
          }
        >
          <ChevronDown size={14} />
        </button>
      </div>
    </form>
  )
}

type Side = 'staged' | 'unstaged'

const these = (files: FileChange[]): string => (files.length === 1 ? 'this file' : `the ${files.length} selected files`)

export function StagingPanel() {
  const path = useRepoPath()
  const { staged, unstaged, conflicts } = useRepo((r) => r.status)
  const view = useRepo((r) => r.view)
  const branch = useRepo((r) => r.meta.head.branch)
  const tree = useApp((s) => s.settings.fileTree)
  const source = view.kind === 'diff' && (view.source.kind === 'staged' || view.source.kind === 'unstaged') ? view.source : null
  const openSide = source?.kind ?? null
  const openPath = source?.path ?? null

  const order = useMemo(
    () => [
      ...displayOrder(unstaged, tree).map((file) => ({ file, side: 'unstaged' as Side })),
      ...displayOrder(staged, tree).map((file) => ({ file, side: 'staged' as Side }))
    ],
    [staged, unstaged, tree]
  )
  useEffect(
    () =>
      registerFileStepper((step) => {
        const position = order.findIndex((o) => o.file.path === openPath && o.side === openSide)
        const next = order[position === -1 ? 0 : Math.min(Math.max(position + step, 0), order.length - 1)]
        if (next) openWorkingFile(path, next.file, next.side)
      }),
    [order, openPath, openSide, path]
  )

  const total = staged.length + unstaged.length + conflicts.length
  const list = (side: Side, files: FileChange[]) => (
    <FileList
      label={side === 'staged' ? 'Staged files' : 'Unstaged files'}
      files={files}
      openPath={openSide === side ? openPath : null}
      onOpen={(file) => openWorkingFile(path, file, side)}
      onMenu={(event, picked) => openMenu(event, fileMenu(path, picked, side))}
      onActivate={(picked) => void actions[side === 'staged' ? 'unstage' : 'stage'](path, picked)}
      activateHint={side === 'staged' ? 'Double-click to unstage.' : 'Double-click to stage.'}
      actions={(picked) =>
        side === 'staged' ? (
          <IconButton label="Unstage" hint={`Takes ${these(picked)} out of the next commit. The changes stay in your files.`} onClick={() => void actions.unstage(path, picked)}><Minus size={14} /></IconButton>
        ) : (
          <>
            <IconButton label="Discard changes" hint={discardHint(picked)} onClick={() => void actions.discard(path, picked)}><Undo2 size={13} /></IconButton>
            <IconButton label="Stage" hint={`Adds ${these(picked)} to the next commit.`} onClick={() => void actions.stage(path, picked)}><Plus size={14} /></IconButton>
          </>
        )
      }
    />
  )

  return (
    <>
      <div className="panel-title">
        <span className="ellipsis">{total > 0 ? `${plural(total, 'file')} changed on ${branch ?? 'detached HEAD'}` : 'No uncommitted changes'}</span>
        <TreeToggle />
      </div>
      <Conflicts />
      <section className="file-section">
        <div className="list-head">
          <span>Unstaged</span>
          <span className="count">{unstaged.length}</span>
          <button type="button" className="text-button" disabled={unstaged.length === 0} {...tip('Stage all changes', { text: unstaged.length === 0 ? 'Nothing is left to stage.' : 'Adds every change to the next commit.', keys: commandKeys('changes.stageAll') })} onClick={() => runCommand('changes.stageAll')}>Stage all</button>
        </div>
        {list('unstaged', unstaged)}
      </section>
      <section className="file-section">
        <div className="list-head">
          <span>Staged</span>
          <span className="count">{staged.length}</span>
          <button type="button" className="text-button" disabled={staged.length === 0} {...tip('Unstage all changes', { text: staged.length === 0 ? 'Nothing is staged.' : 'Empties the next commit. The changes stay in your files.', keys: commandKeys('changes.unstageAll') })} onClick={() => runCommand('changes.unstageAll')}>Unstage all</button>
        </div>
        {list('staged', staged)}
      </section>
      <CommitForm />
    </>
  )
}
