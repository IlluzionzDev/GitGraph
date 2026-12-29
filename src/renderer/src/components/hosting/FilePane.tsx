import { useMemo, type ComponentProps, type ReactNode } from 'react'
import type { PullCommit } from '../../../../shared/provider'
import type { FileChange } from '../../../../shared/types'
import { shortSha } from '../../lib/format'
import { useApp } from '../../store/state'
import { updateSettings } from '../../store/ui'
import { Splitter } from '../bits'
import { FileList, TreeToggle, displayOrder, useStepper } from '../FileList'

/** The files in the order they are listed in, and the one that is open. */
export function useOpenFile(files: FileChange[] | undefined, path: string | null): { order: FileChange[]; file: FileChange | undefined } {
  const tree = useApp((s) => s.settings.fileTree)
  const order = useMemo(() => (files ? displayOrder(files, tree) : []), [files, tree])
  return { order, file: order.find((one) => one.path === path) ?? order[0] }
}

interface FilePaneProps extends Pick<ComponentProps<typeof FileList>, 'onMenu' | 'isDone' | 'badge'> {
  files: FileChange[]
  file: FileChange
  onOpen: (file: FileChange) => void
  /** The commit whose changes are shown. Null for all of them. */
  commit: string | null
  commits: PullCommit[] | null
  onCommit: (sha: string | null) => void
  /** Shown above the list. */
  above?: ReactNode
  /** The changes of the file that is open. */
  children: ReactNode
}

/** The files that a pull request changes, beside the changes of one of them. */
export function FilePane({ files, file, onOpen, commit, commits, onCommit, above, children, ...list }: FilePaneProps) {
  const width = useApp((s) => s.settings.pullFilesWidth)
  useStepper(files, file.path, onOpen)
  return (
    <div className="pull-files">
      <aside style={{ width }}>
        <div className="scope">
          <select aria-label="Which changes" value={commit ?? ''} onChange={(event) => onCommit(event.target.value || null)}>
            <option value="">All changes</option>
            {commit && !commits?.some(({ sha }) => sha === commit) && <option value={commit}>{shortSha(commit)}</option>}
            {commits?.map(({ sha, subject }) => <option key={sha} value={sha}>{shortSha(sha)} {subject}</option>)}
          </select>
          <TreeToggle />
        </div>
        {above}
        <FileList label="Files" files={files} openPath={file.path} onOpen={onOpen} {...list} />
      </aside>
      <Splitter direction="x" label="Width of the file list" value={width} min={180} max={560} onChange={(value) => updateSettings({ pullFilesWidth: value })} />
      <div className="pull-diff">{children}</div>
    </div>
  )
}
