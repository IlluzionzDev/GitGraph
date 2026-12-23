import { ChevronRight, FolderGit2, GitBranch, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fuzzyScore } from '../../lib/fuzzy'
import { checkoutRef } from '../../store/actions'
import { COMMANDS } from '../../store/commands'
import { getApp, getRepo, setApp } from '../../store/state'
import { openRepo } from '../../store/tabs'
import { Kbd } from '../bits'
import { Modal } from './Modal'

interface Entry {
  id: string
  label: string
  hint?: string
  keys?: string
  icon: ReactNode
  run: () => void
}

export function Palette() {
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const close = (): void => setApp({ overlay: null })

  const entries = useMemo<Entry[]>(() => {
    const { active, settings, tabs } = getApp()
    const repo = getRepo(active ?? '')
    const commands = COMMANDS.filter((c) => !c.keyOnly && (c.when?.() ?? true)).map((c): Entry => ({ id: c.id, label: c.title, hint: c.group, icon: <ChevronRight size={14} />, run: c.run, ...(c.keys?.[0] && { keys: c.keys[0] }) }))
    const branches = (repo?.meta.refs ?? [])
      .filter((r) => r.kind !== 'tag' && r.name !== repo?.meta.head.branch)
      .toSorted((a, b) => b.date - a.date)
      .map((ref): Entry => ({ id: ref.full, label: `Checkout ${ref.name}`, hint: ref.kind === 'local' ? 'Local branch' : 'Remote branch', icon: <GitBranch size={14} />, run: () => void checkoutRef(repo!.path, ref) }))
    const recent = settings.recent
      .filter((r) => r.path !== active)
      .map((r): Entry => ({ id: r.path, label: `Open ${r.name}`, hint: tabs.includes(r.path) ? 'Open tab' : r.path, icon: <FolderGit2 size={14} />, run: () => void openRepo(r.path) }))
    return [...commands, ...branches, ...recent]
  }, [])

  const results = useMemo(() => {
    if (!query.trim()) return entries.slice(0, 80)
    return entries
      .flatMap((entry) => {
        const score = fuzzyScore(query, entry.label)
        return score === null ? [] : [{ entry, score }]
      })
      .toSorted((a, b) => b.score - a.score)
      .slice(0, 80)
      .map((r) => r.entry)
  }, [entries, query])

  const choose = (entry: Entry | undefined): void => {
    if (!entry) return
    close()
    // Let the palette close first, so a dialog opened by the command gets the focus.
    setTimeout(entry.run)
  }
  useEffect(() => {
    list.current?.children[position]?.scrollIntoView({ block: 'nearest' })
  }, [position, results])

  return (
    <Modal title="Command palette" className="is-palette" onClose={close}>
      <div className="palette-input">
        <Search size={16} />
        <input
          data-autofocus
          value={query}
          placeholder="Type a command, branch or repository"
          aria-label="Search commands, branches and repositories"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={results[position] ? `palette-${position}` : undefined}
          spellCheck={false}
          onChange={(e) => { setQuery(e.target.value); setPosition(0) }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') setPosition(Math.min(position + 1, results.length - 1))
            else if (event.key === 'ArrowUp') setPosition(Math.max(position - 1, 0))
            else if (event.key === 'Enter') choose(results[position])
            else return
            event.preventDefault()
          }}
        />
      </div>
      <div className="palette-results" id="palette-results" role="listbox" aria-label="Results" ref={list}>
        {results.map((entry, i) => (
          <div key={entry.id} id={`palette-${i}`} role="option" aria-selected={i === position} className={`palette-row ${i === position ? 'is-selected' : ''}`} onMouseMove={() => i !== position && setPosition(i)} onClick={() => choose(entry)}>
            {entry.icon}
            <span className="ellipsis">{entry.label}</span>
            <span className="palette-hint ellipsis">{entry.hint}</span>
            {entry.keys && <Kbd keys={entry.keys} />}
          </div>
        ))}
        {results.length === 0 && <p className="palette-none">Nothing matches “{query}”</p>}
      </div>
    </Modal>
  )
}
