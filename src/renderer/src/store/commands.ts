import * as actions from './actions'
import { refreshHosted, patchHosted, showSection, writePull } from './hosting'
import { WIP, getApp, getRepo, isDirty, setApp, workingSource, type NewPullPlace, type PullPlace, type RepoTab, type Section } from './state'
import { goToCommit, moveSelection, setView, stepSearch } from './navigate'
import { refreshNow } from './refresh'
import { activateTab, closeTab } from './tabs'
import { updateSettings } from './ui'

export interface Command {
  id: string
  title: string
  group: 'Repository' | 'Branches' | 'Changes' | 'Navigate' | 'View' | 'App'
  keys?: string[]
  /** Hides the command, and frees its keys, when it does not apply. */
  when?: () => boolean
  run: () => void
  /** Left out of the palette because it only makes sense as a key. */
  keyOnly?: boolean
}

const active = (): RepoTab | null => getRepo(getApp().active ?? '')
const inRepo = (): boolean => active() !== null
/** Changes to files and commits are only made from where those can be seen. */
const inSection = (section: Section) => (): boolean => active()?.section === section
const inCode = inSection('code')
const viewing = (kind: RepoTab['view']['kind']) => (): boolean => inCode() && active()?.view.kind === kind
/** The commit box is out of sight while a rebase is prepared. */
const canCommit = (): boolean => inCode() && !viewing('rebase')()
/** The pull request on screen, which can be one that is still being written. */
const shownPull = (): PullPlace | NewPullPlace | null => {
  const repo = active()
  return repo?.section === 'pulls' ? (repo.hosted.pull ?? repo.hosted.newPull) : null
}
const inPull = (): boolean => shownPull() !== null
const inPullFiles = (): boolean => shownPull()?.tab === 'files'
const inDiff = (): boolean => viewing('diff')() || inPullFiles()
const focusSearch = (): void => {
  const input = document.querySelector<HTMLInputElement>('[data-search]')
  input?.focus()
  input?.select()
}
const showPullTab = (tab: 'overview' | 'files' | 'commits') =>
  withRepo((path) => patchHosted(path, ({ pull, newPull }) => (pull ? { pull: { ...pull, tab, thread: null } } : { newPull: newPull && { ...newPull, tab } })))
const withRepo = (work: (path: string, repo: RepoTab) => void) => () => {
  const repo = active()
  if (repo) work(repo.path, repo)
}

/** Files listed beside the open diff, used to step between them. */
type Stepper = (step: number) => void
let fileStepper: Stepper | null = null
export function registerFileStepper(stepper: Stepper): () => void {
  fileStepper = stepper
  return () => {
    if (fileStepper === stepper) fileStepper = null
  }
}

/** Actions offered by whichever diff is on screen. */
export interface DiffKeys {
  stepChange: (step: number) => void
  primary: () => void
  /** Marks a file of a pull request as viewed. */
  viewed: () => void
}
const diffKeys: Partial<DiffKeys> = {}
export function registerDiffKey<K extends keyof DiffKeys>(name: K, action: DiffKeys[K]): () => void {
  diffKeys[name] = action
  return () => {
    if (diffKeys[name] === action) delete diffKeys[name]
  }
}

const cycleTab = (step: number): void => {
  const { tabs, active: current } = getApp()
  if (tabs.length === 0) return
  const next = tabs[(tabs.indexOf(current ?? '') + step + tabs.length) % tabs.length]
  if (next) activateTab(next)
}

export const COMMANDS: Command[] = [
  // Repository
  { id: 'repo.open', title: 'Open repository…', group: 'Repository', keys: ['mod+o'], run: () => void actions.browseForRepo() },
  { id: 'repo.clone', title: 'Clone repository…', group: 'Repository', keys: ['mod+shift+o'], run: () => void actions.cloneRepo() },
  { id: 'repo.init', title: 'Initialise repository…', group: 'Repository', run: () => void actions.initRepo() },
  { id: 'repo.fetch', title: 'Fetch all remotes', group: 'Repository', keys: ['mod+l'], when: inRepo, run: withRepo((path) => void actions.fetchAll(path)) },
  { id: 'repo.pull', title: 'Pull', group: 'Repository', keys: ['mod+shift+l'], when: inRepo, run: withRepo((path) => void actions.pull(path)) },
  { id: 'repo.push', title: 'Push', group: 'Repository', keys: ['mod+shift+p'], when: inRepo, run: withRepo((path) => void actions.push(path)) },
  { id: 'repo.forcePush', title: 'Force push…', group: 'Repository', when: inRepo, run: withRepo((path) => void actions.push(path, undefined, { force: true })) },
  { id: 'repo.undo', title: 'Undo last git action', group: 'Repository', keys: ['mod+z'], when: () => inCode() && Boolean(active()?.meta.undo), run: withRepo((path) => void actions.undo(path)) },
  { id: 'repo.redo', title: 'Redo git action', group: 'Repository', keys: ['mod+shift+z'], when: () => inCode() && Boolean(active()?.meta.redo), run: withRepo((path) => void actions.redo(path)) },
  { id: 'repo.refresh', title: 'Refresh', group: 'Repository', keys: ['mod+r'], when: inRepo, run: withRepo((path) => { void refreshNow(path); void refreshHosted(path) }) },
  { id: 'repo.addRemote', title: 'Add remote…', group: 'Repository', when: inRepo, run: withRepo((path) => void actions.addRemote(path)) },
  { id: 'repo.applyPatch', title: 'Apply patch file…', group: 'Repository', when: inRepo, run: withRepo((path) => void actions.applyPatchFile(path)) },
  { id: 'repo.worktree', title: 'Add worktree…', group: 'Repository', when: inRepo, run: withRepo((path) => void actions.addWorktree(path)) },
  { id: 'repo.submodules', title: 'Update all submodules', group: 'Repository', when: () => (active()?.meta.submodules.length ?? 0) > 0, run: withRepo((path) => void actions.updateSubmodules(path)) },
  { id: 'repo.identity', title: 'Set name and email…', group: 'Repository', when: inRepo, run: withRepo((path) => void actions.askIdentity(path)) },

  // Branches
  { id: 'branch.create', title: 'Create branch…', group: 'Branches', keys: ['mod+b'], when: inRepo, run: withRepo((path) => void actions.createBranch(path)) },
  { id: 'tag.create', title: 'Create tag…', group: 'Branches', when: inRepo, run: withRepo((path) => void actions.createTag(path, 'HEAD')) },

  { id: 'pull.new', title: 'New pull request…', group: 'Branches', keys: ['mod+n'], when: () => (active()?.meta.remotes.length ?? 0) > 0, run: withRepo((path) => writePull(path)) },

  // Changes
  { id: 'changes.stageAll', title: 'Stage all changes', group: 'Changes', keys: ['mod+shift+s'], when: () => inCode() && (active()?.status.unstaged.length ?? 0) > 0, run: withRepo((path) => void actions.stageAll(path)) },
  { id: 'changes.unstageAll', title: 'Unstage all changes', group: 'Changes', keys: ['mod+shift+u'], when: () => inCode() && (active()?.status.staged.length ?? 0) > 0, run: withRepo((path) => void actions.unstageAll(path)) },
  { id: 'changes.discardAll', title: 'Discard all unstaged changes…', group: 'Changes', when: () => inCode() && (active()?.status.unstaged.length ?? 0) > 0, run: withRepo((path, repo) => void actions.discard(path, repo.status.unstaged)) },
  { id: 'commit.focus', title: 'Write commit message', group: 'Changes', keys: ['c', 'mod+shift+m'], when: canCommit, run: withRepo((path) => actions.focusCommitMessage(path)) },
  { id: 'commit.run', title: 'Commit staged changes', group: 'Changes', keys: ['mod+enter'], when: canCommit, run: withRepo((path) => void actions.commitStaged(path)) },
  { id: 'commit.all', title: 'Stage everything and commit', group: 'Changes', keys: ['mod+shift+enter'], when: canCommit, run: withRepo((path) => void actions.commitStaged(path, { stageAll: true })) },
  { id: 'commit.push', title: 'Commit and push', group: 'Changes', keys: ['mod+alt+enter'], when: canCommit, run: withRepo((path) => void actions.commitStaged(path, { push: true })) },
  { id: 'commit.amend', title: 'Amend last commit', group: 'Changes', when: () => Boolean(active()?.meta.head.sha), run: withRepo((path) => { actions.focusCommitMessage(path); void actions.setAmend(path, true) }) },
  { id: 'stash.push', title: 'Stash changes…', group: 'Changes', keys: ['mod+shift+h'], when: () => { const repo = active(); return repo !== null && isDirty(repo) }, run: withRepo((path) => void actions.stashPush(path)) },
  { id: 'stash.pop', title: 'Pop latest stash', group: 'Changes', when: () => (active()?.meta.stashes.length ?? 0) > 0, run: withRepo((path) => void actions.stashPop(path)) },
  { id: 'operation.continue', title: 'Continue merge, rebase or pick', group: 'Changes', when: () => Boolean(active()?.meta.operation), run: withRepo((path) => void actions.continueOperation(path)) },
  { id: 'operation.abort', title: 'Abort merge, rebase or pick…', group: 'Changes', when: () => Boolean(active()?.meta.operation), run: withRepo((path) => void actions.abortOperation(path)) },

  // Navigate
  { id: 'section.code', title: 'Show code', group: 'Navigate', keys: ['alt+1'], when: inRepo, run: withRepo((path) => showSection(path, 'code')) },
  { id: 'section.pulls', title: 'Show pull requests', group: 'Navigate', keys: ['alt+2'], when: inRepo, run: withRepo((path) => showSection(path, 'pulls')) },
  { id: 'section.pipelines', title: 'Show pipelines', group: 'Navigate', keys: ['alt+3'], when: inRepo, run: withRepo((path) => showSection(path, 'pipelines')) },
  { id: 'graph.search', title: 'Find commits', group: 'Navigate', keys: ['mod+f', '/'], when: inCode, run: focusSearch },
  { id: 'hosted.search', title: 'Find in this list', group: 'Navigate', keys: ['mod+f', '/'], when: () => inRepo() && !inCode(), keyOnly: true, run: focusSearch },
  { id: 'pull.close', title: 'Back to the pull requests', group: 'Navigate', keys: ['escape'], when: inPull, run: withRepo((path) => patchHosted(path, { pull: null, newPull: null })) },
  { id: 'pull.overview', title: 'Overview of the pull request', group: 'Navigate', keys: ['o'], when: inPull, run: showPullTab('overview') },
  { id: 'pull.files', title: 'Files of the pull request', group: 'Navigate', keys: ['f'], when: inPull, run: showPullTab('files') },
  { id: 'pull.commits', title: 'Commits of the pull request', group: 'Navigate', keys: ['c'], when: inPull, run: showPullTab('commits') },
  { id: 'pull.viewed', title: 'Mark the file as viewed and go on', group: 'Navigate', keys: ['m'], when: inPullFiles, keyOnly: true, run: () => diffKeys.viewed?.() },
  { id: 'graph.head', title: 'Go to the current commit', group: 'Navigate', keys: ['h'], when: () => inCode() && Boolean(active()?.meta.head.sha), run: withRepo((path, repo) => void goToCommit(path, repo.meta.head.sha!)) },
  { id: 'graph.wip', title: 'Go to uncommitted changes', group: 'Navigate', keys: ['w'], when: inCode, run: withRepo((path) => void goToCommit(path, WIP)) },
  { id: 'graph.up', title: 'Previous commit', group: 'Navigate', keys: ['arrowup', 'k'], when: viewing('graph'), keyOnly: true, run: withRepo((path) => moveSelection(path, -1)) },
  { id: 'graph.down', title: 'Next commit', group: 'Navigate', keys: ['arrowdown', 'j'], when: viewing('graph'), keyOnly: true, run: withRepo((path) => moveSelection(path, 1)) },
  { id: 'graph.pageUp', title: 'Up 20 commits', group: 'Navigate', keys: ['pageup'], when: viewing('graph'), keyOnly: true, run: withRepo((path) => moveSelection(path, -20)) },
  { id: 'graph.pageDown', title: 'Down 20 commits', group: 'Navigate', keys: ['pagedown'], when: viewing('graph'), keyOnly: true, run: withRepo((path) => moveSelection(path, 20)) },
  { id: 'graph.first', title: 'First row', group: 'Navigate', keys: ['home'], when: viewing('graph'), keyOnly: true, run: withRepo((path) => moveSelection(path, -Infinity)) },
  { id: 'graph.parent', title: 'Go to parent commit', group: 'Navigate', keys: ['p'], when: viewing('graph'), run: withRepo((path, repo) => { const sha = repo.selection.at(-1); const target = sha === WIP ? repo.meta.head.sha : repo.commits[repo.rowOf.get(sha ?? '') ?? -1]?.parents[0]; if (target) void goToCommit(path, target) }) },
  { id: 'graph.open', title: 'Open the first changed file', group: 'Navigate', keys: ['enter'], when: viewing('graph'), keyOnly: true, run: () => fileStepper?.(0) },
  { id: 'search.next', title: 'Next search result', group: 'Navigate', keys: ['mod+g', 'f3'], when: () => inCode() && (active()?.search.results?.length ?? 0) > 0, run: withRepo((path) => stepSearch(path, 1)) },
  { id: 'search.previous', title: 'Previous search result', group: 'Navigate', keys: ['mod+shift+g', 'shift+f3'], when: () => inCode() && (active()?.search.results?.length ?? 0) > 0, run: withRepo((path) => stepSearch(path, -1)) },
  { id: 'diff.close', title: 'Back to the graph', group: 'Navigate', keys: ['escape'], when: () => { const kind = active()?.view.kind; return inCode() && kind !== undefined && kind !== 'graph' && kind !== 'rebase' && kind !== 'merge' }, run: withRepo((path) => setView(path, { kind: 'graph' })) },
  { id: 'diff.nextFile', title: 'Next file', group: 'Navigate', keys: ['j', ']'], when: inDiff, keyOnly: true, run: () => fileStepper?.(1) },
  { id: 'diff.previousFile', title: 'Previous file', group: 'Navigate', keys: ['k', '['], when: inDiff, keyOnly: true, run: () => fileStepper?.(-1) },
  { id: 'diff.nextChange', title: 'Next change in file', group: 'Navigate', keys: ['n'], when: inDiff, keyOnly: true, run: () => diffKeys.stepChange?.(1) },
  { id: 'diff.previousChange', title: 'Previous change in file', group: 'Navigate', keys: ['shift+n'], when: inDiff, keyOnly: true, run: () => diffKeys.stepChange?.(-1) },
  { id: 'diff.stage', title: 'Stage or unstage the open file or selected lines', group: 'Changes', keys: ['s'], when: viewing('diff'), keyOnly: true, run: () => diffKeys.primary?.() },
  { id: 'tab.next', title: 'Next tab', group: 'Navigate', keys: ['ctrl+tab', 'mod+shift+]'], when: () => getApp().tabs.length > 1, keyOnly: true, run: () => cycleTab(1) },
  { id: 'tab.previous', title: 'Previous tab', group: 'Navigate', keys: ['ctrl+shift+tab', 'mod+shift+['], when: () => getApp().tabs.length > 1, keyOnly: true, run: () => cycleTab(-1) },
  ...Array.from({ length: 9 }, (_, i): Command => ({
    id: `tab.${i + 1}`,
    title: `Go to tab ${i + 1}`,
    group: 'Navigate',
    keys: [`mod+${i + 1}`],
    when: () => getApp().tabs.length > i,
    keyOnly: true,
    run: () => activateTab(getApp().tabs[i]!)
  })),

  // View
  { id: 'diff.split', title: 'Switch between unified and split diff', group: 'View', keys: ['v'], when: inDiff, run: () => updateSettings({ diffSplit: !getApp().settings.diffSplit }) },
  { id: 'view.sidebar', title: 'Toggle left panel', group: 'View', keys: ['mod+j'], when: inCode, run: () => setApp((s) => ({ sidebar: !s.sidebar })) },
  { id: 'view.details', title: 'Toggle right panel', group: 'View', keys: ['mod+k'], when: inCode, run: () => setApp((s) => ({ details: !s.details })) },
  { id: 'view.terminal', title: 'Toggle terminal', group: 'View', keys: ['ctrl+`', 'mod+`'], when: inRepo, run: () => setApp((s) => ({ bottom: s.bottom === 'terminal' ? null : 'terminal' })) },
  { id: 'view.activity', title: 'Toggle activity log', group: 'View', when: inRepo, run: () => setApp((s) => ({ bottom: s.bottom === 'activity' ? null : 'activity' })) },
  { id: 'view.reflog', title: 'Show reflog', group: 'View', when: inRepo, run: () => setApp({ overlay: 'reflog' }) },
  { id: 'view.fileTree', title: 'Switch between file list and tree', group: 'View', when: inRepo, run: () => updateSettings({ fileTree: !getApp().settings.fileTree }) },
  { id: 'view.theme', title: 'Switch between dark and light theme', group: 'View', run: () => updateSettings({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' }) },

  // App
  { id: 'app.palette', title: 'Command palette', group: 'App', keys: ['mod+p'], keyOnly: true, run: () => setApp((s) => ({ overlay: s.overlay === 'palette' ? null : 'palette' })) },
  { id: 'app.settings', title: 'Settings', group: 'App', keys: ['mod+,'], run: () => setApp({ overlay: 'settings' }) },
  { id: 'app.shortcuts', title: 'Keyboard shortcuts', group: 'App', keys: ['mod+/', '?'], run: () => setApp({ overlay: 'shortcuts' }) },
  { id: 'tab.new', title: 'New tab', group: 'App', keys: ['mod+t'], run: () => activateTab(null) },
  { id: 'tab.close', title: 'Close tab', group: 'App', keys: ['mod+w'], when: inRepo, run: withRepo((path) => closeTab(path)) }
]

const byId = new Map(COMMANDS.map((command) => [command.id, command]))

export function runCommand(id: string): void {
  const command = byId.get(id)
  if (command && (command.when?.() ?? true)) command.run()
}

export const commandKeys = (id: string): string | undefined => byId.get(id)?.keys?.[0]

export function findCommand(key: string): Command | undefined {
  return COMMANDS.find((command) => command.keys?.includes(key) && (command.when?.() ?? true))
}

/** Opens the diff of a staged or unstaged file. */
export function openWorkingFile(path: string, file: { path: string; oldPath?: string; status: string }, kind: 'staged' | 'unstaged'): void {
  setView(path, { kind: 'diff', source: workingSource(file, kind) })
}
