import { createContext, useContext, type ReactNode } from 'react'
import { create } from 'zustand'
import type { GraphLayout } from '../../../shared/graph'
import {
  DEFAULT_SETTINGS,
  type ActivityEntry,
  type AppInfo,
  type Commit,
  type DiffSource,
  type RepoMeta,
  type Settings,
  type WorkingStatus
} from '../../../shared/types'

/** Stands for the working tree wherever a commit SHA is expected. */
export const WIP = 'WIP'

export type View =
  | { kind: 'graph' }
  | { kind: 'diff'; source: DiffSource }
  | { kind: 'blame'; path: string; rev: string | null }
  | { kind: 'history'; path: string; rev: string | null }
  | { kind: 'merge'; path: string }
  | { kind: 'rebase'; base: string; baseLabel: string }

export interface Draft {
  summary: string
  body: string
  amend: boolean
  noVerify: boolean
}

export interface Search {
  query: string
  running: boolean
  results: string[] | null
  matches: ReadonlySet<string>
  position: number
}

export interface RepoTab {
  path: string
  name: string
  loading: boolean
  error: string | null
  meta: RepoMeta
  status: WorkingStatus
  /** Changes whenever the working tree is read again, so open diffs know to reload. */
  revision: number
  logKey: string | null
  commits: Commit[]
  layout: GraphLayout
  rowOf: ReadonlyMap<string, number>
  hasMore: boolean
  limit: number
  hidden: string[]
  solo: string[]
  /** Selected commits, oldest click first. WIP selects the working tree. */
  selection: string[]
  view: View
  busy: string | null
  progress: string
  search: Search
  draft: Draft
}

export const EMPTY_SEARCH: Search = { query: '', running: false, results: null, matches: new Set(), position: 0 }
export const EMPTY_DRAFT: Draft = { summary: '', body: '', amend: false, noVerify: false }

export const EMPTY_REPO: RepoTab = {
  path: '',
  name: '',
  loading: true,
  error: null,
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
  logKey: null,
  commits: [],
  layout: { rows: [], laneCount: 1 },
  rowOf: new Map(),
  hasMore: false,
  limit: 3000,
  hidden: [],
  solo: [],
  selection: [],
  view: { kind: 'graph' },
  busy: null,
  progress: '',
  search: EMPTY_SEARCH,
  draft: EMPTY_DRAFT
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
