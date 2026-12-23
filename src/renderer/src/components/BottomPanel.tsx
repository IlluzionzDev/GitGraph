import { X } from 'lucide-react'
import { useState } from 'react'
import { setApp, useApp, useRepoPath } from '../store/state'
import { updateSettings } from '../store/ui'
import { Empty, IconButton, Splitter } from './bits'
import { TerminalPane } from './onDemand'

function ActivityLog() {
  const path = useRepoPath()
  const activity = useApp((s) => s.activity)
  const [open, setOpen] = useState<number | null>(null)
  const entries = activity.filter((a) => a.repo === path).toReversed()
  if (entries.length === 0) return <Empty title="No commands yet"><p>Every git command that changes this repository is listed here.</p></Empty>
  return (
    <div className="scroll activity">
      {entries.map((entry) => (
        <div key={entry.id} className={`activity-row ${entry.exitCode === 0 ? '' : 'is-failed'}`}>
          <button type="button" aria-expanded={open === entry.id} onClick={() => setOpen(open === entry.id ? null : entry.id)}>
            <time>{new Date(entry.startedAt).toLocaleTimeString()}</time>
            <code className="ellipsis">{entry.command}</code>
            <span className="muted">{entry.exitCode === 0 ? `${entry.durationMs} ms` : `exit ${entry.exitCode}`}</span>
          </button>
          {open === entry.id && <pre>{entry.output || 'No output'}</pre>}
        </div>
      ))}
    </div>
  )
}

export function BottomPanel() {
  const bottom = useApp((s) => s.bottom)
  const height = useApp((s) => s.settings.terminalHeight)
  if (!bottom) return null
  const tab = (id: 'terminal' | 'activity', label: string) => (
    <button type="button" role="tab" aria-selected={bottom === id} className={bottom === id ? 'is-active' : ''} onClick={() => setApp({ bottom: id })}>
      {label}
    </button>
  )
  return (
    <>
      <Splitter direction="y" label="Bottom panel height" value={height} min={100} max={700} invert onChange={(v) => updateSettings({ terminalHeight: v })} />
      <section className="bottom" style={{ height }}>
        <div className="bottom-head">
          <div role="tablist" aria-label="Bottom panel">{tab('terminal', 'Terminal')}{tab('activity', 'Activity')}</div>
          <IconButton label="Close panel" hint={bottom === 'terminal' ? 'Whatever is running in the terminal keeps going.' : undefined} onClick={() => setApp({ bottom: null })}><X size={14} /></IconButton>
        </div>
        {bottom === 'terminal' ? <TerminalPane /> : <ActivityLog />}
      </section>
    </>
  )
}
