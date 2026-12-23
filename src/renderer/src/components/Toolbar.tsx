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
import { currentBranch } from '../lib/branches'
import { shortSha } from '../lib/format'
import { fetchHint, pullHint, pushHint, trackingHint } from '../lib/hints'
import { checkoutRef } from '../store/actions'
import { commandKeys, runCommand } from '../store/commands'
import { pullMenu } from '../store/menus'
import { search, stepSearch } from '../store/navigate'
import { isDirty, useApp, useRepo, useRepoPath, type MenuItem } from '../store/state'
import { openMenuBelow } from '../store/ui'
import { IconButton } from './bits'
import { tip } from './Tooltip'

interface ToolProps {
  command: string
  label: string
  /** The tooltip's heading, when the label is too short to be one. */
  title?: string
  /** What the button does right now, or why it is disabled. */
  hint: string
  icon: ReactNode
  disabled?: boolean
  badge?: number
}

function Tool({ command, label, title = label, hint, icon, disabled, badge }: ToolProps) {
  return (
    <button
      type="button"
      className="tool"
      disabled={disabled}
      {...tip(title, { text: hint, keys: commandKeys(command) })}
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

const SEARCH_HINT = `Searches commit messages, or type:
author:mia
file:app.ts
change:text that was added or removed
or the start of a SHA`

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
        {...tip('Find commits', { text: SEARCH_HINT, keys: commandKeys('graph.search') })}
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
          <IconButton label="Previous result" command="search.previous" disabled={!results?.length} onClick={() => stepSearch(path, -1)}>
            <ChevronUp size={14} />
          </IconButton>
          <IconButton label="Next result" command="search.next" disabled={!results?.length} onClick={() => stepSearch(path, 1)}>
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
  const { autoFetchMinutes, pullMode } = useApp((s) => s.settings)
  const { head, refs, stashes, undo, redo } = meta
  const current = currentBranch(meta)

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
        {...tip('Switch branch', { text: `Lists your most recent local branches.${current ? `\n${trackingHint(current)}` : ''}` })}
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
        <Tool command="repo.undo" label="Undo" hint={undo ? `Takes back your last action: ${undo.label}` : 'Nothing to undo yet. Commits, merges, resets, branch changes and discards made here can be taken back.'} disabled={!undo} icon={<Undo2 size={17} />} />
        <Tool command="repo.redo" label="Redo" hint={redo ? `Does this again: ${redo.label}` : 'Nothing to redo. You can use this after an undo.'} disabled={!redo} icon={<Redo2 size={17} />} />
        <span className="tool-gap" />
        <Tool command="repo.fetch" label="Fetch" hint={fetchHint(meta, autoFetchMinutes)} icon={<RefreshCw size={16} />} />
        <span className="tool-pair">
          <Tool command="repo.pull" label="Pull" hint={pullHint(meta, pullMode)} badge={current?.behind} icon={<ArrowDownToLine size={17} />} />
          <IconButton label="Pull options" hint="Only fetch, or choose how to combine your commits with the remote ones." className="tool-caret" onClick={(e) => openMenuBelow(e.currentTarget, pullMenu(path))}>
            <ChevronDown size={12} />
          </IconButton>
        </span>
        <Tool command="repo.push" label="Push" hint={pushHint(meta)} badge={current?.ahead} icon={<ArrowUpFromLine size={17} />} />
        <span className="tool-gap" />
        <Tool command="branch.create" label="Branch" title="Create a branch" hint={`Starts from ${head.branch ?? 'the current commit'}. Uncommitted changes stay in your files.`} icon={<GitBranch size={17} />} />
        <Tool command="stash.push" label="Stash" title="Stash changes" hint={dirty ? 'Puts your uncommitted changes aside, so your files match the last commit. Pop brings them back.' : 'There are no uncommitted changes to put aside.'} disabled={!dirty} icon={<Archive size={16} />} />
        <Tool command="stash.pop" label="Pop" title="Pop latest stash" hint={stashes[0] ? `Brings back “${stashes[0].message}” and removes it from the stashes.` : 'There are no stashes. Stash puts your uncommitted changes aside for later.'} disabled={stashes.length === 0} icon={<ArchiveRestore size={16} />} />
        <span className="tool-gap" />
        <button
          type="button"
          className={`tool ${terminal ? 'is-active' : ''}`}
          aria-pressed={terminal}
          {...tip(terminal ? 'Hide the terminal' : 'Terminal', { text: terminal ? 'Whatever is running in it keeps going.' : 'Opens your shell in this repository, below the graph.', keys: commandKeys('view.terminal') })}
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
