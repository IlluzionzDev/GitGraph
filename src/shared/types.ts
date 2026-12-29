export interface Commit {
  sha: string
  parents: string[]
  author: string
  email: string
  authorDate: number
  committer: string
  commitDate: number
  subject: string
  /** Set when this commit is a stash entry. */
  stash?: true
}

export type RefKind = 'local' | 'remote' | 'tag'

export interface RefInfo {
  /** Full name, e.g. refs/heads/main */
  full: string
  /** Display name, e.g. main or origin/main */
  name: string
  kind: RefKind
  /** Commit the ref points at (annotated tags are peeled). */
  sha: string
  remote?: string
  upstream?: string
  upstreamGone?: boolean
  ahead: number
  behind: number
  date: number
  /** Path of the worktree that has this branch checked out, if any. */
  worktree?: string
}

export interface StashInfo {
  index: number
  sha: string
  parent: string
  message: string
  date: number
}

export interface RemoteInfo {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface WorktreeInfo {
  path: string
  sha: string
  branch?: string
  isMain: boolean
  isCurrent: boolean
  locked: boolean
  prunable: boolean
}

export interface SubmoduleInfo {
  path: string
  sha: string
  state: 'ok' | 'uninitialized' | 'modified' | 'conflict'
}

export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | '?'

export interface FileChange {
  path: string
  oldPath?: string
  status: FileStatus
  additions?: number
  deletions?: number
  binary?: boolean
  submodule?: boolean
  /** Commit holding this file when it is an untracked file saved in a stash. */
  stashTree?: string
}

export type ConflictCode = 'UU' | 'AA' | 'DD' | 'AU' | 'UA' | 'DU' | 'UD'

export interface ConflictFile {
  path: string
  code: ConflictCode
}

export interface WorkingStatus {
  staged: FileChange[]
  unstaged: FileChange[]
  conflicts: ConflictFile[]
}

export type OperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am'

export interface OperationState {
  kind: OperationKind
  step?: number
  total?: number
  /** Label for the side called "ours" by git. */
  ours: string
  /** Label for the side called "theirs" by git. */
  theirs: string
  message?: string
}

export interface HeadInfo {
  sha: string | null
  branch: string | null
  detached: boolean
}

export interface RepoMeta {
  head: HeadInfo
  refs: RefInfo[]
  stashes: StashInfo[]
  remotes: RemoteInfo[]
  worktrees: WorktreeInfo[]
  submodules: SubmoduleInfo[]
  operation: OperationState | null
  undo: UndoStep | null
  redo: UndoStep | null
}

export interface LogQuery {
  /** How many commits to read when the history has to be read from the start. */
  limit: number
  hidden: string[]
  solo: string[]
}

/** What the graph shows when a repository opens. */
export const FIRST_PAGE: LogQuery = { limit: 3000, hidden: [], solo: [] }

/** Identifies the content of each part of a snapshot. A part that has not changed keeps its version. */
export interface Versions {
  meta: number
  status: number
  log: string
}

export interface CommitPage {
  commits: Commit[]
  hasMore: boolean
}

/** Parts that are the same as in the version the caller already has are left out. */
export interface RepoSnapshot {
  versions: Versions
  meta?: RepoMeta
  status?: WorkingStatus
  history?: /** Commits that only new branches lead to. Merge them with `updateHistory`. */
    | { kind: 'add'; commits: Commit[] }
    /** The start of the history. Replaces everything loaded before. */
    | ({ kind: 'replace' } & CommitPage)
}

export interface StatusUpdate {
  version: number
  /** Left out when it has not changed. */
  status?: WorkingStatus
}

export interface CommitDetails extends Commit {
  committerEmail: string
  body: string
  files: FileChange[]
}

export type DiffSource =
  | { kind: 'unstaged'; path: string; untracked?: boolean }
  | { kind: 'staged'; path: string; oldPath?: string }
  | { kind: 'commit'; sha: string; parent: string | null; path: string; oldPath?: string }
  | { kind: 'range'; from: string; to: string; path: string; oldPath?: string }

export interface DiffOptions {
  ignoreWhitespace: boolean
  fullFile: boolean
  /** Load the diff even when it is very large. */
  force?: boolean
}

export interface DiffPayload {
  patch: string
  oldText: string | null
  newText: string | null
  binary: boolean
  tooLarge: boolean
  image?: { before: string | null; after: string | null }
}

export interface BlameLine {
  sha: string
  author: string
  date: number
  summary: string
  line: number
  text: string
}

export interface FileHistoryEntry {
  commit: Commit
  path: string
  oldPath?: string
  status: FileStatus
}

export interface ReflogEntry {
  sha: string
  selector: string
  message: string
  date: number
}

/** A step that undo or redo can take. */
export interface UndoStep {
  id: number
  label: string
}

export interface UndoResult {
  label: string
  /** Says what the user has to know when not everything could be put back. */
  note?: string
}

export interface ConflictContent {
  path: string
  code: ConflictCode
  /** Only text can be merged line by line. `encoding` stands for text that is not UTF-8. */
  kind: 'text' | 'binary' | 'encoding' | 'submodule' | 'link'
  /** Merge result with conflict markers, using CONFLICT_MARKER_SIZE characters. */
  merged: string
  hasOurs: boolean
  hasTheirs: boolean
}

/** The commits that a rebase would replay, and the branch they were read from. */
export interface RebaseCandidates {
  /** Oldest first. */
  commits: RebaseCandidate[]
  /** How many merge commits would be left out. */
  merges: number
  tip: BranchTip
}

/** Where a branch was when something was planned for it. */
export interface BranchTip {
  branch: string | null
  sha: string
}

export type RebaseAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop'

export interface RebaseStep {
  sha: string
  action: RebaseAction
  message?: string
}

export interface RebaseCandidate {
  sha: string
  subject: string
  message: string
  author: string
  date: number
}

export type PullMode = 'ff-only' | 'merge' | 'rebase'
export type ResetMode = 'soft' | 'mixed' | 'hard'
export type MergeMode = 'default' | 'no-ff' | 'ff-only' | 'squash'
export type ThemeName = 'dark' | 'light' | 'system'

export interface GraphColumns {
  author: boolean
  date: boolean
  sha: boolean
}

export interface Settings {
  theme: ThemeName
  recent: { path: string; name: string; openedAt: number }[]
  openTabs: string[]
  activeTab: string | null
  cloneDirectory: string
  /** Minutes between background fetches. 0 turns them off. */
  autoFetchMinutes: number
  pullMode: PullMode
  relativeDates: boolean
  graphColumns: GraphColumns
  diffSplit: boolean
  diffFontSize: number
  tabSize: number
  fileTree: boolean
  /** Command used by "Open in editor"; the path is appended as its last argument. */
  editorCommand: string
  sidebarWidth: number
  detailWidth: number
  refColumnWidth: number
  graphColumnWidth: number
  terminalHeight: number
  /** Of the list of pipelines, and of the files of a pull request. */
  pipelineListWidth: number
  pullFilesWidth: number
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  recent: [],
  openTabs: [],
  activeTab: null,
  cloneDirectory: '',
  autoFetchMinutes: 1,
  pullMode: 'ff-only',
  relativeDates: true,
  graphColumns: { author: true, date: true, sha: true },
  diffSplit: false,
  diffFontSize: 12,
  tabSize: 4,
  fileTree: false,
  editorCommand: 'code',
  sidebarWidth: 240,
  detailWidth: 360,
  refColumnWidth: 170,
  graphColumnWidth: 150,
  terminalHeight: 240,
  pipelineListWidth: 400,
  pullFilesWidth: 290
}

export interface GitIdentity {
  name: string
  email: string
}

export interface GitErrorInfo {
  message: string
  stderr: string
  command: string
  code: GitErrorCode
}

export type GitErrorCode =
  | 'conflict'
  | 'conflict-markers'
  | 'non-fast-forward'
  | 'no-upstream'
  /** The branch follows a remote one with another name, and nobody said that it may be pushed there. */
  | 'other-name'
  | 'not-merged'
  | 'dirty-worktree'
  | 'auth'
  | 'identity'
  | 'locked'
  | 'not-a-repo'
  | 'cancelled'
  | 'git-missing'
  | 'signed-out'
  | 'offline'
  | 'rate-limited'
  | 'unknown'

export interface ActivityEntry {
  id: number
  repo: string
  command: string
  startedAt: number
  durationMs: number
  exitCode: number
  output: string
}

export interface AppInfo {
  version: string
  /** Null when git is not installed. */
  gitVersion: string | null
  platform: 'darwin' | 'win32' | 'linux'
  home: string
}

export const CONFLICT_MARKER_SIZE = 24
