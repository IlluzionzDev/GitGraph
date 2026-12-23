import { formatKey } from '../../lib/keys'
import { COMMANDS } from '../../store/commands'
import { setApp } from '../../store/state'
import { Kbd } from '../bits'
import { Modal } from './Modal'

export function Shortcuts() {
  const groups = Object.entries(Object.groupBy(COMMANDS.filter((c) => c.keys?.length && !/^tab\.[2-9]$/.test(c.id)), (c) => c.group))
  return (
    <Modal title="Keyboard shortcuts" className="is-wide" onClose={() => setApp({ overlay: null })}>
      <h2 data-autofocus tabIndex={-1}>Keyboard shortcuts</h2>
      <div className="shortcut-groups">
        {groups.map(([group, commands]) => (
          <section key={group}>
            <h3>{group}</h3>
            {commands?.map((c) => (
              <div key={c.id} className="shortcut-row">
                <span>{c.id === 'tab.1' ? 'Go to tab 1 to 9' : c.title}</span>
                <span>{c.id === 'tab.1' ? <kbd>{formatKey('mod+1')} – 9</kbd> : c.keys!.map((k) => <Kbd key={k} keys={k} />)}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}
