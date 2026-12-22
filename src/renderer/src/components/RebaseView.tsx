import { ArrowLeft, GripVertical } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RebaseAction, RebaseCandidate, RebaseStep } from '../../../shared/types'
import { errorInfo, git } from '../lib/api'
import { formatDate, plural, shortSha } from '../lib/format'
import { run } from '../store/actions'
import { setView } from '../store/repos'
import { useApp, useRepo, useRepoPath } from '../store/state'
import { Empty, IconButton, Kbd } from './bits'
import { tip } from './Tooltip'

const ACTIONS: { id: RebaseAction; key: string; label: string; hint: string }[] = [
  { id: 'pick', key: 'p', label: 'Pick', hint: 'Keeps the commit.' },
  { id: 'reword', key: 'r', label: 'Reword', hint: 'Keeps it and changes its message.' },
  { id: 'edit', key: 'e', label: 'Edit', hint: 'Stops after it so you can amend it.' },
  { id: 'squash', key: 's', label: 'Squash', hint: 'Joins it to the older commit below and combines messages.' },
  { id: 'fixup', key: 'f', label: 'Fixup', hint: 'Joins it to the older commit below and drops its message.' },
  { id: 'drop', key: 'd', label: 'Drop', hint: 'Removes the commit.' }
]

interface Item extends RebaseCandidate {
  action: RebaseAction
  edited: string | null
}

/** Finds the message each step should end up with. Items run from oldest to newest. */
function planSteps(items: Item[]): { steps: RebaseStep[]; messageOf: Map<string, string> } {
  const messageOf = new Map<string, string>()
  const steps: RebaseStep[] = []
  let combined = ''
  for (const item of items) {
    const { sha, action } = item
    if (action === 'drop' || action === 'fixup') {
      steps.push({ sha, action })
      continue
    }
    if (action === 'squash') {
      combined = item.edited ?? `${combined}\n\n${item.message}`
      messageOf.set(sha, combined)
      steps.push({ sha, action, message: combined })
      continue
    }
    combined = action === 'reword' ? (item.edited ?? item.message) : item.message
    if (action === 'reword') messageOf.set(sha, combined)
    steps.push({ sha, action, ...(action === 'reword' && { message: combined }) })
  }
  return { steps, messageOf }
}

export function RebaseView({ base, baseLabel }: { base: string; baseLabel: string }) {
  const path = useRepoPath()
  const branch = useRepo((r) => r.meta.head.branch) ?? 'HEAD'
  const relative = useApp((s) => s.settings.relativeDates)
  const [items, setItems] = useState<Item[] | null>(null)
  const [merges, setMerges] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState(0)
  const [dragging, setDragging] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    git(path)
      .rebaseCandidates(base)
      .then((result) => {
        if (!live) return
        setMerges(result.merges)
        // Shown newest first, like the graph.
        setItems(result.commits.toReversed().map((c) => ({ ...c, action: 'pick', edited: null })))
      })
      .catch((e: unknown) => live && setError(errorInfo(e).message))
    return () => {
      live = false
    }
  }, [path, base])
  useEffect(() => {
    if (items) list.current?.focus()
    // Focus once, when the list first appears.
    // eslint-disable-next-line react/exhaustive-deps
  }, [items === null])

  const close = (): void => setView(path, { kind: 'graph' })
  if (error) return <Empty title="This rebase could not be prepared"><p>{error}</p></Empty>
  if (!items) return <div className="empty" />

  const { steps, messageOf } = planSteps(items.toReversed())
  const kept = steps.filter((s) => s.action !== 'drop')
  const problem =
    items.length === 0
      ? `${branch} has no commits after ${baseLabel}.`
      : kept.length === 0
        ? 'Keep at least one commit.'
        : kept[0]!.action === 'squash' || kept[0]!.action === 'fixup'
          ? 'The oldest commit cannot be squashed, because nothing is below it.'
          : [...messageOf.values()].some((m) => !m.trim())
            ? 'Every commit needs a message.'
            : null

  const setAction = (index: number, action: RebaseAction): void =>
    setItems(items.map((item, i) => (i === index ? { ...item, action, edited: null } : item)))
  const move = (from: number, to: number): void => {
    if (to < 0 || to >= items.length) return
    const next = [...items]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item!)
    setItems(next)
    setCurrent(to)
  }
  const start = async (): Promise<void> => {
    close()
    await run(path, 'Rebasing', (api) => api.rebaseInteractive(base, steps), { success: 'Rebase finished', undoable: true })
  }

  return (
    <div className="rebase">
      <div className="view-head">
        <IconButton label="Cancel rebase" hint="Nothing has changed yet." onClick={close}><ArrowLeft size={16} /></IconButton>
        <div className="view-title">
          <span>Interactive rebase</span>
          <span className="muted">{plural(items.length, 'commit')} from {branch} onto {baseLabel}</span>
        </div>
        <span className="spacer" />
        {problem && <span className="is-conflict">{problem}</span>}
        <button type="button" className="button is-small" onClick={close}>Cancel</button>
        <button type="button" className="button is-small is-primary" disabled={problem !== null} {...tip('Start rebase', { text: problem ?? 'Rewrites these commits as you set them up here. You can undo it afterwards.' })} onClick={() => void start()}>Start rebase</button>
      </div>
      {merges > 0 && <p className="notice">{plural(merges, 'merge commit')} in this range will be flattened into a straight line.</p>}
      <div
        className="scroll rebase-list"
        role="listbox"
        aria-label="Commits to rebase, newest first"
        tabIndex={0}
        ref={list}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey) return
          const down = event.key === 'ArrowDown' || event.code === 'KeyJ'
          const up = event.key === 'ArrowUp' || event.code === 'KeyK'
          const action = ACTIONS.find((a) => a.key === event.key)
          if (event.key === 'Escape') close()
          else if (event.altKey && (up || down)) move(current, current + (down ? 1 : -1))
          else if (up || down) setCurrent(Math.min(Math.max(current + (down ? 1 : -1), 0), items.length - 1))
          else if (action) setAction(current, action.id)
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {items.map((item, index) => (
          <div
            key={item.sha}
            className={`rebase-row is-${item.action} ${index === current ? 'is-selected' : ''} ${dragging === item.sha ? 'is-dragging' : ''}`}
            role="option"
            aria-selected={index === current}
            draggable
            onClick={() => setCurrent(index)}
            onDragStart={(event) => {
              setDragging(item.sha)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/x-rebase', item.sha)
            }}
            onDragEnd={() => setDragging(null)}
            onDragOver={(event) => {
              if (!dragging) return
              event.preventDefault()
              const from = items.findIndex((i) => i.sha === dragging)
              if (from !== index) move(from, index)
            }}
          >
            <span className="grip" {...tip('Drag to reorder', { slow: true })}><GripVertical size={14} /></span>
            <select value={item.action} {...tip('', { text: ACTIONS.find((a) => a.id === item.action)?.hint, slow: true, beside: true })} aria-label={`Action for ${item.subject}`} onChange={(e) => setAction(index, e.target.value as RebaseAction)}>
              {ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
            <code>{shortSha(item.sha)}</code>
            <span className="rebase-subject ellipsis">{item.subject}</span>
            <span className="muted">{item.author}</span>
            <span className="muted">{formatDate(item.date, relative)}</span>
            {messageOf.has(item.sha) && (
              <textarea
                rows={Math.min(8, messageOf.get(item.sha)!.split('\n').length + 1)}
                value={messageOf.get(item.sha)}
                aria-label="Commit message"
                draggable
                onDragStart={(e) => { e.preventDefault(); e.stopPropagation() }}
                onChange={(e) => setItems(items.map((other, i) => (i === index ? { ...other, edited: e.target.value } : other)))}
              />
            )}
          </div>
        ))}
        <div className="rebase-base"><span className="ellipsis">{baseLabel}</span> stays as it is</div>
      </div>
      <footer className="rebase-help">
        {ACTIONS.map((a) => <span key={a.id} {...tip(a.label, { text: a.hint, keys: a.key })}><Kbd keys={a.key} /> {a.label}</span>)}
        <span><Kbd keys="alt+arrowup" /> <Kbd keys="alt+arrowdown" /> Move</span>
      </footer>
    </div>
  )
}
