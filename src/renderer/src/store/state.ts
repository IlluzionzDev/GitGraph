import { createContext, useContext, type ReactNode } from 'react'
import { create } from 'zustand'
import type { GraphLayout } from '../../../shared/graph'
import type { ConflictPick } from '../../../shared/conflict'
import type { History } from '../../../shared/history'
import type { PipelineQuery, PullQuery } from '../../../shared/provider'
import {
  DEFAULT_SETTINGS,
  type ActivityEntry,
  type AppInfo,
  type BranchTip,
  type DiffSource,
  type RebaseAction,
  type RebaseCandidate,
  type RepoMeta,
  type Settings,
  type Versions,
  type WorkingStatus
} from '../../../shared/types'
import type { MessageParts } from '../lib/format'

/** Stands for the working tree wherever a commit SHA is expected. */
export const WIP = 'WIP'

export type View =
  | { kind: 'graph' }
  | { kind: 'diff'; source: DiffSource }
  | { kind: 'blame'; path: string; rev: string | null }
  | { kind: 'history'; path: string; rev: string | null }
  | { kind: 'merge'; path: string }
  | { kind: 'rebase'; base: string; baseLabel: string }

export interface Draft extends MessageParts {
  /** The commit that this one will replace. */
  amend: string | null
  /** The message of that commit, if it was filled in here. */
  loaded: string | null
  noVerify: boolean
}

/** How far someone has got with the conflicts of one file. */
export interface MergeWork {
  /** The text it is about. When the file has other conflicts later on, this no longer applies. */
  merged: string
  picks: Record<number, ConflictPick[]>
  /** Conflicts where nothing is taken from either side. */
  neither: number[]
  /** The result, once it has been edited by hand. */
  manual: string | null
}

export interface PlanItem extends RebaseCandidate {
  action: RebaseAction
  edited: string | null
}

/** An interactive rebase that is being prepared. */
export interface RebasePlan {
  base: string
  tip: BranchTip
  merges: number
  /** Newest first, like the graph. */
  items: PlanItem[]
}

export interface Search {
  query: string
  running: boolean
  results: string[] | null
  matches: ReadonlySet<string>
  position: number
}

/** The parts of a repository, as they are listed at the side of the window. */
export type Section = 'code' | 'pulls' | 'pipelines'

export interface PullPlace {
  number: number
  tab: 'overview' | 'files' | 'commits'
  /** The file that is open under Files. */
  file: string | null
  /** The only commit whose changes are shown there. Null for all of them. */
  commit: string | null
  /** The conversation to scroll to. */
  thread: string | null
}

/** The pull request that is being written, and what of it is on screen. */
export interface NewPullPlace extends Pick<PullPlace, 'tab' | 'file' | 'commit'> {
  /** The full name of the branch with the changes. Empty when none is checked out. */
  head: string
}

/** What someone has filled in for a new pull request. Null where they left it as suggested. */
export interface PullDraft {
  base: string | null
  /** The remote to push the branch to. */
  to: string | null
  title: string | null
  body: string | null
  /** The name of the template. Empty for none. */
  template: string | null
  draft: boolean
  editable: boolean
}

/** What is open under Pull requests and Pipelines. */
export interface Hosted {
  /** The project that was chosen. Null for the most likely one. */
  slug: string | null
  pullQuery: PullQuery
  pull: PullPlace | null
  newPull: NewPullPlace | null
  /** Pull requests that were not opened yet, by the full name of their branch. */
  pullDrafts: Record<string, PullDraft>
  pipelineQuery: PipelineQuery
  pipeline: { id: number; job: number | null } | null
}

export interface RepoTab extends History {
  path: string
  name: string
  loading: boolean
  /** Why the repository could not be loaded at all. */
  error: string | null
  /** What `meta`, `status` and `commits` were read from. Null until everything has been read once. */
  versions: Versions | null
  meta: RepoMeta
  status: WorkingStatus
  /** Changes whenever the working tree is read again, so open diffs know to reload. */
  revision: number
  layout: GraphLayout
  hasMore: boolean
  hidden: string[]
  solo: string[]
  /** Selected commits, oldest click first. WIP selects the working tree. */
  selection: string[]
  view: View
  section: Section
  hosted: Hosted
  busy: string | null
  progress: string
  search: Search
  draft: Draft
  /** The message for the merge in progress, once it differs from the one git prepared. */
  message: MessageParts | null
  merges: Record<string, MergeWork>
  plan: RebasePlan | null
}

export const EMPTY_SEARCH: Search = { query: '', running: false, results: null, matches: new Set(), position: 0 }
export const EMPTY_DRAFT: Draft = { summary: '', body: '', amend: null, loaded: null, noVerify: false }

export const EMPTY_PULL_DRAFT: PullDraft = { base: null, to: null, title: null, body: null, template: null, draft: false, editable: true }

export const EMPTY_HOSTED: Hosted = {
  slug: null,
  pullQuery: { state: 'open', who: 'all', text: '' },
  pull: null,
  newPull: null,
  pullDrafts: {},
  pipelineQuery: { workflow: null, branch: null, state: 'all' },
  pipeline: null
}

export const EMPTY_REPO: RepoTab = {
  path: '',
  name: '',
  loading: true,
  error: null,
  versions: null,
  meta: {
    head: { sha: null, branch: null, detached: false },
    refs: [],
    stashes: [],
    remotes: [],
    worktrees: [],
    submodules: [],
    operation: null,
    undo: null,
    redo: null
  },
  status: { staged: [], unstaged: [], conflicts: [] },
  revision: 0,
  commits: [],
  rowOf: new Map(),
  layout: { laneCount: 1, rowAt: () => undefined },
  hasMore: false,
  hidden: [],
  solo: [],
  selection: [],
  view: { kind: 'graph' },
  section: 'code',
  hosted: EMPTY_HOSTED,
  busy: null,
  progress: '',
  search: EMPTY_SEARCH,
  draft: EMPTY_DRAFT,
  message: null,
  merges: {},
  plan: null
}

export interface Toast {
  id: number
  kind: 'success' | 'info' | 'warning' | 'error'
  title: string
  detail?: string
  action?: { label: string; run: () => void }
}

export type MenuItem =
  | 'separator'
  | { heading: string }
  | {
      label: string
      run?: () => void
      icon?: ReactNode
      keys?: string
      danger?: boolean
      disabled?: boolean
      /** Explains the item in a tooltip. */
      hint?: string | undefined
      submenu?: MenuItem[]
    }

export type FieldValue = string | boolean

export interface Field {
  name: string
  label: string
  type?: 'text' | 'textarea' | 'checkbox' | 'select' | 'directory'
  value?: FieldValue
  placeholder?: string
  hint?: string
  options?: { value: string; label: string }[]
  validate?: (value: string, all: Record<string, FieldValue>) => string | null
}

export interface DialogAction {
  id: string
  label: string
  kind?: 'primary' | 'danger' | 'plain'
}

export interface DialogSpec {
  title: string
  body?: ReactNode
  fields?: Field[]
  actions: DialogAction[]
}

export interface DialogResult {
  action: string
  values: Record<string, FieldValue>
}

export interface AppState {
  ready: boolean
  info: AppInfo | null
  settings: Settings
  tabs: string[]
  active: string | null
  repos: Record<string, RepoTab>
  toasts: Toast[]
  menu: { x: number; y: number; items: MenuItem[] } | null
  dialog: { id: number; spec: DialogSpec; resolve: (result: DialogResult | null) => void } | null
  overlay: 'palette' | 'settings' | 'shortcuts' | 'reflog' | null
  prompts: { id: number; text: string; secret: boolean }[]
  clone: { text: string } | null
  activity: ActivityEntry[]
  sidebar: boolean
  details: boolean
  bottom: 'terminal' | 'activity' | null
}

export const useApp = create<AppState>()(() => ({
  ready: false,
  info: null,
  settings: DEFAULT_SETTINGS,
  tabs: [],
  active: null,
  repos: {},
  toasts: [],
  menu: null,
  dialog: null,
  overlay: null,
  prompts: [],
  clone: null,
  activity: [],
  sidebar: true,
  details: true,
  bottom: null
}))

export const getApp = useApp.getState
export const setApp = useApp.setState

export const RepoContext = createContext('')
export const useRepoPath = (): string => useContext(RepoContext)

/** Reads from the repository shown in this part of the UI. */
export function useRepo<T>(selector: (repo: RepoTab) => T): T {
  const path = useRepoPath()
  return useApp((state) => selector(state.repos[path] ?? EMPTY_REPO))
}

export function getRepo(path: string): RepoTab | null {
  return getApp().repos[path] ?? null
}

export function patchRepo(path: string, patch: Partial<RepoTab> | ((repo: RepoTab) => Partial<RepoTab>)): void {
  setApp((state) => {
    const repo = state.repos[path]
    if (!repo) return state
    const changes = typeof patch === 'function' ? patch(repo) : patch
    return { repos: { ...state.repos, [path]: { ...repo, ...changes } } }
  })
}

export const isDirty = ({ status }: Pick<RepoTab, 'status'>): boolean =>
  status.staged.length + status.unstaged.length + status.conflicts.length > 0

/** Whether the working tree has its own row at the top of the graph. */
export const hasWipRow = (repo: Pick<RepoTab, 'status' | 'meta'>): boolean =>
  isDirty(repo) || repo.meta.operation !== null

/** The diff to open for a file in the working tree. */
export function workingSource(file: { path: string; oldPath?: string; status: string }, kind: 'staged' | 'unstaged') {
  return kind === 'staged'
    ? ({ kind, path: file.path, ...(file.oldPath && { oldPath: file.oldPath }) } as const)
    : ({ kind, path: file.path, untracked: file.status === '?' } as const)
}
