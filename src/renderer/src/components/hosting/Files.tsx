import { Check, MessageSquare, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DiffSide, LineRange, PullDetails } from '../../../../shared/provider'
import type { DiffSource, FileChange } from '../../../../shared/types'
import { git } from '../../lib/api'
import { shortSha } from '../../lib/format'
import { useLive } from '../../lib/live'
import { setViewed, startThread } from '../../store/actions'
import { commandKeys, registerDiffKey } from '../../store/commands'
import { patchHosted, useConversation, useHosted, useViewed, type Host } from '../../store/hosting'
import { setView } from '../../store/navigate'
import type { PullPlace } from '../../store/state'
import { copy, openMenu } from '../../store/ui'
import { Empty } from '../bits'
import { tip } from '../Tooltip'
import type { DiffNotes } from '../diff/DiffLines'
import { DiffView } from '../diff/DiffView'
import { Composer } from './Composer'
import { FilePane, useOpenFile } from './FilePane'
import { Problem } from './parts'
import { ThreadView } from './ThreadView'

/** Files, and what is needed to show what changed in one of them. */
interface Scope {
  files: FileChange[]
  source: { kind: 'range'; from: string; to: string } | { kind: 'commit'; sha: string; parent: string | null }
}

/** The commits that are being reviewed. New ones only come in when someone asks for them. */
interface Ends {
  baseSha: string
  headSha: string
}

/** Gets what a pull request changes from git, which is much faster than GitHub and also knows about large files. */
function useScope({ path, project, key }: Host, number: number, { baseSha, headSha }: Ends, commit: string | null) {
  const load = async (): Promise<{ version: string; value: Scope }> => {
    const { files, from, to } = await git(path).pullChanges({ remote: project.remote, baseSha, headSha })
    if (!commit) return { version: '', value: { files, source: { kind: 'range', from, to } } }
    const details = await git(path).commitDetails(commit)
    return { version: '', value: { files: details.files, source: { kind: 'commit', sha: commit, parent: details.parents[0] ?? null } } }
  }
  return useLive(`${key}files:${number}:${commit ?? `${baseSha}:${headSha}`}`, load, () => Infinity)
}

const NONE: string[] = []

export function Files({ host, pull, place }: { host: Host; pull: PullDetails; place: PullPlace }) {
  const { path } = host
  const { number, headSha } = pull
  const [ends, setEnds] = useState<Ends>(pull)
  const { value: scope, error } = useScope(host, number, ends, place.commit)
  const { value: viewedFiles } = useViewed(host, number)
  const { value: talk } = useConversation(host, number)
  const { value: commits } = useHosted(host, `pull:${number}:commits`, (api, known) => api.pullCommits(number, known), () => 30_000)

  const files = scope?.files
  const viewed = useMemo(() => new Set(viewedFiles ?? NONE), [viewedFiles])
  const { order, file } = useOpenFile(files, place.file)
  const go = useCallback(
    (patch: Partial<PullPlace>) => patchHosted(path, ({ pull: old }) => ({ pull: old && { ...old, thread: null, ...patch } })),
    [path]
  )
  const open = useCallback((next: FileChange) => go({ file: next.path }), [go])

  // Viewed is about all of the changes, not about those of one commit.
  const canView = place.commit === null
  const toggleViewed = useCallback(() => {
    if (!file || !canView) return
    const on = !viewed.has(file.path)
    void setViewed(host, pull, file.path, on)
    if (!on) return
    const position = order.indexOf(file)
    const next = [...order.slice(position + 1), ...order.slice(0, position)].find((one) => !viewed.has(one.path))
    if (next) open(next)
  }, [file, canView, viewed, host, pull, order, open])
  useEffect(() => registerDiffKey('viewed', toggleViewed), [toggleViewed])

  const comments = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { path: name, resolved } of talk?.threads ?? []) if (!resolved) counts.set(name, (counts.get(name) ?? 0) + 1)
    return counts
  }, [talk])

  if (!scope || !files) return error ? <Problem error={error} /> : <div className="empty" role="status">Getting the changes</div>
  if (!file) return <Empty title="No changes"><p>There is nothing in this pull request that is not in {pull.base} already.</p></Empty>
  const done = files.filter((one) => viewed.has(one.path)).length
  return (
    <FilePane
      files={files}
      file={file}
      onOpen={open}
      commit={place.commit}
      commits={commits}
      onCommit={(commit) => go({ commit, file: null })}
      above={canView && (
        <div className="viewed" {...tip('Viewed files', { text: 'GitHub remembers these, and takes away the mark when a file changes again.', keys: commandKeys('pull.viewed') })}>
          <progress value={done} max={files.length} aria-label="Viewed files" />
          <span className="count">{done} of {files.length} viewed</span>
        </div>
      )}
      onMenu={(event, picked) => {
        const all = picked.every((one) => viewed.has(one.path))
        openMenu(event, [
          ...(canView ? [{ label: all ? 'Mark as not viewed' : 'Mark as viewed', run: () => { for (const one of picked) void setViewed(host, pull, one.path, !all) } }] : []),
          { label: 'Copy path', run: () => void copy(picked.map((one) => one.path).join('\n'), 'path') },
          { label: 'File history', disabled: picked.length !== 1, run: () => setView(path, { kind: 'history', path: picked[0]!.path, rev: ends.headSha }) }
        ])
      }}
      isDone={(one) => canView && viewed.has(one.path)}
      badge={(one) => (
        <>
          {canView && comments.has(one.path) && <span className="file-comments"><MessageSquare size={11} /> {comments.get(one.path)}</span>}
          {canView && viewed.has(one.path) && <Check size={13} className="is-added" aria-label="Viewed" />}
        </>
      )}
    >
      {ends.headSha !== headSha && (
        <div className="outdated" role="status">
          <RotateCcw size={14} />
          <span>There are new commits. You can comment again once you have them.</span>
          <button type="button" className="text-button" onClick={() => setEnds(pull)}>Show them</button>
        </div>
      )}
      <FileDiff
        key={`${place.commit}:${file.path}`}
        host={host}
        pull={pull}
        place={place}
        file={file}
        scope={scope}
        head={ends.headSha}
        viewed={canView ? viewed.has(file.path) : null}
        onViewed={toggleViewed}
      />
    </FilePane>
  )
}

interface FileDiffProps {
  host: Host
  pull: PullDetails
  place: PullPlace
  file: FileChange
  scope: Scope
  head: string
  /** Null when it cannot be marked. */
  viewed: boolean | null
  onViewed: () => void
}

function FileDiff({ host, pull, place, file, scope, head, viewed, onViewed }: FileDiffProps) {
  const { value: talk } = useConversation(host, pull.number)
  const [range, setRange] = useState<LineRange | null>(null)
  // Conversations are about the lines of the last version, which a single commit does not have.
  const latest = place.commit === null
  const canComment = latest && head === pull.headSha
  const notes = useMemo<DiffNotes>(() => {
    const threads = latest ? (talk?.threads ?? []).filter((thread) => thread.path === file.path) : []
    const items: DiffNotes['items'] = threads.map((thread) => ({
      id: thread.id,
      side: thread.side as DiffSide,
      line: thread.line,
      node: <ThreadView host={host} pull={pull} thread={thread} />
    }))
    if (range && canComment) {
      const { startLine, line } = range
      const id = `${host.key}${pull.number}:${file.path}:${range.side}:${startLine}:${line}`
      items.push({
        id: 'new',
        side: range.side,
        line,
        node: (
          <div className="thread is-new">
            <Composer
              key={id}
              id={id}
              autoFocus
              label={startLine === line ? `Comment on line ${line}` : `Comment on lines ${startLine} to ${line}`}
              placeholder={startLine === line ? `Comment on line ${line}` : `Comment on lines ${startLine} to ${line}`}
              submit={pull.pending ? 'Add to review' : 'Start a review'}
              onCancel={() => setRange(null)}
              onSend={async (body) => {
                const sent = await startThread(host, pull, { path: file.path, range, body, head, review: pull.pending?.id ?? null })
                if (sent) setRange(null)
                return sent
              }}
            />
          </div>
        )
      })
    }
    return { items, range: canComment ? range : null, onRange: canComment ? setRange : null, reveal: place.thread }
  }, [talk, latest, canComment, file.path, range, host, pull, head, place.thread])

  const source: DiffSource = { ...scope.source, path: file.path, ...(file.oldPath && { oldPath: file.oldPath }) }
  return (
    <DiffView source={source} embedded about={place.commit ? shortSha(place.commit) : ''} notes={notes}>
      {viewed !== null && (
        <button
          type="button"
          className="button is-small"
          aria-pressed={viewed}
          {...tip(viewed ? 'Mark as not viewed' : 'Mark as viewed', { text: viewed ? undefined : 'Then goes on to the next file.', keys: commandKeys('pull.viewed') })}
          onClick={onViewed}
        >
          <Check size={13} className={viewed ? 'is-added' : 'muted'} /> Viewed
        </button>
      )}
    </DiffView>
  )
}
