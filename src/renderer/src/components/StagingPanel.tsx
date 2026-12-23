import { Minus, Plus, TriangleAlert, Undo2 } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import type { ConflictCode, FileChange } from '../../../shared/types'
import { plural } from '../lib/format'
import { discardHint } from '../lib/hints'
import * as actions from '../store/actions'
import { commandKeys, openWorkingFile, registerFileStepper, runCommand } from '../store/commands'
import { fileMenu } from '../store/menus'
import { setView } from '../store/navigate'
import { useApp, useRepo, useRepoPath } from '../store/state'
import { openMenu } from '../store/ui'
import { IconButton } from './bits'
import { CommitForm } from './CommitForm'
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

  // A file that is partly staged is in both lists.
  const total = useMemo(
    () => new Set([...staged, ...unstaged, ...conflicts].map((file) => file.path)).size,
    [staged, unstaged, conflicts]
  )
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
