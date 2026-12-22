import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronUp,
  GitBranch,
  GitCommitHorizontal,
  Redo2,
  RefreshCw,
  Search,
  Terminal,
  Undo2,
  X
} from 'lucide-react'
import type { ReactNode } from 'react'
import { shortSha } from '../lib/format'
import { formatKey } from '../lib/keys'
import { checkoutRef } from '../store/actions'
import { commandKeys, runCommand } from '../store/commands'
import { pullMenu } from '../store/menus'
import { search, stepSearch } from '../store/repos'
import { isDirty, useApp, useRepo, useRepoPath, type MenuItem } from '../store/state'
import { openMenuBelow } from '../store/ui'
import { IconButton } from './bits'

interface ToolProps {
  command: string
  label: string
  title: string
  icon: ReactNode
  disabled?: boolean
  badge?: number
}

function Tool({ command, label, title, icon, disabled, badge }: ToolProps) {
  const keys = commandKeys(command)
  return (
    <button
      type="button"
      className="tool"
      disabled={disabled}
      title={keys ? `${title} (${formatKey(keys)})` : title}
      onClick={() => runCommand(command)}
    >
      <span className="tool-icon">
        {icon}
        {badge ? <span className="tool-badge">{badge > 99 ? '99+' : badge}</span> : null}
      </span>
      <span>{label}</span>
    </button>
  )
}

function SearchBox() {
  const path = useRepoPath()
  const { query, results, running, position } = useRepo((r) => r.search)
  return (
    <div className="search" role="search">
      <Search size={14} />
      <input
        data-search
        value={query}
        placeholder="Find commits"
        title="Search messages, or use author: file: change: or a SHA"
        aria-label="Find commits"
        spellCheck={false}
        onChange={(e) => search(path, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') stepSearch(path, e.shiftKey ? -1 : 1)
          if (e.key === 'Escape') {
            search(path, '')
            e.currentTarget.blur()
          }
        }}
      />
      {query && (
        <>
          <span className="search-count" aria-live="polite">
            {running ? '…' : results?.length ? `${position + 1}/${results.length}` : 'None'}
          </span>
          <IconButton label="Previous result" disabled={!results?.length} onClick={() => stepSearch(path, -1)}>
            <ChevronUp size={14} />
          </IconButton>
          <IconButton label="Next result" disabled={!results?.length} onClick={() => stepSearch(path, 1)}>
            <ChevronDown size={14} />
          </IconButton>
          <IconButton label="Clear search" onClick={() => search(path, '')}>
            <X size={14} />
          </IconButton>
        </>
      )}
    </div>
  )
}

export function Toolbar() {
  const path = useRepoPath()
  const meta = useRepo((r) => r.meta)
  const dirty = useRepo(isDirty)
  const terminal = useApp((s) => s.bottom === 'terminal')
  const { head, refs, stashes, undo, redo } = meta
  const current = refs.find((r) => r.kind === 'local' && r.name === head.branch)

  const branchItems = (): MenuItem[] =>
    refs
      .filter((r) => r.kind === 'local')
      .toSorted((a, b) => b.date - a.date)
      .slice(0, 20)
      .map((ref) => ({ label: ref.name, disabled: ref.name === head.branch, run: () => void checkoutRef(path, ref) }))

  return (
    <div className="toolbar" role="toolbar" aria-label="Git actions">
      <button
        type="button"
        className="branch-button"
        title="Switch branch"
        onClick={(e) => openMenuBelow(e.currentTarget, branchItems())}
      >
        {head.detached ? <GitCommitHorizontal size={16} /> : <GitBranch size={16} />}
        <span className="branch-name">
          <span className="ellipsis">{head.branch ?? (head.sha ? shortSha(head.sha) : 'No commits yet')}</span>
          <span className="branch-sub ellipsis">
            {head.detached
              ? 'Detached HEAD'
              : current?.upstreamGone
                ? 'Upstream deleted'
                : (current?.upstream ?? 'Not published')}
          </span>
        </span>
        <ChevronDown size={14} />
      </button>
      <div className="tools">
        <Tool command="repo.undo" label="Undo" title={undo ? `Undo: ${undo}` : 'Nothing to undo'} disabled={!undo} icon={<Undo2 size={17} />} />
        <Tool command="repo.redo" label="Redo" title={redo ? `Redo: ${redo}` : 'Nothing to redo'} disabled={!redo} icon={<Redo2 size={17} />} />
        <span className="tool-gap" />
        <Tool command="repo.fetch" label="Fetch" title="Fetch all remotes" icon={<RefreshCw size={16} />} />
        <span className="tool-pair">
          <Tool command="repo.pull" label="Pull" title="Pull" badge={current?.behind} icon={<ArrowDownToLine size={17} />} />
          <IconButton label="Pull options" className="tool-caret" onClick={(e) => openMenuBelow(e.currentTarget, pullMenu(path))}>
            <ChevronDown size={12} />
          </IconButton>
        </span>
        <Tool command="repo.push" label="Push" title="Push" badge={current?.ahead} icon={<ArrowUpFromLine size={17} />} />
        <span className="tool-gap" />
        <Tool command="branch.create" label="Branch" title="Create a branch" icon={<GitBranch size={17} />} />
        <Tool command="stash.push" label="Stash" title="Stash changes" disabled={!dirty} icon={<Archive size={16} />} />
        <Tool command="stash.pop" label="Pop" title="Pop latest stash" disabled={stashes.length === 0} icon={<ArchiveRestore size={16} />} />
        <span className="tool-gap" />
        <button
          type="button"
          className={`tool ${terminal ? 'is-active' : ''}`}
          aria-pressed={terminal}
          title={`Terminal (${formatKey('ctrl+`')})`}
          onClick={() => runCommand('view.terminal')}
        >
          <span className="tool-icon"><Terminal size={17} /></span>
          <span>Terminal</span>
        </button>
      </div>
      <SearchBox />
    </div>
  )
}
