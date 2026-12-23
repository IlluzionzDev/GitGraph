import { ArrowLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorInfo } from '../lib/api'
import { splitPath } from '../lib/format'
import { setView } from '../store/navigate'
import { useRepo, useRepoPath } from '../store/state'
import { IconButton } from './bits'

/** Loads what a view shows, again whenever `key` changes. */
export function useLoaded<T>(load: () => Promise<T>, key: string): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null })
  useEffect(() => {
    let current = true
    load()
      .then((value) => current && setState({ value, error: null }))
      .catch((error: unknown) => current && setState({ value: null, error: errorInfo(error).message }))
    return () => {
      current = false
    }
    // `key` stands for everything `load` depends on.
    // eslint-disable-next-line react/exhaustive-deps
  }, [key])
  return state
}

/** Changes when a file may have, for views that show it as it is now. */
export const useWorkingVersion = (rev: string | null): string =>
  useRepo((r) => (rev === null ? `${r.meta.head.sha}:${r.versions?.status}` : ''))

/** The bar above blame and file history. */
export function Head({ file, note }: { file: string; note: string }) {
  const path = useRepoPath()
  const { dir, name } = splitPath(file)
  return (
    <div className="view-head">
      <IconButton label="Back to graph" command="diff.close" onClick={() => setView(path, { kind: 'graph' })}><ArrowLeft size={16} /></IconButton>
      <div className="view-title">
        <span className="ellipsis"><span className="muted">{dir}</span>{name}</span>
        <span className="muted">{note}</span>
      </div>
    </div>
  )
}
