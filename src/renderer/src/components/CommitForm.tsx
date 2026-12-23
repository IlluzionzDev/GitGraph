import { ChevronDown } from 'lucide-react'
import { useMemo } from 'react'
import type { OperationState } from '../../../shared/types'
import { currentBranch } from '../lib/branches'
import { plural, splitMessage, type MessageParts } from '../lib/format'
import * as actions from '../store/actions'
import { commandKeys, runCommand } from '../store/commands'
import { patchRepo, useRepo, useRepoPath, type Draft } from '../store/state'
import { openMenuBelow } from '../store/ui'
import { tip } from './Tooltip'

export function CommitForm() {
  const operation = useRepo((r) => r.meta.operation)
  return operation ? <ContinueOperation operation={operation} /> : <NewCommit />
}

/** Finishes a merge, rebase or pick. Its message is not the one being written for the next commit. */
function ContinueOperation({ operation }: { operation: OperationState }) {
  const path = useRepoPath()
  const conflicts = useRepo((r) => r.status.conflicts.length)
  const busy = useRepo((r) => r.busy !== null)
  const edited = useRepo((r) => r.message)
  const prepared = useMemo(() => splitMessage(operation.message ?? ''), [operation.message])
  const { summary, body } = edited ?? prepared
  const edit = (patch: Partial<MessageParts>): void => patchRepo(path, { message: { summary, body, ...patch } })
  const merging = operation.kind === 'merge'
  return (
    <form className="commit-form" onSubmit={(e) => { e.preventDefault(); void actions.continueOperation(path) }}>
      {merging && (
        <>
          <input data-commit-summary value={summary} placeholder="Merge message" aria-label="Merge message" onChange={(e) => edit({ summary: e.target.value })} />
          <textarea value={body} rows={3} placeholder="Description" aria-label="Description" onChange={(e) => edit({ body: e.target.value })} />
        </>
      )}
      <button type="submit" className="button is-primary is-wide" disabled={busy || conflicts > 0}>
        {conflicts > 0 ? `Resolve ${plural(conflicts, 'file')} to continue` : merging ? 'Commit merge' : `Continue ${operation.kind}`}
      </button>
    </form>
  )
}

function NewCommit() {
  const path = useRepoPath()
  const draft = useRepo((r) => r.draft)
  const staged = useRepo((r) => r.status.staged.length)
  const unstaged = useRepo((r) => r.status.unstaged.length)
  const hasHead = useRepo((r) => r.meta.head.sha !== null)
  const branch = useRepo((r) => r.meta.head.branch)
  const busy = useRepo((r) => r.busy !== null)
  /** The remote branch that already has the last commit, if any. */
  const pushed = useRepo((r) => {
    const current = currentBranch(r.meta)
    return current?.upstream && !current.upstreamGone && current.ahead === 0 ? current.upstream : null
  })
  const edit = (patch: Partial<Draft>): void => patchRepo(path, (repo) => ({ draft: { ...repo.draft, ...patch } }))

  const length = draft.summary.length
  const amending = draft.amend !== null
  const ready = draft.summary.trim() !== '' && (staged > 0 || amending)
  const label = amending ? 'Amend last commit' : staged > 0 ? `Commit ${plural(staged, 'file')}` : 'Commit'
  const amendHint = !hasHead
    ? 'There is no commit to change yet.'
    : `Replaces your last commit, to fix its message or add the staged changes.${pushed ? ` It is already on ${pushed}, so you will have to force push afterwards.` : ''}`
  const commitHint = !draft.summary.trim()
    ? 'Write a summary first.'
    : !ready
      ? 'Stage at least one file first.'
      : amending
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
          <input type="checkbox" checked={amending} disabled={!hasHead} onChange={(e) => void actions.setAmend(path, e.target.checked)} />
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
