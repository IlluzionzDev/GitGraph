import { ArrowLeft, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Resolution } from '../../../shared/ipc'
import type { ConflictContent } from '../../../shared/types'
import { errorInfo, git } from '../lib/api'
import { run } from '../store/actions'
import { setView } from '../store/navigate'
import { useRepo, useRepoPath } from '../store/state'
import { confirm } from '../store/ui'
import { Empty, IconButton } from './bits'
import { TextMerge } from './TextMerge'
import { tip } from './Tooltip'

/** Why a whole version has to be chosen, instead of parts of both. */
const WHY: Record<ConflictContent['kind'], { title: string; text: string }> = {
  text: { title: 'One side deleted this file', text: 'Choose which version to keep.' },
  binary: { title: 'This is a binary file', text: 'Choose which version to keep.' },
  encoding: {
    title: 'This file is not UTF-8 text',
    text: 'Merging it here would damage it. Choose a version, or merge it in your editor and mark it resolved.'
  },
  submodule: { title: 'This is a submodule', text: 'Both sides point it at a different commit. Choose which one to use.' },
  link: { title: 'This is a symbolic link', text: 'Choose which version to keep.' }
}

export default function MergeView({ file }: { file: string }) {
  const path = useRepoPath()
  const operation = useRepo((r) => r.meta.operation)
  const [content, setContent] = useState<ConflictContent | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    git(path)
      .conflict(file)
      .then((result) => current && setContent(result))
      .catch((e: unknown) => current && setError(errorInfo(e).message))
    return () => {
      current = false
    }
  }, [path, file])

  const resolve = async (resolution: Resolution): Promise<void> => {
    await run(path, 'Resolving', (api) => api.resolve(file, resolution), {
      success: `Resolved ${file}`,
      onError: async ({ code, message }) => {
        if (code !== 'conflict-markers') return false
        const body = 'The file still has lines such as <<<<<<< that git put there. They would become part of it.'
        if (await confirm(message, body, 'Mark resolved anyway', 'danger')) await resolve({ kind: 'as-is', withMarkers: true })
        return true
      }
    })
  }

  const choose = (side: 'ours' | 'theirs', exists: boolean, label: string): React.ReactNode => (
    <button type="button" className="button" onClick={() => void resolve({ kind: 'side', side })}>
      {exists ? `Keep the version from ${label}` : `Delete the ${content?.kind === 'submodule' ? 'submodule' : 'file'}, as in ${label}`}
    </button>
  )
  const mergeable = content?.kind === 'text' && content.hasOurs && content.hasTheirs

  return (
    <div className="merge">
      <div className="view-head">
        <IconButton label="Back to graph" hint="The conflict stays open until you resolve it." onClick={() => setView(path, { kind: 'graph' })}><ArrowLeft size={16} /></IconButton>
        <TriangleAlert size={15} className="is-conflict" />
        <div className="view-title"><span className="ellipsis">{file}</span></div>
        <span className="spacer" />
        <button type="button" className="button is-small" {...tip('Mark resolved as is', { text: 'Uses the file as it is on disk, for example after you fixed it in your editor.' })} onClick={() => void resolve({ kind: 'as-is' })}>
          Mark resolved as is
        </button>
      </div>
      {error && <Empty title="This conflict could not be loaded"><p>{error}</p></Empty>}
      {content && mergeable && <TextMerge content={content} onResolve={(resolution) => void resolve(resolution)} />}
      {content && !mergeable && (
        <Empty title={WHY[content.kind].title}>
          <p>{WHY[content.kind].text}</p>
          <div className="button-row">
            {choose('ours', content.hasOurs, operation?.ours ?? 'current')}
            {choose('theirs', content.hasTheirs, operation?.theirs ?? 'incoming')}
          </div>
        </Empty>
      )}
    </div>
  )
}
