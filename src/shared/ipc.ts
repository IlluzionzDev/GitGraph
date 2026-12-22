import type {
  ActivityEntry,
  AppInfo,
  BlameLine,
  CommitDetails,
  ConflictContent,
  DiffOptions,
  DiffPayload,
  DiffSource,
  FileChange,
  FileHistoryEntry,
  GitErrorInfo,
  GitIdentity,
  LogQuery,
  MergeMode,
  PullMode,
  RebaseCandidate,
  RebaseStep,
  ReflogEntry,
  RepoSnapshot,
  ResetMode,
  Settings,
  WorkingStatus
} from './types'

export type Resolution =
  | { kind: 'content'; text: string }
  | { kind: 'side'; side: 'ours' | 'theirs' }
  /** Accept the file exactly as it is on disk. */
  | { kind: 'as-is' }

export interface CommitInput {
  message: string
  amend: boolean
  noVerify: boolean
}

export interface StashInput {
  message: string
  untracked: boolean
  keepIndex: boolean
  paths?: string[]
}

export interface PushInput {
  branch: string
  force?: boolean
  /** Publishes to this remote branch and tracks it. */
  publish?: { remote: string; name: string }
}

/** Calls on one open repository. */
export interface RepoApi {
  snapshot(query: LogQuery, knownKey: string | null): Promise<RepoSnapshot>
  status(): Promise<WorkingStatus>
  commitDetails(sha: string): Promise<CommitDetails>
  rangeFiles(from: string, to: string): Promise<FileChange[]>
  diff(source: DiffSource, options: DiffOptions): Promise<DiffPayload>
  blame(path: string, rev: string | null): Promise<BlameLine[]>
  fileHistory(path: string, rev: string | null): Promise<FileHistoryEntry[]>
  reflog(): Promise<ReflogEntry[]>
  search(query: string): Promise<string[]>
  conflict(path: string): Promise<ConflictContent>
  rebaseCandidates(base: string): Promise<{ commits: RebaseCandidate[]; merges: number }>
  headMessage(): Promise<string>
  identity(): Promise<GitIdentity>
  setIdentity(identity: GitIdentity, scope: 'global' | 'local'): Promise<void>

  stage(paths: string[]): Promise<void>
  stageAll(): Promise<void>
  unstage(paths: string[]): Promise<void>
  unstageAll(): Promise<void>
  applyPatch(patch: string, target: 'stage' | 'unstage' | 'discard', path: string): Promise<void>
  discard(tracked: string[], untracked: string[]): Promise<void>
  ignore(pattern: string): Promise<void>
  restoreFile(sha: string, path: string): Promise<void>
  commit(input: CommitInput): Promise<void>

  checkout(branch: string, changes: 'keep' | 'stash'): Promise<void>
  checkoutRemote(remoteBranch: string, localName: string, changes: 'keep' | 'stash'): Promise<void>
  checkoutCommit(sha: string, changes: 'keep' | 'stash'): Promise<void>
  createBranch(name: string, start: string, checkout: boolean): Promise<void>
  renameBranch(from: string, to: string): Promise<void>
  deleteBranch(name: string, force: boolean): Promise<void>
  deleteRemoteBranch(remote: string, name: string): Promise<void>
  setUpstream(branch: string, upstream: string | null): Promise<void>
  merge(source: string, target: string, mode: MergeMode): Promise<void>
  fastForward(branch: string, to: string): Promise<void>
  rebase(onto: string, branch: string): Promise<void>
  rebaseInteractive(base: string, steps: RebaseStep[]): Promise<void>
  cherryPick(shas: string[], commit: boolean): Promise<void>
  revert(sha: string): Promise<void>
  reset(sha: string, mode: ResetMode): Promise<void>
  continueOperation(message: string | null): Promise<void>
  skipOperation(): Promise<void>
  abortOperation(): Promise<void>
  resolve(path: string, resolution: Resolution): Promise<void>

  createTag(name: string, sha: string, message: string): Promise<void>
  deleteTag(name: string): Promise<void>
  pushTag(remote: string, name: string): Promise<void>
  deleteRemoteTag(remote: string, name: string): Promise<void>

  stashPush(input: StashInput): Promise<void>
  stashApply(sha: string, drop: boolean): Promise<void>
  stashDrop(sha: string): Promise<void>

  fetch(remote: string | null): Promise<void>
  /** Fetches every remote without asking for passwords or holding up other calls. Never fails. */
  fetchInBackground(): Promise<void>
  pull(mode: PullMode): Promise<void>
  push(input: PushInput): Promise<void>
  addRemote(name: string, url: string): Promise<void>
  editRemote(name: string, newName: string, url: string): Promise<void>
  removeRemote(name: string): Promise<void>

  addWorktree(path: string, branch: string, create: boolean): Promise<void>
  removeWorktree(path: string, force: boolean): Promise<void>
  updateSubmodule(path: string | null): Promise<void>

  patchText(sha: string): Promise<string>
  applyPatchFile(file: string): Promise<void>

  undo(): Promise<string>
  redo(): Promise<string>
}

/** Calls that are not tied to one repository. */
export interface AppApi {
  info(): Promise<AppInfo>
  settings(): Promise<Settings>
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  pickDirectory(title: string): Promise<string | null>
  pickFile(title: string): Promise<string | null>
  saveText(name: string, text: string): Promise<boolean>
  copyText(text: string): Promise<void>
  reveal(path: string): Promise<void>
  openInEditor(path: string): Promise<void>
  openWithSystem(path: string): Promise<void>
  openRepo(path: string): Promise<{ path: string; name: string }>
  closeRepo(path: string): Promise<void>
  initRepo(path: string): Promise<void>
  clone(url: string, directory: string): Promise<string>
  cancelClone(): Promise<void>
  activity(): Promise<ActivityEntry[]>
  answerPrompt(id: number, answer: string | null): Promise<void>
  terminalOpen(cwd: string, cols: number, rows: number): Promise<number>
  terminalWrite(id: number, data: string): Promise<void>
  terminalResize(id: number, cols: number, rows: number): Promise<void>
  terminalClose(id: number): Promise<void>
}

export interface AppEvents {
  'repo-changed': { path: string; kind: 'refs' | 'files' }
  progress: { path: string; text: string }
  activity: ActivityEntry
  prompt: { id: number; text: string; secret: boolean }
  'terminal-data': { id: number; data: string }
  'terminal-exit': { id: number }
  command: { id: string }
  'open-path': { path: string }
  focus: Record<string, never>
}

export type CallResult = { ok: true; value: unknown } | { ok: false; error: GitErrorInfo }

export interface Bridge {
  app(method: string, args: unknown[]): Promise<CallResult>
  repo(path: string, method: string, args: unknown[]): Promise<CallResult>
  on(listener: (name: string, payload: unknown) => void): () => void
  pathForFile(file: File): string
}

type MethodList<T> = Record<keyof T, true>

const repoMethods: MethodList<RepoApi> = {
  snapshot: true, status: true, commitDetails: true, rangeFiles: true, diff: true, blame: true,
  fileHistory: true, reflog: true, search: true, conflict: true, rebaseCandidates: true,
  headMessage: true, identity: true, setIdentity: true, stage: true, stageAll: true, unstage: true,
  unstageAll: true, applyPatch: true, discard: true, ignore: true, restoreFile: true, commit: true,
  checkout: true, checkoutRemote: true, checkoutCommit: true, createBranch: true, renameBranch: true,
  deleteBranch: true, deleteRemoteBranch: true, setUpstream: true, merge: true, fastForward: true,
  rebase: true, rebaseInteractive: true, cherryPick: true, revert: true, reset: true,
  continueOperation: true, skipOperation: true, abortOperation: true, resolve: true, createTag: true,
  deleteTag: true, pushTag: true, deleteRemoteTag: true, stashPush: true, stashApply: true,
  stashDrop: true, fetch: true, fetchInBackground: true, pull: true, push: true, addRemote: true, editRemote: true,
  removeRemote: true, addWorktree: true, removeWorktree: true, updateSubmodule: true,
  patchText: true, applyPatchFile: true, undo: true, redo: true
}

const appMethods: MethodList<AppApi> = {
  info: true, settings: true, saveSettings: true, pickDirectory: true, pickFile: true, saveText: true,
  copyText: true, reveal: true, openInEditor: true, openWithSystem: true, openRepo: true,
  closeRepo: true, initRepo: true, clone: true, cancelClone: true, activity: true, answerPrompt: true,
  terminalOpen: true, terminalWrite: true, terminalResize: true, terminalClose: true
}

/** The only methods the main process will run for the renderer. */
export const REPO_METHODS: ReadonlySet<string> = new Set(Object.keys(repoMethods))
export const APP_METHODS: ReadonlySet<string> = new Set(Object.keys(appMethods))
