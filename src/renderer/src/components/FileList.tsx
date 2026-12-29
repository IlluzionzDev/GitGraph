import { ChevronRight, Folder, FolderTree, List } from 'lucide-react'
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { FileChange } from '../../../shared/types'
import { splitPath } from '../lib/format'
import { prepareHighlight } from '../lib/highlight'
import { useRowWindow } from '../lib/useRowWindow'
import { registerFileStepper, runCommand } from '../store/commands'
import { useApp } from '../store/state'
import { IconButton } from './bits'
import { tip } from './Tooltip'

const ROW = 26

type Row<T> = { kind: 'dir'; path: string; name: string; depth: number } | { kind: 'file'; file: T; depth: number }

/** Groups files by folder, joining folders that hold only one other folder. */
function treeRows<T extends { path: string }>(files: T[], closed: ReadonlySet<string>): Row<T>[] {
  interface Dir {
    dirs: Map<string, Dir>
    files: T[]
  }
  const root: Dir = { dirs: new Map(), files: [] }
  for (const file of files) {
    let dir = root
    for (const part of file.path.split('/').slice(0, -1)) {
      let next = dir.dirs.get(part)
      if (!next) dir.dirs.set(part, (next = { dirs: new Map(), files: [] }))
      dir = next
    }
    dir.files.push(file)
  }
  const rows: Row<T>[] = []
  const walk = (dir: Dir, prefix: string, depth: number): void => {
    for (const [part, first] of [...dir.dirs].toSorted(([a], [b]) => a.localeCompare(b))) {
      let name = part
      let child = first
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [[only, next]] = child.dirs as unknown as [[string, Dir]]
        name += `/${only}`
        child = next
      }
      const path = prefix + name
      rows.push({ kind: 'dir', path, name, depth })
      if (!closed.has(path)) walk(child, `${path}/`, depth + 1)
    }
    for (const file of dir.files) rows.push({ kind: 'file', file, depth })
  }
  walk(root, '', 0)
  return rows
}

const NONE: ReadonlySet<string> = new Set()

/** Files in the order they appear on screen, for stepping through them with the keyboard. */
export function displayOrder<T extends { path: string }>(files: T[], tree: boolean): T[] {
  return tree ? treeRows(files, NONE).flatMap((row) => (row.kind === 'file' ? [row.file] : [])) : files
}

/** Lets the keyboard step through a list of files. */
export function useStepper(files: FileChange[], openPath: string | null, open: (file: FileChange) => void): void {
  const tree = useApp((s) => s.settings.fileTree)
  useEffect(
    () =>
      registerFileStepper((step) => {
        const order = displayOrder(files, tree)
        const position = order.findIndex((f) => f.path === openPath)
        const next = order[position === -1 ? 0 : Math.min(Math.max(position + step, 0), order.length - 1)]
        if (next) open(next)
      }),
    [files, openPath, open, tree]
  )
}

const STATUS_LABEL: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Conflict',
  '?': 'Untracked'
}

/** Set `explain` where no tooltip around it already says what the letter means. */
export function StatusIcon({ status, explain }: { status: string; explain?: boolean }) {
  return (
    <span className={`status status-${status === '?' ? 'new' : status}`} {...(explain && tip(STATUS_LABEL[status] ?? 'Changed'))}>
      {status === '?' ? '+' : status}
    </span>
  )
}

interface FileListProps<T extends FileChange> {
  label: string
  files: T[]
  openPath: string | null
  onOpen: (file: T) => void
  onMenu: (event: MouseEvent, files: T[]) => void
  /** Buttons shown while a row is hovered or focused. */
  actions?: (files: T[]) => ReactNode
  onActivate?: (files: T[]) => void
  /** Says what a double-click does. */
  activateHint?: string
  /** Shown at the end of a row. */
  badge?: (file: T) => ReactNode
  /** Files that need no more attention are shown fainter. */
  isDone?: (file: T) => boolean
}

function describeFile({ status, oldPath }: FileChange, activateHint: string | undefined): string {
  const what = `${STATUS_LABEL[status] ?? 'Changed'}${oldPath ? ` from ${oldPath}` : ''}.`
  return activateHint ? `${what} ${activateHint}` : what
}

/** Switches every file list between a flat list and folders. */
export function TreeToggle() {
  const tree = useApp((s) => s.settings.fileTree)
  return (
    <IconButton
      label={tree ? 'Show as list' : 'Show as tree'}
      hint={tree ? 'Shows every file with its full path, in one list.' : 'Groups the files by folder.'}
      onClick={() => runCommand('view.fileTree')}
    >
      {tree ? <List size={14} /> : <FolderTree size={14} />}
    </IconButton>
  )
}

export function FileList<T extends FileChange>({ label, files, openPath, onOpen, onMenu, actions, onActivate, activateHint, badge, isDone }: FileListProps<T>) {
  const tree = useApp((s) => s.settings.fileTree)
  const [closed, setClosed] = useState<ReadonlySet<string>>(NONE)
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE)
  const [anchor, setAnchor] = useState<string | null>(null)
  const [seen, setSeen] = useState(files)
  useEffect(() => prepareHighlight(files), [files])
  if (seen !== files) {
    setSeen(files)
    // Files that have left the list should not come back selected.
    const left = files.filter((file) => picked.has(file.path)).map((file) => file.path)
    if (left.length !== picked.size) setPicked(new Set(left))
  }
  const rows = useMemo<Row<T>[]>(
    () => (tree ? treeRows(files, closed) : files.map((file) => ({ kind: 'file', file, depth: 0 }))),
    [files, tree, closed]
  )
  const { ref, start, end, onScroll } = useRowWindow(rows.length, ROW)

  const targets = (file: T): T[] =>
    picked.size > 1 && picked.has(file.path) ? files.filter((f) => picked.has(f.path)) : [file]

  const click = (event: MouseEvent, file: T): void => {
    if (event.metaKey || event.ctrlKey) {
      const next = new Set(picked.size ? picked : openPath ? [openPath] : [])
      if (!next.delete(file.path)) next.add(file.path)
      setPicked(next)
      setAnchor(file.path)
      return
    }
    if (event.shiftKey) {
      const paths = displayOrder(files, tree).map((f) => f.path)
      const from = Math.max(0, paths.indexOf(anchor ?? openPath ?? file.path))
      const to = paths.indexOf(file.path)
      setPicked(new Set(paths.slice(Math.min(from, to), Math.max(from, to) + 1)))
      return
    }
    setPicked(NONE)
    setAnchor(file.path)
    onOpen(file)
  }

  return (
    <div className="scroll file-list" ref={ref} onScroll={onScroll} role="list" aria-label={label}>
      <div style={{ height: rows.length * ROW, position: 'relative' }}>
        {rows.slice(start, end).map((row, i) => {
          const style = { top: (start + i) * ROW, height: ROW, paddingLeft: 10 + row.depth * 14 }
          if (row.kind === 'dir') {
            const open = !closed.has(row.path)
            return (
              <div key={`dir:${row.path}`} className="file-row" role="listitem" style={style}>
                <button
                  type="button"
                  className="file-main"
                  aria-expanded={open}
                  onClick={() => {
                    const next = new Set(closed)
                    if (!next.delete(row.path)) next.add(row.path)
                    setClosed(next)
                  }}
                >
                  <ChevronRight size={12} className={`chevron ${open ? 'is-open' : ''}`} />
                  <Folder size={13} />
                  <span className="ellipsis">{row.name}</span>
                </button>
              </div>
            )
          }
          const { file } = row
          const { dir, name } = splitPath(file.path)
          const isPicked = picked.has(file.path) || (picked.size === 0 && openPath === file.path)
          return (
            <div
              key={file.path}
              className={`file-row ${isPicked ? 'is-selected' : ''} ${isDone?.(file) ? 'is-done' : ''}`}
              role="listitem"
              style={style}
              {...tip(file.path, { text: describeFile(file, activateHint), slow: true, beside: true })}
              onContextMenu={(event) => onMenu(event, targets(file))}
            >
              <button
                type="button"
                className="file-main"
                aria-current={openPath === file.path ? 'true' : undefined}
                onClick={(event) => click(event, file)}
                onDoubleClick={() => onActivate?.(targets(file))}
              >
                <StatusIcon status={file.status} />
                <span className="file-name">
                  <span className="file-base">{name}</span>
                  {!tree && dir && <span className="file-dir">{dir.slice(0, -1)}</span>}
                </span>
              </button>
              {(file.additions || file.deletions) && !file.binary ? (
                <span className="file-stat">
                  {file.additions ? <span className="is-added">+{file.additions}</span> : null}
                  {file.deletions ? <span className="is-removed">−{file.deletions}</span> : null}
                </span>
              ) : null}
              {badge?.(file)}
              {actions && <span className="row-actions">{actions(targets(file))}</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
