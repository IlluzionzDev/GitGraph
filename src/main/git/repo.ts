import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { CommitInput, PushInput, RepoApi, Resolution, StashInput } from '../../shared/ipc'
import type {
  DiffOptions,
  DiffSource,
  GitErrorCode,
  GitIdentity,
  LogQuery,
  MergeMode,
  PullMode,
  RebaseStep,
  RepoSnapshot,
  ResetMode
} from '../../shared/types'
import { GitError, runGit, safeRef, type RunOptions, type RunResult } from './exec'
import { Journal, type HeadMode, type RefState } from './journal'
import {
  inside,
  readBlame,
  readCommit,
  readConflict,
  readDiff,
  readFileHistory,
  readMeta,
  readRangeFiles,
  readRebaseCandidates,
  readReflog,
  readSnapshot,
  readStatus,
  searchCommits,
  type RepoPaths
} from './reads'

export interface RepoHost {
  /** Moves a file to the system trash. */
  trash(path: string): Promise<void>
  progress(text: string): void
}

/** Stops a background fetch whose connection died, so that later ones can run. */
const BACKGROUND_LIMIT = 5 * 60_000
/** How long the user's own network commands wait for a background fetch. */
const BACKGROUND_WAIT = 5_000
/** Turns off our password dialog and the windows of Git Credential Manager. */
const NO_PROMPTS = { GITGRAPH_ASKPASS_SOCKET: '', GCM_INTERACTIVE: 'never' }

const PATHS_FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul']

function gitError(message: string, code: GitErrorCode = 'unknown'): GitError {
  return new GitError({ message, stderr: '', command: '', code })
}

/** Quotes a path for the shell that git runs editors and `exec` lines with. */
const quote = (path: string): string => `'${path.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`

const short = (sha: string): string => (/^[0-9a-f]{40,64}$/.test(sha) ? sha.slice(0, 7) : sha)

export class Repo implements RepoApi {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly journal: Journal
  /** State from before a merge, rebase or pick that stopped on conflicts. */
  private pending: { label: string; before: RefState } | null = null
  private searchAbort: AbortController | null = null
  private background: Promise<void> | null = null

  constructor(
    readonly paths: RepoPaths,
    private readonly host: RepoHost
  ) {
    this.journal = new Journal(paths.root)
  }

  private get cwd(): string {
    return this.paths.root
  }

  private git(args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> {
    return runGit(args, { cwd: this.cwd, write: true, ...options })
  }

  private async remote(args: string[]): Promise<RunResult> {
    // When two fetches update the same branch at once, one of them fails.
    if (this.background) await Promise.race([this.background, sleep(BACKGROUND_WAIT, undefined, { ref: false })])
    return this.git(args, { onProgress: (line) => this.host.progress(line) })
  }

  /** Runs writes one after another. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => {})
    return run
  }

  private async operationInProgress(): Promise<boolean> {
    return (await readMeta(this.paths)).operation !== null
  }

  /** Runs a write and records how to undo it. */
  private track(label: string, mode: HeadMode, work: () => Promise<unknown>): Promise<void> {
    return this.enqueue(async () => {
      const before = await this.journal.capture()
      try {
        await work()
      } catch (error) {
        if (await this.operationInProgress()) this.pending = { label, before }
        else await this.record(label, before, mode)
        throw error
      }
      if (await this.operationInProgress()) this.pending = { label, before }
      else await this.record(label, before, mode)
    })
  }

  private async record(label: string, before: RefState, mode: HeadMode): Promise<void> {
    const after = await this.journal.capture()
    const same =
      before.branch === after.branch &&
      before.sha === after.sha &&
      before.refs.size === after.refs.size &&
      [...before.refs].every(([ref, sha]) => after.refs.get(ref) === sha)
    if (!same) this.journal.push(this.journal.refEntry(label, before, after, mode))
  }

  // ---- Reads -------------------------------------------------------------------------------------

  async snapshot(query: LogQuery, knownKey: string | null): Promise<RepoSnapshot> {
    const snapshot = await readSnapshot(this.paths, query, knownKey)
    return {
      ...snapshot,
      meta: { ...snapshot.meta, undo: this.journal.undoLabel, redo: this.journal.redoLabel }
    }
  }

  status = () => readStatus(this.cwd)
  commitDetails = (sha: string) => readCommit(this.cwd, sha)
  rangeFiles = (from: string, to: string) => readRangeFiles(this.cwd, from, to)
  diff = (source: DiffSource, options: DiffOptions) => readDiff(this.cwd, source, options)
  blame = (path: string, rev: string | null) => readBlame(this.cwd, path, rev)
  fileHistory = (path: string, rev: string | null) => readFileHistory(this.cwd, path, rev)
  reflog = () => readReflog(this.cwd)
  conflict = (path: string) => readConflict(this.cwd, path)
  rebaseCandidates = (base: string) => readRebaseCandidates(this.cwd, base)

  search(query: string): Promise<string[]> {
    this.searchAbort?.abort()
    this.searchAbort = new AbortController()
    return searchCommits(this.cwd, query, this.searchAbort.signal)
  }

  async headMessage(): Promise<string> {
    return (await runGit(['log', '-1', '--format=%B'], { cwd: this.cwd })).stdout.trim()
  }

  async identity(): Promise<GitIdentity> {
    const read = async (key: string): Promise<string> =>
      (await runGit(['config', '--get', key], { cwd: this.cwd, okCodes: [0, 1] })).stdout.trim()
    const [name, email] = await Promise.all([read('user.name'), read('user.email')])
    return { name, email }
  }

  setIdentity(identity: GitIdentity, scope: 'global' | 'local'): Promise<void> {
    return this.enqueue(async () => {
      await this.git(['config', `--${scope}`, 'user.name', identity.name])
      await this.git(['config', `--${scope}`, 'user.email', identity.email])
    })
  }

  // ---- Working tree ------------------------------------------------------------------------------

  private onPaths(args: string[], paths: string[]): Promise<RunResult> {
    return this.git([...args, ...PATHS_FROM_STDIN], { input: paths.join('\0') })
  }

  async stage(paths: string[]): Promise<void> {
    if (paths.length) await this.enqueue(() => this.onPaths(['add', '-A'], paths))
  }

  async stageAll(): Promise<void> {
    await this.enqueue(() => this.git(['add', '-A']))
  }

  async unstage(paths: string[]): Promise<void> {
    if (paths.length) await this.enqueue(() => this.onPaths(['reset', '-q'], paths))
  }

  async unstageAll(): Promise<void> {
    await this.enqueue(() => this.git(['reset', '-q']))
  }

  applyPatch(patch: string, target: 'stage' | 'unstage' | 'discard', path: string): Promise<void> {
    const flags = { stage: ['--cached'], unstage: ['--cached', '--reverse'], discard: ['--reverse'] }[target]
    const apply = (): Promise<unknown> =>
      this.git(['apply', '--whitespace=nowarn', ...flags, '-'], { input: patch })
    if (target !== 'discard') return this.enqueue(async () => void (await apply()))
    return this.withBackup(`Discard changes in ${path}`, [path], apply)
  }

  private withBackup(label: string, paths: string[], work: () => Promise<unknown>): Promise<void> {
    return this.enqueue(async () => {
      const before = await this.journal.backup(paths)
      await work()
      const after = await this.journal.backup(before.map((f) => f.path))
      if (before.length) this.journal.push(this.journal.fileEntry(label, before, after))
    })
  }

  async discard(tracked: string[], untracked: string[]): Promise<void> {
    if (tracked.length) {
      const label = tracked.length === 1 ? `Discard changes in ${tracked[0]}` : `Discard ${tracked.length} files`
      await this.withBackup(label, tracked, () => this.onPaths(['checkout', '-q'], tracked))
    }
    for (const path of untracked) await this.host.trash(inside(this.cwd, path))
  }

  ignore(pattern: string): Promise<void> {
    return this.enqueue(async () => {
      const file = join(this.cwd, '.gitignore')
      const current = await readFile(file, 'utf8').catch(() => '')
      const separator = current && !current.endsWith('\n') ? '\n' : ''
      await appendFile(file, `${separator}${pattern}\n`)
    })
  }

  restoreFile(sha: string, path: string): Promise<void> {
    return this.withBackup(`Restore ${path}`, [path], () => this.git(['checkout', safeRef(sha), '--', path]))
  }

  commit({ message, amend, noVerify }: CommitInput): Promise<void> {
    const args = ['commit', '-F', '-']
    if (amend) args.push('--amend')
    if (noVerify) args.push('--no-verify')
    const label = `${amend ? 'Amend' : 'Commit'} "${message.split('\n')[0]}"`
    return this.track(label, 'soft', async () => {
      // Git refuses to amend a commit that is already empty, even to change only its message.
      if (amend && (await this.git(['diff-tree', '--root', '--no-commit-id', '--name-only', 'HEAD'])).stdout.trim() === '') {
        args.push('--allow-empty')
      }
      await this.git(args, { input: message })
    })
  }

  // ---- Branches ----------------------------------------------------------------------------------

  private switchTo(label: string, args: string[], changes: 'keep' | 'stash'): Promise<void> {
    return this.track(label, 'keep', async () => {
      if (changes === 'keep') return void (await this.git(args))
      const message = `GitGraph: before ${label.toLowerCase()}`
      const { stdout } = await this.git(['stash', 'push', '-u', '-m', message])
      const stashed = !stdout.includes('No local changes')
      try {
        await this.git(args)
      } finally {
        if (stashed) await this.git(['stash', 'pop'])
      }
    })
  }

  checkout(branch: string, changes: 'keep' | 'stash'): Promise<void> {
    return this.switchTo(`Checkout ${branch}`, ['checkout', safeRef(branch), '--'], changes)
  }

  checkoutRemote(remoteBranch: string, localName: string, changes: 'keep' | 'stash'): Promise<void> {
    const args = ['checkout', '-b', safeRef(localName), '--track', safeRef(remoteBranch)]
    return this.switchTo(`Checkout ${localName}`, args, changes)
  }

  checkoutCommit(sha: string, changes: 'keep' | 'stash'): Promise<void> {
    return this.switchTo(`Checkout ${short(sha)}`, ['checkout', '--detach', safeRef(sha)], changes)
  }

  createBranch(name: string, start: string, checkout: boolean): Promise<void> {
    const args = checkout ? ['checkout', '--no-track', '-b'] : ['branch', '--no-track']
    return this.track(`Create branch ${name}`, 'keep', () => this.git([...args, safeRef(name), safeRef(start)]))
  }

  renameBranch(from: string, to: string): Promise<void> {
    return this.track(`Rename ${from} to ${to}`, 'keep', () =>
      this.git(['branch', '-m', safeRef(from), safeRef(to)])
    )
  }

  deleteBranch(name: string, force: boolean): Promise<void> {
    return this.track(`Delete branch ${name}`, 'keep', () =>
      this.git(['branch', force ? '-D' : '-d', safeRef(name)])
    )
  }

  async deleteRemoteBranch(remote: string, name: string): Promise<void> {
    await this.enqueue(() => this.remote(['push', '--progress', safeRef(remote), '--delete', `refs/heads/${name}`]))
  }

  async setUpstream(branch: string, upstream: string | null): Promise<void> {
    const flag = upstream ? `--set-upstream-to=${upstream}` : '--unset-upstream'
    await this.enqueue(() => this.git(['branch', flag, safeRef(branch)]))
  }

  private async ensureOn(branch: string): Promise<void> {
    const { stdout } = await runGit(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: this.cwd, okCodes: [0, 1] })
    if (branch !== 'HEAD' && stdout.trim() !== branch) await this.git(['checkout', safeRef(branch), '--'])
  }

  merge(source: string, target: string, mode: MergeMode): Promise<void> {
    const flags = mode === 'default' ? [] : [`--${mode}`]
    return this.track(`Merge ${short(source)}`, 'keep', async () => {
      await this.ensureOn(target)
      await this.git(['merge', '--no-edit', ...flags, safeRef(source)])
    })
  }

  fastForward(branch: string, to: string): Promise<void> {
    return this.track(`Fast-forward ${branch}`, 'keep', async () => {
      const head = await runGit(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: this.cwd, okCodes: [0, 1] })
      if (head.stdout.trim() === branch) await this.git(['merge', '--ff-only', safeRef(to)])
      else await this.git(['fetch', '.', `${safeRef(to)}:refs/heads/${branch}`])
    })
  }

  rebase(onto: string, branch: string): Promise<void> {
    return this.track(`Rebase onto ${short(onto)}`, 'keep', async () => {
      await this.ensureOn(branch)
      await this.git(['rebase', '--autostash', safeRef(onto)])
    })
  }

  rebaseInteractive(base: string, steps: RebaseStep[]): Promise<void> {
    return this.track('Interactive rebase', 'keep', async () => {
      const dir = join(this.paths.gitDir, 'gitgraph')
      await rm(dir, { recursive: true, force: true })
      await mkdir(dir, { recursive: true })

      const todo: string[] = []
      let files = 0
      let message: string | null = null
      // Messages are applied by amending after the commit is made, which needs no editor.
      const flush = async (): Promise<void> => {
        if (message === null) return
        const file = join(dir, `message-${files++}`)
        await writeFile(file, `${message.trim()}\n`)
        todo.push(`exec git commit --amend --no-verify -q -F ${quote(file)}`)
        message = null
      }
      let started = false
      for (const step of steps) {
        const sha = safeRef(step.sha)
        if (step.action === 'drop') {
          todo.push(`drop ${sha}`)
          continue
        }
        if (step.action === 'squash' || step.action === 'fixup') {
          if (!started) throw gitError('The first commit cannot be squashed. There is nothing before it.')
          todo.push(`fixup ${sha}`)
          if (step.action === 'squash') message = step.message ?? message
          continue
        }
        await flush()
        started = true
        todo.push(`${step.action === 'edit' ? 'edit' : 'pick'} ${sha}`)
        if (step.action === 'reword') message = step.message ?? null
      }
      await flush()

      const plan = join(dir, 'todo')
      await writeFile(plan, `${todo.join('\n')}\n`)
      await this.git(
        ['-c', 'rebase.missingCommitsCheck=ignore', 'rebase', '-i', '--autostash', '--no-autosquash', safeRef(base)],
        { env: { GIT_SEQUENCE_EDITOR: `cp ${quote(plan)}` } }
      )
    })
  }

  // ---- Commits -----------------------------------------------------------------------------------

  private async isMerge(sha: string): Promise<boolean> {
    const { stdout } = await runGit(['rev-list', '--parents', '-n', '1', safeRef(sha)], { cwd: this.cwd })
    return stdout.trim().split(' ').length > 2
  }

  cherryPick(shas: string[], commit: boolean): Promise<void> {
    const label = shas.length === 1 ? `Cherry-pick ${short(shas[0]!)}` : `Cherry-pick ${shas.length} commits`
    return this.track(label, 'keep', async () => {
      const merges = await Promise.all(shas.map((sha) => this.isMerge(sha)))
      await this.git([
        'cherry-pick',
        ...(commit ? [] : ['--no-commit']),
        ...(merges.includes(true) ? ['-m', '1'] : []),
        ...shas.map(safeRef)
      ])
    })
  }

  revert(sha: string): Promise<void> {
    return this.track(`Revert ${short(sha)}`, 'keep', async () => {
      await this.git(['revert', '--no-edit', ...((await this.isMerge(sha)) ? ['-m', '1'] : []), safeRef(sha)])
    })
  }

  reset(sha: string, mode: ResetMode): Promise<void> {
    if (mode !== 'hard') {
      return this.track(`Reset to ${short(sha)}`, mode, () => this.git(['reset', '-q', `--${mode}`, safeRef(sha)]))
    }
    return this.enqueue(async () => {
      const before = await this.journal.capture()
      // Keep uncommitted changes in a dangling commit so that undo can bring them back.
      const wip = (await this.git(['stash', 'create'])).stdout.trim()
      await this.git(['reset', '-q', '--hard', safeRef(sha)])
      const after = await this.journal.capture()
      const refs = this.journal.refEntry(`Hard reset to ${short(sha)}`, before, after, 'keep')
      this.journal.push({
        label: refs.label,
        undo: async () => {
          await refs.undo()
          if (wip) await this.git(['stash', 'apply', '--index', wip])
        },
        redo: async () => {
          if (wip) await this.git(['reset', '-q', '--hard'])
          await refs.redo()
        }
      })
    })
  }

  // ---- Operations in progress --------------------------------------------------------------------

  private async finishPending(work: () => Promise<unknown>): Promise<void> {
    await this.enqueue(async () => {
      try {
        await work()
      } finally {
        if (this.pending && !(await this.operationInProgress())) {
          const { label, before } = this.pending
          this.pending = null
          await this.record(label, before, 'keep')
        }
      }
    })
  }

  private async currentOperation(): Promise<'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am'> {
    const { operation } = await readMeta(this.paths)
    if (!operation) throw gitError('There is no operation in progress')
    return operation.kind
  }

  continueOperation(message: string | null): Promise<void> {
    return this.finishPending(async () => {
      const kind = await this.currentOperation()
      if (kind === 'merge') {
        await (message ? this.git(['commit', '-F', '-'], { input: message }) : this.git(['commit', '--no-edit']))
      } else await this.git([kind, '--continue'])
    })
  }

  skipOperation(): Promise<void> {
    return this.finishPending(async () => {
      const kind = await this.currentOperation()
      if (kind === 'merge') throw gitError('A merge cannot be skipped. Abort it instead.')
      await this.git([kind, '--skip'])
    })
  }

  async abortOperation(): Promise<void> {
    await this.enqueue(async () => {
      await this.git([await this.currentOperation(), '--abort'])
      this.pending = null
    })
  }

  async resolve(path: string, resolution: Resolution): Promise<void> {
    await this.enqueue(async () => {
      const full = inside(this.cwd, path)
      if (resolution.kind === 'content') await writeFile(full, resolution.text)
      if (resolution.kind === 'side') {
        const conflict = await readConflict(this.cwd, path)
        const exists = resolution.side === 'ours' ? conflict.hasOurs : conflict.hasTheirs
        if (!exists) return void (await this.git(['rm', '-q', '-f', '--', path]))
        await this.git(['checkout', `--${resolution.side}`, '--', path])
      }
      await this.git(['add', '-A', '--', path])
    })
  }

  // ---- Tags --------------------------------------------------------------------------------------

  createTag(name: string, sha: string, message: string): Promise<void> {
    return this.track(`Create tag ${name}`, 'keep', () =>
      message.trim()
        ? this.git(['tag', '-a', '-F', '-', safeRef(name), safeRef(sha)], { input: message })
        : this.git(['tag', safeRef(name), safeRef(sha)])
    )
  }

  deleteTag(name: string): Promise<void> {
    return this.track(`Delete tag ${name}`, 'keep', () => this.git(['tag', '-d', safeRef(name)]))
  }

  async pushTag(remote: string, name: string): Promise<void> {
    await this.enqueue(() => this.remote(['push', '--progress', safeRef(remote), `refs/tags/${name}`]))
  }

  async deleteRemoteTag(remote: string, name: string): Promise<void> {
    await this.enqueue(() => this.remote(['push', '--progress', safeRef(remote), '--delete', `refs/tags/${name}`]))
  }

  // ---- Stashes -----------------------------------------------------------------------------------

  private async stashList(): Promise<string[]> {
    const { stdout } = await runGit(['stash', 'list', '--format=%H'], { cwd: this.cwd })
    return stdout.split('\n').filter(Boolean)
  }

  /** Stash positions shift, so look the entry up by its commit each time. */
  private async stashRef(sha: string): Promise<string> {
    const index = (await this.stashList()).indexOf(sha)
    if (index === -1) throw gitError('That stash no longer exists')
    return `stash@{${index}}`
  }

  private async popStash(action: 'pop' | 'apply', sha: string): Promise<void> {
    const ref = await this.stashRef(sha)
    try {
      await this.git(['stash', action, '--index', ref])
    } catch (error) {
      // Staged changes can only be restored when they still apply cleanly to the index.
      if (!(error instanceof GitError) || !/without --index|conflicts in index/i.test(error.info.stderr)) throw error
      await this.git(['stash', action, ref])
    }
  }

  stashPush({ message, untracked, keepIndex, paths }: StashInput): Promise<void> {
    return this.enqueue(async () => {
      const args = ['stash', 'push']
      if (untracked) args.push('--include-untracked')
      if (keepIndex) args.push('--keep-index')
      if (message.trim()) args.push('-m', message.trim())
      if (paths?.length) args.push('--', ...paths)
      const before = await this.stashList()
      await this.git(args)
      const sha = (await this.stashList())[0]
      if (!sha || sha === before[0]) throw gitError('There are no changes to stash')
      let current = sha
      if (keepIndex) return
      this.journal.push({
        label: 'Stash changes',
        stash: () => current,
        undo: () => this.popStash('pop', current),
        redo: async () => {
          await this.git(args)
          current = (await this.stashList())[0] ?? current
        }
      })
    })
  }

  stashApply(sha: string, drop: boolean): Promise<void> {
    return this.enqueue(async () => {
      await this.popStash(drop ? 'pop' : 'apply', sha)
      if (drop) this.journal.forgetStash(sha)
    })
  }

  stashDrop(sha: string): Promise<void> {
    return this.enqueue(async () => {
      const { stdout } = await runGit(['stash', 'list', '--format=%H%x00%gs'], { cwd: this.cwd })
      const message = stdout.split('\n').find((line) => line.startsWith(sha))?.split('\0')[1] ?? 'Restored stash'
      const drop = async (): Promise<void> => void (await this.git(['stash', 'drop', await this.stashRef(sha)]))
      await drop()
      this.journal.push({
        label: 'Drop stash',
        undo: async () => void (await this.git(['stash', 'store', '-m', message, sha])),
        redo: drop
      })
    })
  }

  // ---- Remotes -----------------------------------------------------------------------------------

  async fetch(remote: string | null): Promise<void> {
    await this.enqueue(() => this.remote(['fetch', '--progress', '--prune', remote ? safeRef(remote) : '--all']))
  }

  async fetchInBackground(): Promise<void> {
    // This stays out of the queue, so a slow server does not hold up staging or committing.
    // FETCH_HEAD is left alone because the user may be using it in a terminal.
    this.background ??= this.git(['fetch', '--prune', '--no-write-fetch-head', '--all'], {
      env: NO_PROMPTS,
      signal: AbortSignal.timeout(BACKGROUND_LIMIT)
    })
      .then(() => {}, () => {})
      .finally(() => (this.background = null))
    await this.background
  }

  pull(mode: PullMode): Promise<void> {
    const flags = { 'ff-only': ['--ff-only'], merge: ['--no-rebase', '--no-edit'], rebase: ['--rebase', '--autostash'] }[
      mode
    ]
    return this.track('Pull', 'keep', () => this.remote(['pull', '--progress', ...flags]))
  }

  async push({ branch, force, publish }: PushInput): Promise<void> {
    await this.enqueue(async () => {
      // The lease alone only checks that the last fetch is current, which a background fetch makes
      // true. The second flag also checks that the fetched commits were taken into this branch.
      const flags = force ? ['--force-with-lease', '--force-if-includes'] : []
      if (publish) {
        const target = `refs/heads/${safeRef(branch)}:refs/heads/${safeRef(publish.name)}`
        await this.remote(['push', '--progress', ...flags, '-u', safeRef(publish.remote), target])
        return
      }
      const read = async (key: string): Promise<string> =>
        (await runGit(['config', '--get', `branch.${branch}.${key}`], { cwd: this.cwd, okCodes: [0, 1] })).stdout.trim()
      const [remote, merge] = await Promise.all([read('remote'), read('merge')])
      if (!remote || remote === '.' || !merge) throw gitError(`${branch} has no upstream branch`, 'no-upstream')
      await this.remote(['push', '--progress', ...flags, safeRef(remote), `refs/heads/${branch}:${merge}`])
    })
  }

  async addRemote(name: string, url: string): Promise<void> {
    await this.enqueue(() => this.git(['remote', 'add', safeRef(name), safeRef(url)]))
  }

  async editRemote(name: string, newName: string, url: string): Promise<void> {
    await this.enqueue(async () => {
      await this.git(['remote', 'set-url', safeRef(name), safeRef(url)])
      if (newName !== name) await this.git(['remote', 'rename', safeRef(name), safeRef(newName)])
    })
  }

  async removeRemote(name: string): Promise<void> {
    await this.enqueue(() => this.git(['remote', 'remove', safeRef(name)]))
  }

  // ---- Worktrees, submodules and patches ---------------------------------------------------------

  async addWorktree(path: string, branch: string, create: boolean): Promise<void> {
    const args = create ? ['-b', safeRef(branch), safeRef(path)] : [safeRef(path), safeRef(branch)]
    await this.enqueue(() => this.git(['worktree', 'add', ...args]))
  }

  async removeWorktree(path: string, force: boolean): Promise<void> {
    await this.enqueue(() => this.git(['worktree', 'remove', ...(force ? ['--force'] : []), safeRef(path)]))
  }

  async updateSubmodule(path: string | null): Promise<void> {
    await this.enqueue(() =>
      this.remote(['submodule', 'update', '--init', '--recursive', ...(path ? ['--', path] : [])])
    )
  }

  async patchText(sha: string): Promise<string> {
    return (await runGit(['format-patch', '-1', '--stdout', safeRef(sha)], { cwd: this.cwd })).stdout
  }

  async applyPatchFile(file: string): Promise<void> {
    const text = await readFile(file, 'utf8')
    const mailbox = /^From [0-9a-f]{40,64} /.test(text)
    await this.track('Apply patch', 'keep', () => this.git(mailbox ? ['am', '--3way', file] : ['apply', '--3way', file]))
  }

  undo(): Promise<string> {
    return this.enqueue(() => this.journal.undo())
  }

  redo(): Promise<string> {
    return this.enqueue(() => this.journal.redo())
  }
}
