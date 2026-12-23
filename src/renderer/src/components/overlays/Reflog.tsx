import { useEffect, useState } from 'react'
import type { ReflogEntry } from '../../../../shared/types'
import { git } from '../../lib/api'
import { formatDate, shortSha } from '../../lib/format'
import { createBranch, reset } from '../../store/actions'
import { goToCommit } from '../../store/navigate'
import { setApp, useApp, type MenuItem } from '../../store/state'
import { copy, openMenu, showError } from '../../store/ui'
import { Modal } from './Modal'

export function Reflog() {
  const path = useApp((s) => s.active) ?? ''
  const relative = useApp((s) => s.settings.relativeDates)
  const [entries, setEntries] = useState<ReflogEntry[]>([])
  useEffect(() => {
    if (path) git(path).reflog().then(setEntries).catch(showError)
  }, [path])
  const close = (): void => setApp({ overlay: null })
  const after = (work: () => void) => (): void => {
    close()
    setTimeout(work)
  }
  return (
    <Modal title="Reflog" className="is-wide" onClose={close}>
      <h2 data-autofocus tabIndex={-1}>Reflog</h2>
      <p className="modal-text">Every position HEAD has had recently. Use it to recover commits that no branch points at.</p>
      <div className="reflog">
        {entries.map((entry) => (
          <div key={entry.selector} className="reflog-row">
            <code>{shortSha(entry.sha)}</code>
            <span className="ellipsis">{entry.message}</span>
            <span className="muted">{formatDate(entry.date, relative)}</span>
            <button
              type="button"
              className="text-button"
              onClick={(event) => {
                const { clientX, clientY } = event
                const items: MenuItem[] = [
                  { label: 'Show in graph', run: () => void goToCommit(path, entry.sha) },
                  { label: 'Create branch here…', run: () => void createBranch(path, entry.sha) },
                  { label: 'Reset here, keeping changes', run: () => void reset(path, entry.sha, 'mixed') },
                  { label: 'Copy SHA', run: () => void copy(entry.sha, shortSha(entry.sha)) }
                ]
                after(() => openMenu({ clientX, clientY, preventDefault: () => {} }, items))()
              }}
            >
              Actions
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
