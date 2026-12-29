import { Check, ChevronRight, Trash2 } from 'lucide-react'
import { memo, useState } from 'react'
import type { PullDetails, ReviewComment, Thread } from '../../../../shared/provider'
import { plural } from '../../lib/format'
import { deleteComment, replyTo, resolveThread } from '../../store/actions'
import { openPull, type Host } from '../../store/hosting'
import { FileTitle, IconButton } from '../bits'
import { tip } from '../Tooltip'
import { Composer } from './Composer'
import { Ago, Face } from './parts'
import { RichText } from './RichText'

/** Where a conversation is, for example "lines 3 to 8". */
export function whereIs({ line, startLine, originalLine, outdated }: Thread): string {
  if (line === null) return originalLine === null ? 'About the whole file' : `Line ${originalLine} of an earlier version`
  const place = startLine !== null && startLine !== line ? `Lines ${startLine} to ${line}` : `Line ${line}`
  return outdated ? `${place}, outdated` : place
}

function Hunk({ text }: { text: string }) {
  return (
    <pre className="thread-hunk">
      {text.split('\n').map((line, i) => <span key={i} className={line.startsWith('+') ? 'is-add' : line.startsWith('-') ? 'is-del' : ''}>{line || ' '}</span>)}
    </pre>
  )
}

function Comment({ host, pull, comment }: { host: Host; pull: PullDetails; comment: ReviewComment }) {
  const { author, html, at, pending, mine } = comment
  return (
    <div className="comment">
      <header>
        <Face person={author} />
        <b>{author.login}</b>
        <span className="muted"><Ago at={at} /></span>
        {pending && <span className="tag" {...tip('Not sent yet', { text: 'Others see it once you send your review.' })}>Pending</span>}
        <span className="spacer" />
        {mine && <IconButton label="Delete comment" onClick={() => void deleteComment(host, pull, comment)}><Trash2 size={13} /></IconButton>}
      </header>
      <RichText html={html} host={host} />
    </div>
  )
}

interface ThreadViewProps {
  host: Host
  pull: PullDetails
  thread: Thread
  /** Also shows the file and the lines, where those are not on screen already. */
  standalone?: boolean
}

/** A conversation about some lines. */
export const ThreadView = memo(function ThreadView({ host, pull, thread, standalone }: ThreadViewProps) {
  const { id, path, resolved, comments, hunk, canReply, canResolve } = thread
  const [open, setOpen] = useState(!resolved)
  const [seen, setSeen] = useState(resolved)
  // Folds away once it is resolved, and opens when it is not any more.
  if (seen !== resolved) {
    setSeen(resolved)
    setOpen(!resolved)
  }
  const [replying, setReplying] = useState(false)
  const pending = comments.some((comment) => comment.pending)
  return (
    <section className={`thread ${resolved ? 'is-resolved' : ''}`} aria-label={`Conversation on ${path}`}>
      <header className="thread-head">
        <button type="button" className="thread-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={`chevron ${open ? 'is-open' : ''}`} />
          {standalone && <FileTitle path={path} />}
          <span className="muted">{whereIs(thread)}</span>
        </button>
        {!open && <span className="muted">{plural(comments.length, 'comment')}</span>}
        {resolved && <span className="tag is-good"><Check size={12} /> Resolved</span>}
        {standalone && <button type="button" className="text-button" onClick={() => openPull(host.path, pull.number, { tab: 'files', file: path, commit: null, thread: id })}>Show in files</button>}
      </header>
      {open && (
        <>
          {(standalone || thread.line === null) && hunk && <Hunk text={hunk} />}
          {comments.map((comment) => <Comment key={comment.id} host={host} pull={pull} comment={comment} />)}
          {replying ? (
            <Composer
              id={`${host.key}${id}`}
              autoFocus
              label="Reply"
              placeholder="Reply"
              submit={pull.pending ? 'Add to review' : 'Reply'}
              onCancel={() => setReplying(false)}
              onSend={async (text) => {
                const sent = await replyTo(host, pull, thread, text)
                if (sent) setReplying(false)
                return sent
              }}
            />
          ) : (
            <footer className="thread-foot">
              {canReply && <button type="button" className="button is-small" onClick={() => setReplying(true)}>Reply</button>}
              {canResolve && !pending && <button type="button" className="button is-small" onClick={() => void resolveThread(host, pull, thread, !resolved)}>{resolved ? 'Reopen' : 'Resolve'}</button>}
            </footer>
          )}
        </>
      )}
    </section>
  )
})
