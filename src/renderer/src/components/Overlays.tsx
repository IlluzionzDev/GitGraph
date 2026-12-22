import { ChevronRight, CircleAlert, CircleCheck, FolderGit2, GitBranch, Info, Search, TriangleAlert, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ReflogEntry, Settings } from '../../../shared/types'
import { app, git } from '../lib/api'
import { formatDate, shortSha } from '../lib/format'
import { fuzzyScore } from '../lib/fuzzy'
import { formatKey } from '../lib/keys'
import { checkoutRef, createBranch, reset } from '../store/actions'
import { COMMANDS } from '../store/commands'
import { goToCommit, openRepo } from '../store/repos'
import { getApp, getRepo, setApp, useApp, type DialogSpec, type Field, type FieldValue, type MenuItem, type Toast } from '../store/state'
import { copy, dismissToast, openMenu, showError, updateSettings } from '../store/ui'
import { IconButton, Kbd } from './bits'
import { tip } from './Tooltip'

/** A modal using the native dialog element, which handles focus and Escape. */
function Modal({ title, className = '', onClose, children }: { title: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    const previous = document.activeElement
    element?.showModal()
    element?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => {
      // Nothing outside an open modal dialog can take the focus.
      element?.close()
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="modal-body">{children}</div>
    </dialog>
  )
}

// ---- Dialogs ---------------------------------------------------------------------------------------

function FieldInput({ field, value, error, first, onChange }: { field: Field; value: FieldValue; error: string | null; first: boolean; onChange: (value: FieldValue) => void }) {
  const id = `field-${field.name}`
  if (field.type === 'checkbox') {
    return (
      <label className="check">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {field.label}
      </label>
    )
  }
  const shared = { id, 'data-autofocus': first || undefined, 'aria-invalid': error !== null, 'aria-describedby': `${id}-note`, spellCheck: false }
  return (
    <div className="field">
      <label htmlFor={id}>{field.label}</label>
      {field.type === 'textarea' ? (
        <textarea {...shared} rows={4} value={String(value)} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === 'select' ? (
        <select {...shared} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <span className="field-row">
          <input {...shared} value={String(value)} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />
          {field.type === 'directory' && (
            <button type="button" className="button" onClick={async () => { const picked = await app.pickDirectory(field.label); if (picked) onChange(picked) }}>Browse…</button>
          )}
        </span>
      )}
      <span id={`${id}-note`} className={`field-note ${error ? 'is-error' : ''}`}>{error ?? field.hint}</span>
    </div>
  )
}

function DialogForm({ spec, resolve }: { spec: DialogSpec; resolve: (result: { action: string; values: Record<string, FieldValue> } | null) => void }) {
  const fields = spec.fields ?? []
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])))
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const problems = Object.fromEntries(fields.map((f) => [f.name, f.validate?.(String(values[f.name] ?? ''), values) ?? null]))
  const primary = spec.actions.at(-1)!
  const submit = (action: string): void => {
    if (Object.values(problems).some(Boolean)) return setTouched(new Set(fields.map((f) => f.name)))
    resolve({ action, values })
  }
  return (
    <Modal title={spec.title} onClose={() => resolve(null)}>
      <form onSubmit={(event) => { event.preventDefault(); submit(primary.id) }} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(primary.id) }}>
        <h2>{spec.title}</h2>
        {spec.body && <div className="modal-text">{spec.body}</div>}
        {fields.map((field, i) => (
          <FieldInput
            key={field.name}
            field={field}
            first={i === 0}
            value={values[field.name]!}
            error={touched.has(field.name) ? (problems[field.name] ?? null) : null}
            onChange={(value) => {
              setValues((old) => ({ ...old, [field.name]: value }))
              setTouched((old) => new Set([...old, field.name]))
            }}
          />
        ))}
        <div className="modal-actions">
          <button type="button" className="button" onClick={() => resolve(null)}>Cancel</button>
          {spec.actions.map((action) => (
            <button
              key={action.id}
              type={action === primary ? 'submit' : 'button'}
              data-autofocus={(fields.length === 0 && action === primary) || undefined}
              className={`button ${action.kind === 'primary' ? 'is-primary' : ''} ${action.kind === 'danger' ? 'is-danger' : ''}`}
              onClick={action === primary ? undefined : () => submit(action.id)}
            >
              {action.label}
            </button>
          ))}
        </div>
      </form>
    </Modal>
  )
}

function PasswordPrompt({ request }: { request: { id: number; text: string; secret: boolean } }) {
  const [value, setValue] = useState('')
  const answer = (text: string | null): void => {
    setApp((s) => ({ prompts: s.prompts.filter((p) => p.id !== request.id) }))
    void app.answerPrompt(request.id, text)
  }
  return (
    <Modal title="Git needs your input" onClose={() => answer(null)}>
      <form onSubmit={(event) => { event.preventDefault(); answer(value) }}>
        <h2>Git needs your input</h2>
        <p className="modal-text prompt-text">{request.text}</p>
        <div className="field">
          <input data-autofocus type={request.secret ? 'password' : 'text'} value={value} aria-label={request.text} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
          <span className="field-note">Passed straight to git. GitGraph does not save it.</span>
        </div>
        <div className="modal-actions">
          <button type="button" className="button" onClick={() => answer(null)}>Cancel</button>
          <button type="submit" className="button is-primary">Continue</button>
        </div>
      </form>
    </Modal>
  )
}

// ---- Context menu ----------------------------------------------------------------------------------

function MenuList({ items, x, y, onClose, nested }: { items: MenuItem[]; x: number; y: number; onClose: () => void; nested?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: x, top: y })
  const [sub, setSub] = useState<{ index: number; x: number; y: number; serial: number } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const box = element.getBoundingClientRect()
    setPlace({ left: Math.max(4, Math.min(x, innerWidth - box.width - 4)), top: Math.max(4, Math.min(y, innerHeight - box.height - 4)) })
    element.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [x, y])
  const closeSub = (): void => {
    ref.current?.querySelector<HTMLElement>('[aria-haspopup][data-open]')?.focus()
    setSub(null)
  }
  const openSub = (index: number, element: Element): void => {
    const box = element.getBoundingClientRect()
    // A new serial remounts the submenu, which moves focus into one that hovering had already opened.
    setSub((old) => ({ index, x: box.right - 2, y: box.top - 5, serial: (old?.serial ?? 0) + 1 }))
  }
  const current = sub === null ? undefined : items[sub.index]
  return (
    <>
      <div
        ref={ref}
        className="menu"
        role="menu"
        style={place}
        onKeyDown={(event) => {
          const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
          const position = buttons.indexOf(document.activeElement as HTMLElement)
          if (event.key === 'ArrowDown') buttons[(position + 1) % buttons.length]?.focus()
          else if (event.key === 'ArrowUp') buttons.at(position - 1)?.focus()
          else if (event.key === 'ArrowRight') (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[aria-haspopup]')?.click()
          else if (event.key === 'Escape' && sub) closeSub()
          else if (event.key === 'Escape' || (event.key === 'ArrowLeft' && nested)) onClose()
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {items.map((item, index) => {
          // Menus are built once and never reordered.
          // eslint-disable-next-line react/no-array-index-key
          if (item === 'separator') return <hr key={index} />
          // eslint-disable-next-line react/no-array-index-key
          if ('heading' in item) return <div key={index} className="menu-heading ellipsis">{item.heading}</div>
          return (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={item.danger ? 'is-danger' : ''}
              aria-haspopup={item.submenu ? 'menu' : undefined}
              data-open={sub?.index === index || undefined}
              {...(item.hint && tip('', { text: item.hint, slow: true, beside: true }))}
              onMouseEnter={(event) => (item.submenu ? openSub(index, event.currentTarget) : setSub(null))}
              onClick={(event) => {
                if (item.submenu) return openSub(index, event.currentTarget)
                setApp({ menu: null })
                item.run?.()
              }}
            >
              <span className="ellipsis">{item.label}</span>
              {item.keys && <Kbd keys={item.keys} />}
              {item.submenu && <ChevronRight size={13} />}
            </button>
          )
        })}
      </div>
      {sub && current && typeof current === 'object' && 'submenu' in current && current.submenu && (
        <MenuList key={sub.serial} items={current.submenu} x={sub.x} y={sub.y} nested onClose={closeSub} />
      )}
    </>
  )
}

function ContextMenu() {
  const menu = useApp((s) => s.menu)
  const previous = useRef<Element | null>(null)
  useEffect(() => {
    if (menu) return
    if (previous.current instanceof HTMLElement && document.activeElement === document.body) previous.current.focus()
  }, [menu])
  if (!menu) return null
  previous.current ??= document.activeElement
  const close = (): void => setApp({ menu: null })
  return (
    <div className="menu-layer" onMouseDown={(e) => e.target === e.currentTarget && close()} onContextMenu={(e) => { e.preventDefault(); close() }}>
      <MenuList key={`${menu.x}:${menu.y}`} items={menu.items} x={menu.x} y={menu.y} onClose={close} />
    </div>
  )
}

// ---- Toasts ----------------------------------------------------------------------------------------

const TOAST_ICON = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert }

function ToastCard({ toast }: { toast: Toast }) {
  const [open, setOpen] = useState(toast.kind === 'warning')
  const Icon = TOAST_ICON[toast.kind]
  return (
    <div className={`toast is-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <Icon size={16} />
      <div className="toast-text">
        <span>{toast.title}</span>
        {toast.detail && (open ? <pre>{toast.detail}</pre> : <button type="button" className="text-button" onClick={() => setOpen(true)}>Show details</button>)}
      </div>
      {toast.action && <button type="button" className="text-button" onClick={() => { dismissToast(toast.id); toast.action!.run() }}>{toast.action.label}</button>}
      <IconButton label="Dismiss" onClick={() => dismissToast(toast.id)}><X size={13} /></IconButton>
    </div>
  )
}

// ---- Command palette -------------------------------------------------------------------------------

interface Entry {
  id: string
  label: string
  hint?: string
  keys?: string
  icon: ReactNode
  run: () => void
}

function Palette() {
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

function Shortcuts() {
  const groups = Object.entries(Object.groupBy(COMMANDS.filter((c) => c.keys?.length && !/^tab\.[2-9]$/.test(c.id)), (c) => c.group))
  return (
    <Modal title="Keyboard shortcuts" className="is-wide" onClose={() => setApp({ overlay: null })}>
      <h2 data-autofocus tabIndex={-1}>Keyboard shortcuts</h2>
      <div className="shortcut-groups">
        {groups.map(([group, commands]) => (
          <section key={group}>
            <h3>{group}</h3>
            {commands?.map((c) => (
              <div key={c.id} className="shortcut-row">
                <span>{c.id === 'tab.1' ? 'Go to tab 1 to 9' : c.title}</span>
                <span>{c.id === 'tab.1' ? <kbd>{formatKey('mod+1')} – 9</kbd> : c.keys!.map((k) => <Kbd key={k} keys={k} />)}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}

// ---- Settings and reflog ---------------------------------------------------------------------------

function SettingsDialog() {
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const choice = <K extends keyof Settings>(key: K, label: string, options: [Settings[K] & (string | number), string][], hint?: string) => (
    <div className="setting">
      <label htmlFor={`set-${key}`}>{label}{hint && <span className="field-note">{hint}</span>}</label>
      <select
        id={`set-${key}`}
        value={String(settings[key])}
        onChange={(e) => updateSettings({ [key]: options.find(([v]) => String(v) === e.target.value)![0] } as Partial<Settings>)}
      >
        {options.map(([value, text]) => <option key={String(value)} value={String(value)}>{text}</option>)}
      </select>
    </div>
  )
  const toggle = (label: string, checked: boolean, onChange: (checked: boolean) => void) => (
    <label className="setting"><span>{label}</span><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /></label>
  )
  const columns = settings.graphColumns
  return (
    <Modal title="Settings" className="is-settings" onClose={() => setApp({ overlay: null })}>
      <h2 data-autofocus tabIndex={-1}>Settings</h2>
      <section>
        <h3>Appearance</h3>
        {choice('theme', 'Theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match system']])}
        {toggle('Show relative dates', settings.relativeDates, (v) => updateSettings({ relativeDates: v }))}
        {toggle('Show author in graph', columns.author, (v) => updateSettings({ graphColumns: { ...columns, author: v } }))}
        {toggle('Show date in graph', columns.date, (v) => updateSettings({ graphColumns: { ...columns, date: v } }))}
        {toggle('Show SHA in graph', columns.sha, (v) => updateSettings({ graphColumns: { ...columns, sha: v } }))}
      </section>
      <section>
        <h3>Git</h3>
        {choice('pullMode', 'Pull button', [['ff-only', 'Fast-forward only'], ['merge', 'Merge'], ['rebase', 'Rebase']])}
        {choice('autoFetchMinutes', 'Fetch in the background', [[0, 'Never'], [1, 'Every minute'], [5, 'Every 5 minutes'], [15, 'Every 15 minutes'], [60, 'Every hour']], 'The only network use that you do not start yourself.')}
      </section>
      <section>
        <h3>Diffs and files</h3>
        {choice('diffFontSize', 'Font size', [10, 11, 12, 13, 14, 16, 18].map((n) => [n, `${n} px`]))}
        {choice('tabSize', 'Tab width', [2, 4, 8].map((n) => [n, String(n)]))}
        {toggle('Split view', settings.diffSplit, (v) => updateSettings({ diffSplit: v }))}
        {toggle('Show files as a tree', settings.fileTree, (v) => updateSettings({ fileTree: v }))}
        <div className="setting">
          <label htmlFor="set-editor">Editor command<span className="field-note">For example: code, subl, zed</span></label>
          <input id="set-editor" value={settings.editorCommand} spellCheck={false} onChange={(e) => updateSettings({ editorCommand: e.target.value })} />
        </div>
      </section>
      <p className="muted about">GitGraph {info?.version} with git {info?.gitVersion ?? 'not found'}</p>
    </Modal>
  )
}

function Reflog() {
  const path = useApp((s) => s.active) ?? ''
  const relative = useApp((s) => s.settings.relativeDates)
  const [entries, setEntries] = useState<ReflogEntry[]>([])
  useEffect(() => {
    if (path) git(path).reflog().then(setEntries).catch(showError)
  }, [path])
  const close = (): void => setApp({ overlay: null })
  const after = (work: () => void) => (): void => {
    close()
    setTimeout(work)
  }
  return (
    <Modal title="Reflog" className="is-wide" onClose={close}>
      <h2 data-autofocus tabIndex={-1}>Reflog</h2>
      <p className="modal-text">Every position HEAD has had recently. Use it to recover commits that no branch points at.</p>
      <div className="reflog">
        {entries.map((entry) => (
          <div key={entry.selector} className="reflog-row">
            <code>{shortSha(entry.sha)}</code>
            <span className="ellipsis">{entry.message}</span>
            <span className="muted">{formatDate(entry.date, relative)}</span>
            <button
              type="button"
              className="text-button"
              onClick={(event) => {
                const { clientX, clientY } = event
                const items: MenuItem[] = [
                  { label: 'Show in graph', run: () => void goToCommit(path, entry.sha) },
                  { label: 'Create branch here…', run: () => void createBranch(path, entry.sha) },
                  { label: 'Reset here, keeping changes', run: () => void reset(path, entry.sha, 'mixed') },
                  { label: 'Copy SHA', run: () => void copy(entry.sha, shortSha(entry.sha)) }
                ]
                after(() => openMenu({ clientX, clientY, preventDefault: () => {} }, items))()
              }}
            >
              Actions
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}

export function Overlays() {
  const dialog = useApp((s) => s.dialog)
  const overlay = useApp((s) => s.overlay)
  const toasts = useApp((s) => s.toasts)
  const prompt = useApp((s) => s.prompts[0])
  const clone = useApp((s) => s.clone)
  return (
    <>
      {overlay === 'palette' && <Palette />}
      {overlay === 'shortcuts' && <Shortcuts />}
      {overlay === 'settings' && <SettingsDialog />}
      {overlay === 'reflog' && <Reflog />}
      {clone && (
        <Modal title="Cloning" onClose={() => {}}>
          <h2>Cloning</h2>
          <p className="modal-text clone-text">{clone.text}</p>
          <div className="modal-actions"><button type="button" className="button" onClick={() => void app.cancelClone()}>Cancel</button></div>
        </Modal>
      )}
      {dialog && <DialogForm key={dialog.id} spec={dialog.spec} resolve={dialog.resolve} />}
      {prompt && <PasswordPrompt key={prompt.id} request={prompt} />}
      <ContextMenu />
      <div className="toasts">{toasts.map((t) => <ToastCard key={t.id} toast={t} />)}</div>
    </>
  )
}
