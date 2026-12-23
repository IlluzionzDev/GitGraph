import { TriangleAlert } from 'lucide-react'
import { plural } from '../lib/format'
import { abortOperation, continueOperation, skipOperation } from '../store/actions'
import { useRepo, useRepoPath } from '../store/state'
import { tip } from './Tooltip'

/** Shown while a merge, rebase, cherry-pick or revert waits for the user. */
export function OperationBar() {
  const path = useRepoPath()
  const operation = useRepo((r) => r.meta.operation)
  const conflicts = useRepo((r) => r.status.conflicts.length)
  const busy = useRepo((r) => r.busy !== null)
  if (!operation) return null
  const { kind, ours, theirs, step, total } = operation
  const title = {
    merge: `Merging ${theirs} into ${ours}`,
    rebase: `Rebasing ${theirs} onto ${ours}`,
    'cherry-pick': `Cherry-picking ${theirs} onto ${ours}`,
    revert: `Reverting ${theirs}`,
    am: 'Applying patches'
  }[kind]
  return (
    <div className="operation" role="status">
      <TriangleAlert size={15} />
      <span className="ellipsis">{title}</span>
      {total !== undefined && total > 1 && <span className="muted">Step {step} of {total}</span>}
      <span className={conflicts > 0 ? 'is-conflict' : 'muted'}>
        {conflicts > 0 ? `${plural(conflicts, 'file')} to resolve` : 'Ready to continue'}
      </span>
      <span className="spacer" />
      <button type="button" className="button is-small" disabled={busy} {...tip(`Abort the ${kind}`, { text: 'Puts everything back to how it was before. Conflicts you have already resolved are lost.' })} onClick={() => void abortOperation(path)}>Abort</button>
      {kind !== 'merge' && <button type="button" className="button is-small" disabled={busy} {...tip('Skip this commit', { text: 'Leaves it out and carries on with the next one.' })} onClick={() => void skipOperation(path)}>Skip commit</button>}
      <button type="button" className="button is-small is-primary" disabled={busy || conflicts > 0} {...tip('Continue', { text: conflicts > 0 ? `Resolve ${plural(conflicts, 'file')} first. They are listed on the right.` : kind === 'merge' ? 'Finishes the merge with a commit.' : 'Carries on with the files as you resolved them.' })} onClick={() => void continueOperation(path)}>Continue</button>
    </div>
  )
}
