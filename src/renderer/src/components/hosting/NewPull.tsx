import { ArrowLeft, CircleCheck, CircleX, Clock, GitPullRequestCreate } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { NewChanges, Project, PullForm, PullSummary } from '../../../../shared/provider'
import type { DiffSource, GitErrorInfo, RefInfo } from '../../../../shared/types'
import { git } from '../../lib/api'
import { plural, shortSha } from '../../lib/format'
import { formatKey } from '../../lib/keys'
import { useLive } from '../../lib/live'
import { basesOf, branchName, headOf, headsOf, suggestBody, suggestTitle, usualTemplate, type Head } from '../../lib/newPull'
import { addRemote, createPull } from '../../store/actions'
import { changeHead, openPull, patchDraft, patchHosted, pullsFrom, useHosted, type Host } from '../../store/hosting'
import { EMPTY_PULL_DRAFT, isDirty, useRepo, type NewPullPlace, type PullDraft } from '../../store/state'
import { confirm, copy, openMenu } from '../../store/ui'
import { Empty, IconButton } from '../bits'
import { DiffView } from '../diff/DiffView'
import { tip } from '../Tooltip'
import { CommitList } from './Commits'
import { FilePane, useOpenFile } from './FilePane'
import { Problem, ProjectPicker, RefreshButton } from './parts'
import { Tabs } from './Tabs'

const FOREVER = (): number => Infinity

// ---- What is read ----------------------------------------------------------------------------------

/** Compares the branches here, with git. While they move, what was there before stays on screen. */
function useChanges({ path, key }: Host, ref: string, base: string | undefined, head: string | undefined) {
  const known = Boolean(base && head)
  const load = async (): Promise<{ version: string; value: NewChanges | null }> => ({
    version: '',
    value: base && head ? await git(path).newChanges(base, head) : null
  })
  const { value, error } = useLive(known ? `${key}new:${base}:${head}` : `${key}new:`, load, FOREVER)
  const [last, setLast] = useState<{ ref: string; changes: NewChanges } | null>(null)
  if (value && value !== last?.changes) setLast({ ref, changes: value })
  const old = known && !error && last?.ref === ref ? last.changes : null
  return { changes: value ?? old, isFresh: value !== null, error }
}

/** The pull request that is open for these branches already, if there is one. */
function useExisting(host: Host, head: Head | null, base: RefInfo | null): PullSummary | null {
  const slug = head?.published ? head.project.slug : ''
  const branch = head?.branch ?? ''
  const { value } = useHosted<PullSummary[]>(
    host,
    slug ? pullsFrom(slug, branch) : 'none',
    async (api, known) => (slug ? api.pullsFrom(slug, branch, known) : { version: '', value: [] }),
    () => (slug ? 30_000 : Infinity)
  )
  return (base && value?.find((pull) => pull.base === branchName(base))) ?? null
}

// ---- Choosing branches -----------------------------------------------------------------------------

interface BranchSelectProps {
  label: string
  value: string
  groups: { name: string; refs: RefInfo[] }[]
  onChange: (ref: string) => void
}

/** There can be thousands of branches, so this is only drawn again when they change. */
const BranchSelect = memo(function BranchSelect({ label, value, groups, onChange }: BranchSelectProps) {
  const options = (refs: RefInfo[]) => refs.map((ref) => <option key={ref.full} value={ref.full}>{branchName(ref)}</option>)
  const known = groups.some(({ refs }) => refs.some((ref) => ref.full === value))
  return (
    <select aria-label={label} value={known ? value : ''} onChange={(event) => onChange(event.target.value)}>
      {!known && <option value="" disabled>Choose a branch</option>}
      {groups.length === 1 ? options(groups[0]!.refs) : groups.map(({ name, refs }) => refs.length > 0 && <optgroup key={name} label={name}>{options(refs)}</optgroup>)}
    </select>
  )
})

const newestFirst = (refs: RefInfo[]): RefInfo[] => refs.toSorted((a, b) => b.date - a.date)

// ---- Whether it can be opened ----------------------------------------------------------------------

interface Verdict {
  tone: 'is-good' | 'is-bad' | 'is-waiting'
  title: string
  text: string
}

interface Situation {
  head: Head | null
  base: RefInfo | null
  target: Project
  changes: NewChanges | null
  isFresh: boolean
  error: GitErrorInfo | null
  existing: PullSummary | null
}

/** Whether both ends are the same branch. */
const isSame = ({ head, base, target }: Pick<Situation, 'head' | 'base' | 'target'>): boolean =>
  head !== null && base !== null && head.project.slug === target.slug && head.branch === branchName(base)

function judge(situation: Situation): Verdict {
  const { head, base, target, changes, isFresh, error, existing } = situation
  if (!base) return { tone: 'is-bad', title: 'Nothing to merge into', text: `No branches of ${target.remote} are here yet. Fetch them first.` }
  const into = branchName(base)
  if (!head) return { tone: 'is-waiting', title: 'Choose a branch', text: `Pick the one that has your changes for ${into}.` }
  if (isSame(situation)) return { tone: 'is-waiting', title: 'Choose another branch', text: `${into} is where the changes go. If you made commits on it, create a branch for them first.` }
  if (existing) return { tone: 'is-bad', title: 'Already open', text: `#${existing.number} ${existing.title}` }
  if (error) return { tone: 'is-bad', title: 'Cannot be compared', text: error.message }
  if (!changes || !isFresh) return { tone: 'is-waiting', title: 'Comparing', text: `Looking for what ${into} does not have yet.` }
  if (changes.total === 0) return { tone: 'is-bad', title: 'No changes', text: `Everything in ${head.branch} is in ${into} already.` }
  const text = `${plural(changes.total, 'commit')} for ${into}.`
  return { tone: 'is-good', title: 'Ready to open', text: head.push ? `${text} ${head.push} is pushed to ${head.project.remote} first.` : text }
}

const ICONS: Record<Verdict['tone'], ReactNode> = {
  'is-good': <CircleCheck size={16} />,
  'is-bad': <CircleX size={16} />,
  'is-waiting': <Clock size={16} />
}

// ---- Parts -----------------------------------------------------------------------------------------

interface OptionsProps {
  host: Host
  projects: Project[]
  form: PullForm
  head: Head | null
  verdict: Verdict
  existing: PullSummary | null
  draft: PullDraft
  template: string
  onDraft: (patch: Partial<PullDraft>) => void
  onTemplate: (name: string) => void
}

function Options({ host, projects, form, head, verdict, existing, draft, template, onDraft, onTemplate }: OptionsProps) {
  const { path, project: target } = host
  const current = useRepo((r) => r.meta.head.branch)
  const dirty = useRepo(isDirty)
  const url = useRepo((r) => r.meta.remotes.find((remote) => remote.name === target.remote)?.fetchUrl) ?? ''
  const { parent } = form
  const missing = parent && !projects.some(({ slug }) => slug.toLowerCase() === parent.toLowerCase()) ? parent : null
  const toggle = (label: string, note: string, key: 'draft' | 'editable') => (
    <label className="check-option">
      <input type="checkbox" checked={draft[key]} onChange={(event) => onDraft({ [key]: event.target.checked })} />
      <span>{label}<span className="field-note">{note}</span></span>
    </label>
  )
  return (
    <aside className="pull-side">
      <div>
        <div className={`merge-box ${verdict.tone}`} role="status">
          {ICONS[verdict.tone]}
          <div>
            <b>{verdict.title}</b>
            <p className="muted">{verdict.text}</p>
            {existing && <button type="button" className="button is-wide" onClick={() => openPull(path, existing.number)}>Show it</button>}
          </div>
        </div>
        {dirty && head !== null && head.push !== null && head.push === current && <p className="field-note">Your uncommitted changes are not part of it.</p>}
      </div>
      {head && !head.published && projects.length > 1 && (
        <section className="field">
          <label htmlFor="new-pull-to">Push the branch to</label>
          <select id="new-pull-to" value={head.project.remote} onChange={(event) => onDraft({ to: event.target.value })}>
            {projects.map(({ remote, slug }) => <option key={remote} value={remote}>{remote} ({slug})</option>)}
          </select>
        </section>
      )}
      {form.templates.length > 1 && (
        <section className="field">
          <label htmlFor="new-pull-template">Template</label>
          <select id="new-pull-template" value={template} onChange={(event) => onTemplate(event.target.value)}>
            <option value="">None</option>
            {form.templates.map(({ name }) => <option key={name} value={name}>{name}</option>)}
          </select>
        </section>
      )}
      <section className="check-options">
        {toggle('Draft', 'It cannot be merged until you mark it as ready.', 'draft')}
        {head && head.project.slug !== target.slug && toggle('Let maintainers push to it', `People who can push to ${target.slug} can then add commits to your branch.`, 'editable')}
      </section>
      {missing && (
        <section>
          <h3>This is a fork</h3>
          <p>It goes into {target.slug} itself. To send changes to {missing}, add that as a remote.</p>
          <button type="button" className="button is-small" onClick={() => void addRemote(path, { name: 'upstream', fetchUrl: url.replace(target.slug, missing) })}>Add {missing}</button>
        </section>
      )}
    </aside>
  )
}

/** The files that would change, for all commits or for one of them. */
function NewFiles({ host: { path, key }, changes, place }: { host: Host; changes: NewChanges; place: NewPullPlace }) {
  const { commit } = place
  const load = async () => ({ version: '', value: commit ? await git(path).commitDetails(commit) : null })
  const { value: single, error } = useLive(`${key}commit:${commit ?? ''}`, load, FOREVER)
  const files = commit ? single?.files : changes.files
  const { file } = useOpenFile(files, place.file)
  const go = useCallback((patch: Partial<NewPullPlace>) => patchHosted(path, ({ newPull }) => ({ newPull: newPull && { ...newPull, ...patch } })), [path])
  const open = useCallback((next: { path: string }) => go({ file: next.path }), [go])
  if (!files) return error ? <Problem error={error} /> : <div className="empty" role="status">Getting the changes</div>
  if (!file) return <Empty title="No changes"><p>These commits change no files.</p></Empty>
  const source: DiffSource = {
    ...(commit ? { kind: 'commit', sha: commit, parent: single?.parents[0] ?? null } : { kind: 'range', from: changes.from, to: changes.to }),
    path: file.path,
    ...(file.oldPath && { oldPath: file.oldPath })
  }
  return (
    <FilePane
      files={files}
      file={file}
      onOpen={open}
      commit={commit}
      commits={changes.commits}
      onCommit={(sha) => go({ commit: sha, file: null })}
      onMenu={(event, picked) => openMenu(event, [{ label: 'Copy path', run: () => void copy(picked.map((one) => one.path).join('\n'), 'path') }])}
    >
      <DiffView key={`${commit}:${file.path}`} source={source} embedded about={commit ? shortSha(commit) : ''} />
    </FilePane>
  )
}

// ---- The page --------------------------------------------------------------------------------------

/** Writes a pull request, with a look at what it would change. Nothing is sent before it is opened. */
export function NewPull({ host, projects, place }: { host: Host; projects: Project[]; place: NewPullPlace }) {
  const { path, project: target } = host
  const { head: ref, tab } = place
  const refs = useRepo((r) => r.meta.refs)
  const pushing = useRepo((r) => r.busy !== null)
  const draft = useRepo((r) => r.hosted.pullDrafts[ref]) ?? EMPTY_PULL_DRAFT
  const { value: form, error: problem } = useHosted<PullForm>(host, 'form', (api, known) => api.pullForm(known), () => 10 * 60_000)
  const [busy, setBusy] = useState(false)

  const { bases, base: usual } = useMemo(() => (form ? basesOf(refs, target, form) : { bases: [], base: null }), [refs, target, form])
  const base = bases.find((one) => one.full === draft.base) ?? usual
  const head = useMemo(() => {
    const branch = refs.find((one) => one.full === ref)
    return branch ? headOf(branch, refs, projects, target, draft.to) : null
  }, [refs, ref, projects, target, draft.to])
  const same = isSame({ head, base, target })
  const { changes: compared, isFresh, error } = useChanges(host, ref, same ? undefined : base?.sha, head?.sha)
  const changes = same ? null : compared
  const existing = useExisting(host, same ? null : head, base)
  const verdict = judge({ head, base, target, changes, isFresh, error, existing })

  const template = draft.template ?? (form && usualTemplate(form)) ?? ''
  const suggested = {
    title: head && changes ? suggestTitle(head.branch, changes) : '',
    body: form && changes ? suggestBody(changes, form, template) : ''
  }
  const title = draft.title ?? suggested.title
  const body = draft.body ?? suggested.body
  const canCreate = verdict.tone === 'is-good' && title.trim() !== '' && !busy && !pushing

  const headGroups = useMemo(() => {
    const { local, remote } = headsOf(refs, projects)
    return [
      { name: 'Here', refs: newestFirst(local) },
      ...projects.map((project) => ({ name: `Only on ${project.remote}`, refs: newestFirst(remote.filter((one) => one.remote === project.remote)) }))
    ]
  }, [refs, projects])
  const baseGroups = useMemo(() => [{ name: target.remote, refs: newestFirst(bases) }], [bases, target])
  const onHead = useCallback((next: string) => changeHead(path, ref, next), [path, ref])
  const onDraft = useCallback((patch: Partial<PullDraft>) => patchDraft(path, ref, patch), [path, ref])
  const onBase = useCallback((next: string) => onDraft({ base: next }), [onDraft])
  const onTemplate = async (name: string): Promise<void> => {
    const typed = draft.body !== null && draft.body.trim() !== '' && draft.body !== suggested.body
    if (typed && !(await confirm('Replace your description?', 'The template takes the place of what you wrote.', 'Replace', 'danger'))) return
    onDraft({ template: name, body: null })
  }

  const create = async (): Promise<void> => {
    if (!canCreate || !head || !base) return
    setBusy(true)
    await createPull(host, ref, head, { title: title.trim(), body, base: branchName(base), draft: draft.draft, editable: draft.editable })
    setBusy(false)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      void create()
    } else if (event.key === 'Escape' && event.target instanceof HTMLElement) {
      event.stopPropagation()
      event.target.blur()
    }
  }

  const input = useRef<HTMLInputElement>(null)
  const ready = form !== null
  useEffect(() => {
    if (ready) input.current?.focus({ preventScroll: true })
  }, [ready])

  const size = changes && {
    files: changes.files.length,
    additions: changes.files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    deletions: changes.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    commits: changes.total
  }
  const go = (patch: Partial<NewPullPlace>): void => patchHosted(path, { newPull: { ...place, ...patch } })
  return (
    <div className="hosted pull">
      <header className="pull-head">
        <IconButton label="Back to the list" hint="What you wrote stays with the branch." command="pull.close" onClick={() => patchHosted(path, { newPull: null })}><ArrowLeft size={16} /></IconButton>
        <div className="pull-heading">
          <h1>New pull request <ProjectPicker host={host} projects={projects} /></h1>
          <div className="pull-meta branch-picks">
            <span className="muted">From</span>
            <BranchSelect label="Branch with the changes" value={ref} groups={headGroups} onChange={onHead} />
            <span className="muted">into</span>
            <BranchSelect label="Branch to merge into" value={base?.full ?? ''} groups={baseGroups} onChange={onBase} />
          </div>
        </div>
        <RefreshButton />
        <button
          type="button"
          className="button is-primary"
          disabled={!canCreate}
          {...tip(head?.push ? 'Push and create' : 'Create pull request', { text: verdict.tone !== 'is-good' ? verdict.text : title.trim() ? undefined : 'It needs a title first.' })}
          onClick={() => void create()}
        >
          <GitPullRequestCreate size={14} /> {busy ? (pushing ? 'Pushing' : 'Creating') : head?.push ? 'Push and create' : 'Create pull request'}
        </button>
      </header>
      <Tabs tab={tab} onTab={(next) => go({ tab: next })} first="Description" size={size} />
      {!form ? (
        problem ? <Problem error={problem} /> : <div className="empty" role="status">Asking GitHub about {target.slug}</div>
      ) : tab === 'overview' ? (
        <div className="scroll pull-overview">
          <div className="pull-columns">
            <div className="new-pull" onKeyDown={onKeyDown}>
              <input ref={input} value={title} aria-label="Title" placeholder={suggested.title || 'Title'} disabled={busy} onChange={(event) => onDraft({ title: event.target.value })} />
              <textarea value={body} aria-label="Description" placeholder="What does it change, and why?" disabled={busy} onChange={(event) => onDraft({ body: event.target.value })} />
              <span className="field-note">Markdown · {formatKey('mod+enter')} to create</span>
            </div>
            <Options
              host={host} projects={projects} form={form} head={head} verdict={verdict} existing={existing}
              draft={draft} template={template} onDraft={onDraft} onTemplate={(name) => void onTemplate(name)}
            />
          </div>
        </div>
      ) : !changes || changes.total === 0 ? (
        <Empty title={verdict.title}><p>{verdict.text}</p></Empty>
      ) : tab === 'files' ? (
        <NewFiles host={host} changes={changes} place={place} />
      ) : (
        <div className="scroll pull-commits">
          <CommitList commits={changes.commits} total={changes.total} onOpen={(commit) => go({ tab: 'files', commit, file: null })} />
        </div>
      )}
    </div>
  )
}
