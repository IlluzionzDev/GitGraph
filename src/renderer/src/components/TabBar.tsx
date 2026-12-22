import { Command, FolderGit2, Plus, Settings, X } from 'lucide-react'
import { useState } from 'react'
import { activateTab, closeTab, moveTab } from '../store/repos'
import { runCommand } from '../store/commands'
import { isDirty, setApp, useApp } from '../store/state'
import { IconButton } from './bits'

function Tab({ path }: { path: string }) {
  const name = useApp((s) => s.repos[path]?.name ?? '')
  const dirty = useApp((s) => (s.repos[path] ? isDirty(s.repos[path]) : false))
  const active = useApp((s) => s.active === path)
  const [over, setOver] = useState(false)
  return (
    <div
      className={`tab ${active ? 'is-active' : ''} ${over ? 'is-over' : ''}`}
      draggable
      title={path}
      onDragStart={(e) => e.dataTransfer.setData('text/x-tab', path)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('text/x-tab')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const from = e.dataTransfer.getData('text/x-tab')
        if (from && from !== path) moveTab(from, path)
      }}
      onAuxClick={(e) => e.button === 1 && closeTab(path)}
    >
      <button type="button" role="tab" aria-selected={active} className="tab-main" onClick={() => activateTab(path)}>
        <FolderGit2 size={14} />
        <span className="ellipsis">{name}</span>
        {dirty && <span className="dot" title="Uncommitted changes" />}
      </button>
      <button type="button" className="tab-close" aria-label={`Close ${name}`} onClick={() => closeTab(path)}>
        <X size={13} />
      </button>
    </div>
  )
}

export function TabBar() {
  const tabs = useApp((s) => s.tabs)
  const showNew = useApp((s) => s.active === null)
  const mac = useApp((s) => s.info?.platform === 'darwin')
  return (
    <header className={`tabbar ${mac ? 'is-mac' : ''}`}>
      <div className="tabs" role="tablist" aria-label="Open repositories">
        {tabs.map((path) => (
          <Tab key={path} path={path} />
        ))}
        {showNew && tabs.length > 0 && (
          <div className="tab is-active">
            <span className="tab-main">New tab</span>
          </div>
        )}
        <IconButton label="New tab" command="tab.new" onClick={() => activateTab(null)}>
          <Plus size={15} />
        </IconButton>
      </div>
      <button type="button" className="palette-button" onClick={() => runCommand('app.palette')}>
        <Command size={13} />
        <span>Run a command</span>
        <kbd>{mac ? '⌘P' : 'Ctrl+P'}</kbd>
      </button>
      <IconButton label="Settings" command="app.settings" onClick={() => setApp({ overlay: 'settings' })}>
        <Settings size={16} />
      </IconButton>
    </header>
  )
}
