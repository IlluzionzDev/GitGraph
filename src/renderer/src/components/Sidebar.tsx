import {
  Archive,
  Boxes,
  Check,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  GitBranch,
  Laptop,
  Plus,
  Tag
} from 'lucide-react'
import { useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { RefInfo } from '../../../shared/types'
import { shortSha, splitPath } from '../lib/format'
import { useRowWindow } from '../lib/useRowWindow'
import { refHint } from '../lib/hints'
import * as actions from '../store/actions'
import { combineItems, refMenu, remoteMenu, stashMenu, worktreeMenu } from '../store/menus'
import { goToCommit, openRepo, setSolo, toggleHidden } from '../store/repos'
import { getRepo, useRepo, useRepoPath } from '../store/state'
import { openMenu } from '../store/ui'
import { IconButton } from './bits'
import { tip } from './Tooltip'

const ROW = 26

interface Row {
  key: string
  depth: number
  label: string
  /** Full name, when the label is only the last part of it. */
  title?: string
  /** Explains the row in its tooltip. */
  hint?: string
  icon?: ReactNode
  extra?: ReactNode
  /** Set for headings and folders that open and close. */
  toggle?: boolean
  section?: boolean
  count?: number
  add?: { label: string; hint: string; run: () => void }
  ref?: RefInfo
  current?: boolean
  dim?: boolean
  onClick?: () => void
  onDoubleClick?: () => void
  onMenu?: (event: MouseEvent) => void
}

/** Remembers which groups are closed for each repository while the app is open. */
const closedGroups = new Map<string, Set<string>>()

interface Dragged {
  path: string
  ref: RefInfo
}
let dragged: Dragged | null = null

/** Props that let a branch be dragged onto another branch. Shared with the graph's labels. */
export function refDragProps(path: string, ref: RefInfo) {
  const accepts = (): boolean => dragged !== null && dragged.path === path && dragged.ref.full !== ref.full && ref.kind !== 'tag'
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      dragged = { path, ref }
      event.stopPropagation()
      event.dataTransfer.effectAllowed = 'link'
      event.dataTransfer.setData('text/x-ref', ref.full)
    },
    onDragEnd: () => {
      dragged = null
    },
    onDragOver: (event: React.DragEvent) => {
      if (!accepts()) return
      event.preventDefault()
      event.currentTarget.classList.add('is-drop')
    },
    onDragLeave: (event: React.DragEvent) => event.currentTarget.classList.remove('is-drop'),
    onDrop: (event: React.DragEvent) => {
      event.currentTarget.classList.remove('is-drop')
      if (!accepts() || !dragged) return
      openMenu(event, combineItems(path, dragged.ref, ref))
    }
  }
}

interface TreeNode {
  name: string
  full: string
  ref?: RefInfo
  children: Map<string, TreeNode>
}

function buildTree(refs: { name: string; ref: RefInfo }[]): TreeNode {
  const root: TreeNode = { name: '', full: '', children: new Map() }
  for (const { name, ref } of refs) {
    let node = root
    const parts = name.split('/')
    parts.forEach((part, i) => {
      const last = i === parts.length - 1
      const key = last ? `=${part}` : part
      let child = node.children.get(key)
      if (!child) {
        child = { name: part, full: parts.slice(0, i + 1).join('/'), children: new Map() }
        node.children.set(key, child)
      }
      if (last) child.ref = ref
      node = child
    })
  }
  return root
}

export function Sidebar() {
  const path = useRepoPath()
  const meta = useRepo((r) => r.meta)
  const hidden = useRepo((r) => r.hidden)
  const solo = useRepo((r) => r.solo)
  const [filter, setFilter] = useState('')
  const [closed, setClosed] = useState(() => closedGroups.get(path) ?? new Set(['tags']))

  const toggle = (key: string): void => {
    const next = new Set(closed)
    if (!next.delete(key)) next.add(key)
    closedGroups.set(path, next)
    setClosed(next)
  }

  const rows = useMemo(() => {
    const result: Row[] = []
    const needle = filter.trim().toLowerCase()
    const isOpen = (key: string): boolean => needle !== '' || !closed.has(key)
    const isHidden = (ref: RefInfo): boolean => (solo.length > 0 ? !solo.includes(ref.full) : hidden.includes(ref.full))
    const matches = (text: string): boolean => text.toLowerCase().includes(needle)

    const refRow = (ref: RefInfo, label: string, depth: number, icon: ReactNode): Row => ({
      key: ref.full,
      depth,
      label,
      title: ref.name,
      hint: refHint(ref, ref.kind === 'local' && ref.name === meta.head.branch),
      icon,
      ref,
      dim: isHidden(ref),
      current: ref.kind === 'local' && ref.name === meta.head.branch,
      extra: (ref.ahead > 0 || ref.behind > 0) && (
        <span className="track">
          {ref.ahead > 0 && <span>{ref.ahead}↑</span>}
          {ref.behind > 0 && <span>{ref.behind}↓</span>}
        </span>
      ),
      onClick: () => void goToCommit(path, ref.sha),
      onDoubleClick: () => void actions.checkoutRef(path, ref),
      onMenu: (event) => openMenu(event, refMenu(path, ref))
    })

    const addTree = (node: TreeNode, prefix: string, depth: number, icon: ReactNode): void => {
      const children = [...node.children.values()].toSorted(
        (a, b) => Number(Boolean(a.ref)) - Number(Boolean(b.ref)) || a.name.localeCompare(b.name, undefined, { numeric: true })
      )
      for (const child of children) {
        if (child.ref) {
          result.push(refRow(child.ref, child.name, depth, icon))
          continue
        }
        const key = `${prefix}/${child.full}`
        result.push({ key, depth, label: child.name, icon: <Folder size={13} />, toggle: true })
        if (isOpen(key)) addTree(child, prefix, depth + 1, icon)
      }
    }

    const section = (key: string, label: string, icon: ReactNode, count: number, add?: Row['add']): boolean => {
      result.push({ key, depth: 0, label, icon, count, toggle: true, section: true, ...(add && { add }) })
      return isOpen(key)
    }

    const locals = meta.refs.filter((r) => r.kind === 'local' && matches(r.name))
    if (section('local', 'Local', <Laptop size={14} />, locals.length, { label: 'Create branch', hint: 'Starts from the commit you are on.', run: () => void actions.createBranch(path) })) {
      addTree(buildTree(locals.map((ref) => ({ name: ref.name, ref }))), 'local', 1, <GitBranch size={13} />)
    }

    const remoteRefs = meta.refs.filter((r) => r.kind === 'remote' && matches(r.name))
    if (section('remote', 'Remote', <Cloud size={14} />, meta.remotes.length, { label: 'Add remote', hint: 'Connects another copy of this repository, such as one on GitHub.', run: () => void actions.addRemote(path) })) {
      for (const remote of meta.remotes) {
        const refs = remoteRefs.filter((r) => r.remote === remote.name)
        if (needle && refs.length === 0) continue
        const key = `remote:${remote.name}`
        result.push({
          key,
          depth: 1,
          label: remote.name,
          hint: remote.fetchUrl,
          icon: <Cloud size={13} />,
          toggle: true,
          onMenu: (event) => openMenu(event, remoteMenu(path, remote))
        })
        if (isOpen(key)) {
          addTree(buildTree(refs.map((ref) => ({ name: ref.name.slice(remote.name.length + 1), ref }))), key, 2, <GitBranch size={13} />)
        }
      }
    }

    const stashes = meta.stashes.filter((s) => matches(s.message))
    if (stashes.length > 0 && section('stashes', 'Stashes', <Archive size={14} />, stashes.length)) {
      for (const stash of stashes) {
        result.push({
          key: stash.sha,
          depth: 1,
          label: stash.message,
          hint: 'Click to see what is in it. Double-click to apply it and keep the stash.',
          icon: <Archive size={13} />,
          onClick: () => void goToCommit(path, stash.sha),
          onDoubleClick: () => void actions.stashApply(path, stash),
          onMenu: (event) => openMenu(event, stashMenu(path, stash))
        })
      }
    }

    const tags = meta.refs.filter((r) => r.kind === 'tag' && matches(r.name))
    if (section('tags', 'Tags', <Tag size={14} />, tags.length, { label: 'Create tag', hint: 'Gives the commit you are on a lasting name, such as a version number.', run: () => void actions.createTag(path, 'HEAD') })) {
      const ordered = tags.toSorted((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
      for (const ref of ordered) result.push(refRow(ref, ref.name, 1, <Tag size={13} />))
    }

    const trees = meta.worktrees.filter((w) => matches(w.path))
    if (meta.worktrees.length > 1 && section('worktrees', 'Worktrees', <FolderGit2 size={14} />, trees.length, { label: 'Add worktree', hint: 'Checks out another branch in its own folder, so you can work on both at once.', run: () => void actions.addWorktree(path) })) {
      for (const tree of trees) {
        result.push({
          key: `tree:${tree.path}`,
          depth: 1,
          label: splitPath(tree.path).name,
          hint: `${tree.path}\n${tree.isCurrent ? 'This is the worktree you are in.' : 'Double-click to open it in a tab.'}`,
          icon: <FolderGit2 size={13} />,
          current: tree.isCurrent,
          extra: <span className="muted ellipsis">{tree.branch ?? shortSha(tree.sha)}</span>,
          onDoubleClick: () => void openRepo(tree.path),
          onMenu: (event) => openMenu(event, worktreeMenu(path, tree))
        })
      }
    }

    const modules = meta.submodules.filter((m) => matches(m.path))
    if (modules.length > 0 && section('submodules', 'Submodules', <Boxes size={14} />, modules.length)) {
      for (const module of modules) {
        result.push({
          key: `module:${module.path}`,
          depth: 1,
          label: module.path,
          hint: module.state === 'uninitialized' ? 'Not downloaded yet. Right-click to initialise it.' : 'Double-click to open it in a tab.',
          icon: <Boxes size={13} />,
          extra: module.state !== 'ok' && <span className="muted">{module.state}</span>,
          onDoubleClick: () => void openRepo(`${path}/${module.path}`),
          onMenu: (event) =>
            openMenu(event, [
              { heading: module.path },
              { label: 'Open in a tab', disabled: module.state === 'uninitialized', run: () => void openRepo(`${path}/${module.path}`) },
              { label: module.state === 'uninitialized' ? 'Initialise' : 'Update', run: () => void actions.updateSubmodules(path, module.path) }
            ])
        })
      }
    }
    return result
  }, [meta, hidden, solo, filter, closed, path])

  const { ref, start, end, onScroll } = useRowWindow(rows.length, ROW)

  return (
    <nav className="sidebar" aria-label="Branches, tags and stashes">
      <div className="sidebar-filter">
        <input
          value={filter}
          placeholder="Filter branches and tags"
          aria-label="Filter branches and tags"
          spellCheck={false}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
        />
      </div>
      {(solo.length > 0 || hidden.length > 0) && (
        <button type="button" className="sidebar-note" onClick={() => setSolo(path, [])}>
          <EyeOff size={13} /> Some branches are hidden. Show all
        </button>
      )}
      <div className="scroll" ref={ref} onScroll={onScroll}>
        <div style={{ height: rows.length * ROW, position: 'relative' }}>
          {rows.slice(start, end).map((row, i) => (
            <SidebarRow key={row.key} row={row} top={(start + i) * ROW} open={!closed.has(row.key)} onToggle={toggle} path={path} />
          ))}
        </div>
      </div>
    </nav>
  )
}

interface SidebarRowProps {
  row: Row
  top: number
  open: boolean
  path: string
  onToggle: (key: string) => void
}

function SidebarRow({ row, top, open, path, onToggle }: SidebarRowProps) {
  const activate = (): void => (row.toggle ? onToggle(row.key) : row.onClick?.())
  return (
    <div
      className={`side-row ${row.section ? 'is-section' : ''} ${row.current ? 'is-current' : ''} ${row.dim ? 'is-dim' : ''}`}
      style={{ top, height: ROW, paddingLeft: 8 + row.depth * 14 }}
      {...(row.hint && tip(row.title ?? row.label, { text: row.hint, slow: true, beside: true }))}
      onContextMenu={row.onMenu}
      {...(row.ref && refDragProps(path, row.ref))}
    >
      <button
        type="button"
        className="side-main"
        aria-expanded={row.toggle ? open : undefined}
        aria-current={row.current ? 'true' : undefined}
        onClick={activate}
        onDoubleClick={row.onDoubleClick}
      >
        {row.toggle && <ChevronRight size={12} className={`chevron ${open ? 'is-open' : ''}`} />}
        {row.current ? <Check size={13} className="side-check" /> : row.icon}
        <span className="ellipsis">{row.label}</span>
      </button>
      {row.extra}
      {row.count !== undefined && <span className="count">{row.count}</span>}
      {row.add && (
        <IconButton label={row.add.label} hint={row.add.hint} className="side-action" onClick={row.add.run}>
          <Plus size={13} />
        </IconButton>
      )}
      {row.ref && (
        <IconButton
          label={row.dim ? 'Show in graph' : 'Hide from graph'}
          hint={row.dim ? undefined : 'Only changes what you see. Nothing is deleted.'}
          className={`side-action ${row.dim ? 'is-shown' : ''}`}
          onClick={() => (getRepo(path)?.solo.length ? setSolo(path, []) : toggleHidden(path, [row.ref!.full]))}
        >
          {row.dim ? <EyeOff size={13} /> : <Eye size={13} />}
        </IconButton>
      )}
    </div>
  )
}
