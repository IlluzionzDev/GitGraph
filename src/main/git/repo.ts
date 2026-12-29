import { isUtf8 } from 'node:buffer'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CommitInput, PushInput, RepoApi, Resolution, StashInput } from '../../shared/ipc'
import type { NewChanges, PullBranch, PullChanges, PullSource } from '../../shared/provider'
import {
  FIRST_PAGE,
  type BranchTip,
  type DiffOptions,
  type DiffSource,
  type GitIdentity,
  type LogQuery,
  type MergeMode,
  type OperationKind,
  type PullMode,
  type RebaseStep,
  type RepoSnapshot,
  type ResetMode,
  type UndoResult,
  type Versions
} from '../../shared/types'
import { readCommit, readDiff, readPatch, readRangeFiles, readSignature } from './changes'
import { conflictedPaths, readConflict, readSides } from './conflict'
import { GitError, gitError, runGit, safeRef, type RunResult } from './exec'
import { readBlame, readFileHistory, readHeadMessage, readLog, readRebaseCandidates, readReflog, searchCommits } from './history'
import { sameFiles, sameRefs, type FileBackup } from './journal'
import { inside, type RepoPaths } from './paths'
import { writeRebasePlan } from './rebase-plan'
import { KEEP_HASHES, cleanMessage, restoreComments, skipMessage } from './resume'
import { StateReader } from './state'
import { Writer } from './writer'

export interface RepoHost {
  /** Moves a file to the system trash. */
  trash(path: string): Promise<void>
  progress(text: string): void
}

/** Stops a background fetch whose connection died, so that later ones can run. */
const BACKGROUND_LIMIT = 5 * 60_000
/** Turns off our password dialog and the windows of Git Credential Manager. */
const NO_PROMPTS = { GITGRAPH_ASKPASS_SOCKET: '', GCM_INTERACTIVE: 'never' }

const HEADS = 'refs/heads/'
/** A `branch.*` setting with the remote branch of another name that a branch may be pushed to. */
const PUSHES_TO = 'gitgraph-pushes-to'

const PATHS_FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul']

function fail(message: string): never {
  throw gitError(message)
}

const SHA = /^[0-9a-f]{40,64}$/
/** The most commits that are listed for a new pull request. GitHub shows no more than this either. */
const NEW_COMMITS = 250

/** How a commit, branch or tag is called in the names of steps. */
const short = (ref: string): string =>
  SHA.test(ref) ? ref.slice(0, 7) : ref.replace(/^refs\/(heads|remotes|tags)\//, '')

/** What a hard reset would otherwise lose. */
interface Rescued {
  /** Uncommitted changes, as a commit that no branch leads to. Empty when there were none. */
  changes: string
  /** Files that git did not track, and that the reset replaced. */
  files: FileBackup[]
}

export class Repo extends Writer implements RepoApi {
  private searchAbort: AbortController | null = null
  private readonly state: StateReader
  /** The first snapshot, when it was started before the interface asked for it. */
  private prepared: Promise<RepoSnapshot> | null = null
  private asked = false

  constructor(
    paths: RepoPaths,
    private readonly host: RepoHost
  ) {
    super(paths, (text) => host.progress(text))
    this.state = new StateReader(paths, () => this.journal.next)
  }

  // ---- Reads -------------------------------------------------------------------------------------

  /** Starts reading what the interface asks for first, so that the answer is there sooner. */
  prepare(): void {
    if (this.asked) return
    this.prepared = this.state.read(FIRST_PAGE, null)
    this.prepared.catch(() => {})
  }

  snapshot(query: LogQuery, known: Versions | null): Promise<RepoSnapshot> {
    const { prepared } = this
    this.prepared = null
    this.asked = true
    if (prepared && !known && JSON.stringify(query) === JSON.stringify(FIRST_PAGE)) return prepared
    return this.state.read(query, known)
  }

  status = (known: number) => this.state.readStatus(known)
  commitsFrom = (ends: string[], limit: number) => this.state.readPage(ends, limit)
  commitDetails = (sha: string) => readCommit(this.cwd, sha, this.state.isStash)
  signature = (sha: string) => readSignature(this.cwd, sha)
  rangeFiles = (from: string, to: string) => readRangeFiles(this.cwd, from, to)
  diff = (source: DiffSource, options: DiffOptions) => readDiff(this.cwd, source, options)

  async pullChanges({ remote, baseSha, headSha }: PullSource): Promise<PullChanges> {
    await this.fetchCommits(remote, [baseSha, headSha])
    return this.changesSince(baseSha, headSha)
  }

  /** Compares with the place where the branches split. Work that was added to the target since is not part of the changes. */
  private async changesSince(base: string, head: string): Promise<PullChanges> {
    const from = await this.ask(['merge-base', safeRef(base), safeRef(head)], [0, 1])
    if (from) return { from, to: head, files: await readRangeFiles(this.cwd, from, head) }
    const partial = (await this.ask(['rev-parse', '--is-shallow-repository'])) === 'true'
    return fail(
      partial
        ? 'This repository only has part of the history, so the changes cannot be worked out. Run "git fetch --unshallow" first.'
        : 'These branches have no history in common'
    )
  }

  async newChanges(base: string, head: string): Promise<NewChanges> {
    if (![base, head].every((sha) => SHA.test(sha))) fail('These are not commits')
    const [changes, { commits, hasMore }, message] = await Promise.all([
      this.changesSince(base, head),
      readLog(this.cwd, { from: [head], without: [base], limit: NEW_COMMITS, stashes: [] }),
      this.ask(['log', '-1', '--format=%b', safeRef(head)])
    ])
    const total = hasMore ? Number(await this.ask(['rev-list', '--count', `${base}..${head}`])) : commits.length
    return {
      ...changes,
      commits: commits.map(({ sha, subject, author, authorDate }) => ({ sha, subject, author, avatar: null, at: authorDate, checks: null })),
      total,
      message
    }
  }

  /** Gets commits that no branch here leads to. Nothing that you can see in the repository changes. */
  private async fetchCommits(remote: string, shas: string[]): Promise<void> {
    if (!shas.every((sha) => SHA.test(sha))) fail('These are not commits')
    const found = await runGit(['cat-file', '--batch-check'], { cwd: this.cwd, input: `${shas.join('\n')}\n` })
    const missing = found.stdout.split('\n').flatMap((line) => (line.endsWith(' missing') ? [line.split(' ')[0]!] : []))
    if (!missing.length) return
    await this.remote(['fetch', '--progress', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', safeRef(remote), ...missing])
  }

  blame = (path: string, rev: string | null) => readBlame(this.cwd, path, rev)
  fileHistory = (path: string, rev: string | null) => readFileHistory(this.cwd, path, rev)
  reflog = () => readReflog(this.cwd)
  conflict = (path: string) => readConflict(this.cwd, path)
  rebaseCandidates = (base: string) => readRebaseCandidates(this.cwd, base)
  headMessage = () => readHeadMessage(this.cwd)
  
  async exportPatch(sha: string): Promise<Uint8Array> {
    if (await this.isMerge(sha)) fail('A merge has no patch of its own. Export the commits that were merged instead.')
    return readPatch(this.cwd, sha)
  }

  search(query: string): Promise<string[]> {
    this.searchAbort?.abort()
    this.searchAbort = new AbortController()
    return searchCommits(this.cwd, query, [...this.state.knownStashes], this.searchAbort.signal)
  }

  async identity(): Promise<GitIdentity> {
    const [name, email] = await Promise.all([this.config('user.name'), this.config('user.email')])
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

  /** Everything except files with conflicts. Staging one of those would mark it as resolved. */
  async stageAll(): Promise<void> {
    await this.enqueue(async () => {
      const conflicts = new Set(await conflictedPaths(this.cwd))
      if (conflicts.size === 0) return this.git(['add', '-A'])
      // Newer versions of git (2.55, not 2.39) also add files with conflicts that they were told to leave out.
      const lists = await Promise.all([
        runGit(['diff-files', '--name-only', '-z'], { cwd: this.cwd }),
        runGit(['ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '-z'], { cwd: this.cwd })
      ])
      const paths = lists.flatMap((list) => list.stdout.split('\0')).filter((path) => path && !conflicts.has(path))
      if (paths.length) await this.onPaths(['add', '-A'], paths)
    })
  }

  async unstage(paths: string[]): Promise<void> {
    if (paths.length) await this.enqueue(() => this.onPaths(['reset', '-q'], paths))
  }

  async unstageAll(): Promise<void> {
    await this.enqueue(async () => {
      const conflicts = await conflictedPaths(this.cwd)
      // Without paths, this would also end a merge that is in progress.
      const input = ['.', ...conflicts.map((path) => `:(exclude,literal)${path}`)].join('\0')
      await this.git(['reset', '-q', ...PATHS_FROM_STDIN], { input, globs: true })
    })
  }

  applyPatch(patch: string, target: 'stage' | 'unstage' | 'discard', path: string): Promise<void> {
    const flags = { stage: ['--cached'], unstage: ['--cached', '--reverse'], discard: ['--reverse'] }[target]
    const apply = async (): Promise<void> => {
      // This stands for bytes that could not be read as text. Writing it back would damage the file.
      if (patch.includes('\uFFFD') && !(await this.isText(path))) {
        fail('This file is not UTF-8 text, so it can only be staged or discarded as a whole.')
      }
      await this.git(['apply', '--whitespace=nowarn', ...flags, '-'], { input: patch })
    }
    if (target !== 'discard') return this.enqueue(apply)
    return this.withBackup(`Discard changes in ${path}`, [path], apply)
  }

  /** Whether both the staged and the current version of a file are UTF-8. */
  private async isText(path: string): Promise<boolean> {
    const [staged, current] = await Promise.all([
      runGit(['cat-file', 'blob', `:0:${path}`], { cwd: this.cwd, okCodes: [0, 128] }),
      readFile(inside(this.cwd, path)).catch(() => Buffer.alloc(0))
    ])
    return isUtf8(staged.buffer) && isUtf8(current)
  }

  /** Runs a change to files that are not committed, and records how to undo it. */
  private withBackup(label: string, paths: string[], work: () => Promise<unknown>): Promise<void> {
    return this.enqueue(async () => {
      const before = await this.journal.backup(paths)
      const folder = before.find((file) => file.kind === 'folder')
      if (folder) fail(`${folder.path} is a submodule. Open it in a tab to discard changes in it.`)
      try {
        await work()
      } finally {
        // Git can stop half way, so record whatever has changed.
        const after = await this.journal.backup(paths)
        if (!sameFiles(before, after)) this.journal.push(this.journal.fileEntry(label, before, after))
      }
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
    return this.withBackup(`Restore ${path}`, [path], () => this.git(['restore', `--source=${safeRef(sha)}`, '--worktree', '--', path]))
  }

  commit({ message, amend, noVerify }: CommitInput): Promise<void> {
    const args = ['commit', '-F', '-']
    if (amend) args.push('--amend')
    if (noVerify) args.push('--no-verify')
    const label = `${amend ? 'Amend' : 'Commit'} "${message.split('\n')[0]}"`
    return this.track(label, 'soft', async () => {
      if (amend && (await this.ask(['rev-parse', 'HEAD'])) !== amend) {
        fail('There is a newer commit than the one you started to amend. Nothing was changed.')
      }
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
      const [last] = await this.stashList()
      await this.git(['stash', 'push', '-u', '-m', message])
      const [stash] = await this.stashList()
      try {
        await this.git(args)
      } finally {
        if (stash && stash !== last) await this.popStash('pop', stash)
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

  async checkoutPull({ remote, ref, sha, branch }: PullBranch, changes: 'keep' | 'stash'): Promise<void> {
    await this.fetchCommits(remote, [sha])
    const name = safeRef(branch)
    if (await this.ask(['for-each-ref', '--format=%(refname)', `refs/heads/${name}`])) {
      await this.checkout(name, changes)
      // Commits of your own, or ones that were replaced since, are left for you to sort out.
      return this.track(`Fast-forward ${name}`, 'keep', () => this.git(['merge', '--ff-only', safeRef(sha)], { okCodes: [0, 1, 128] }))
    }
    await this.switchTo(`Checkout ${name}`, ['checkout', '--no-track', '-b', name, safeRef(sha)], changes)
    await this.enqueue(async () => {
      // There is no branch for it on the remote. With this, git knows where Pull gets new commits from.
      await this.git(['config', `branch.${name}.remote`, safeRef(remote)])
      await this.git(['config', `branch.${name}.merge`, safeRef(ref)])
    })
  }

  createBranch(name: string, start: string, checkout: boolean): Promise<void> {
    const args = checkout ? ['checkout', '--no-track', '-b'] : ['branch', '--no-track']
    return this.track(`Create branch ${name}`, 'keep', () => this.git([...args, safeRef(name), safeRef(start)]))
  }

  renameBranch(from: string, to: string): Promise<void> {
    return this.enqueue(async () => {
      const move = async (a: string, b: string): Promise<void> => {
        const taken = await this.ask(['for-each-ref', '--format=%(refname)', `refs/heads/${b}`])
        // On most Macs and on Windows, `Topic` and `topic` are the same file, which only force gets past.
        const force = a.toLowerCase() === b.toLowerCase() && taken !== `refs/heads/${b}`
        await this.git(['branch', force ? '-M' : '-m', safeRef(a), safeRef(b)])
      }
      await move(from, to)
      this.journal.push({ label: `Rename ${from} to ${to}`, undo: () => move(to, from), redo: () => move(from, to) })
    })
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

  /** Name of the branch that is checked out, or an empty string. */
  private async currentBranch(): Promise<string> {
    // The short name is a different one when a tag has the same name.
    return (await this.ask(['symbolic-ref', '-q', 'HEAD'], [0, 1])).replace('refs/heads/', '')
  }

  private async ensureOn(branch: string): Promise<void> {
    if (branch !== 'HEAD' && (await this.currentBranch()) !== branch) await this.git(['checkout', safeRef(branch), '--'])
  }

  /** Git prefers a tag over a branch with the same name. The interface gives tags their full name. */
  private async exact(name: string): Promise<string> {
    const found = await this.ask(['for-each-ref', '--format=%(refname)', `refs/heads/${name}`, `refs/tags/${name}`])
    return found.split('\n').length > 1 ? `refs/heads/${name}` : safeRef(name)
  }

  /** Git succeeds even when the changes it had put aside do not fit any more, and only mentions it. */
  private checkAutostash({ stdout, stderr }: RunResult): void {
    // The second wording is the one of newer versions.
    if (/autostash resulted in conflicts|applying them\s+resulted in conflicts|could not apply autostash/i.test(stdout + stderr)) {
      fail('That worked, but your uncommitted changes did not fit on top. They are in the stash list.')
    }
  }

  merge(source: string, target: string, mode: MergeMode): Promise<void> {
    const flags = mode === 'default' ? [] : [`--${mode}`]
    return this.track(`Merge ${short(source)}`, 'keep', async () => {
      await this.ensureOn(target)
      await this.git(['merge', '--no-edit', ...flags, await this.exact(source)])
    })
  }

  fastForward(branch: string, to: string): Promise<void> {
    return this.track(`Fast-forward ${branch}`, 'keep', async () => {
      if ((await this.currentBranch()) === branch) await this.git(['merge', '--ff-only', await this.exact(to)])
      else await this.git(['fetch', '.', `${await this.exact(to)}:refs/heads/${branch}`])
    })
  }

  rebase(onto: string, branch: string): Promise<void> {
    return this.track(`Rebase onto ${short(onto)}`, 'keep', async () => {
      await this.ensureOn(branch)
      this.checkAutostash(await this.git(['rebase', '--autostash', await this.exact(onto)]))
    })
  }

  rebaseInteractive(base: string, steps: RebaseStep[], tip: BranchTip): Promise<void> {
    return this.track('Interactive rebase', 'keep', async () => {
      // The messages of a rebase that is under way are in the same place.
      if (this.operation) fail(`Finish or abort the ${this.operation} first`)
      const [branch, sha] = await Promise.all([this.currentBranch(), this.ask(['rev-parse', 'HEAD'])])
      if (branch !== (tip.branch ?? '') || sha !== tip.sha) {
        fail(`${tip.branch ?? 'HEAD'} has changed since you planned this rebase. Nothing was changed.`)
      }
      const editor = await writeRebasePlan(join(this.paths.gitDir, 'gitgraph'), steps)
      this.checkAutostash(
        await this.git(
          ['-c', 'rebase.missingCommitsCheck=ignore', 'rebase', '-i', '--autostash', '--no-autosquash', safeRef(base)],
          { env: { GIT_SEQUENCE_EDITOR: editor } }
        )
      )
    })
  }

  // ---- Commits -----------------------------------------------------------------------------------

  private async isMerge(sha: string): Promise<boolean> {
    return (await this.ask(['rev-list', '--parents', '-n', '1', safeRef(sha)])).split(' ').length > 2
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
    const target = safeRef(sha)
    if (mode === 'soft') return this.track(`Reset to ${short(sha)}`, mode, () => this.git(['reset', '-q', '--soft', target]))
    return this.enqueue(() => (mode === 'mixed' ? this.mixedReset(target) : this.hardReset(target)))
  }

  private async mixedReset(target: string): Promise<void> {
    const before = await this.journal.capture()
    // Remember what was staged. This fails while there are conflicts, and then it is not needed.
    const staged = await this.ask(['write-tree']).catch(() => null)
    const wasClean = await this.nothingStaged()
    await this.git(['reset', '-q', '--mixed', target])
    const after = await this.journal.capture()
    if (sameRefs(before, after) && wasClean) return
    const refs = this.journal.refEntry(`Reset to ${short(target)}`, before, after, 'mixed')
    this.journal.push({
      ...refs,
      undo: async () => {
        const untouched = await this.nothingStaged()
        await refs.undo()
        if (staged && untouched) await this.git(['read-tree', staged])
      }
    })
  }

  private async nothingStaged(): Promise<boolean> {
    return (await runGit(['diff', '--cached', '--quiet'], { cwd: this.cwd, okCodes: [0, 1, 128, 129] })).code === 0
  }

  private async hardReset(target: string): Promise<void> {
    if ((await conflictedPaths(this.cwd)).length > 0) {
      fail(`Some files have conflicts. Resolve them first, or abort the ${this.operation ?? 'operation'}.`)
    }
    const label = `Hard reset to ${short(target)}`
    const before = await this.journal.capture()
    const reset = async (): Promise<Rescued> => {
      const files = (await this.journal.backup(await this.untrackedIn(target))).filter((file) => file.kind !== 'missing')
      const changes = (await this.git(['stash', 'create'])).stdout.trim()
      await this.git(['reset', '-q', '--hard', target])
      return { changes, files }
    }
    let rescued = await reset()
    const after = await this.journal.capture()
    if (sameRefs(before, after) && !rescued.changes && rescued.files.length === 0) return
    const refs = this.journal.refEntry(label, before, after, 'keep')
    this.journal.push({
      label,
      undo: async () => {
        await refs.undo()
        await this.journal.putBack(rescued.files)
        if (!rescued.changes) return
        try {
          await this.git(['stash', 'apply', '--index', rescued.changes])
        } catch {
          await this.git(['stash', 'store', '-m', `Changes from before: ${label}`, rescued.changes])
          return 'The changes it had removed do not fit on top of what you have changed since. They are in the stash list.'
        }
      },
      redo: async () => {
        await this.journal.expectHead(before)
        // There can be new changes since the undo.
        rescued = await reset()
      }
    })
  }

  /** Files that a commit has and HEAD does not. When they exist, git does not know about them. */
  private async untrackedIn(target: string): Promise<string[]> {
    const hasHead = (await this.ask(['rev-parse', '-q', '--verify', 'HEAD'], [0, 1])) !== ''
    const { stdout } = await runGit(
      hasHead
        ? ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', 'HEAD', target]
        : ['ls-tree', '-r', '--name-only', '-z', target],
      { cwd: this.cwd }
    )
    return stdout.split('\0').filter(Boolean)
  }

  // ---- Operations in progress --------------------------------------------------------------------

  private requireOperation(): OperationKind {
    return this.operation ?? fail('There is no operation in progress')
  }

  continueOperation(message: string | null): Promise<void> {
    return this.carryOn(async () => {
      const kind = this.requireOperation()
      const { gitDir } = this.paths
      if (kind === 'merge') {
        if (message) await this.git(['commit', '-F', '-'], { input: message })
        else await this.git(['commit', '--no-edit', '--cleanup=strip'])
        return
      }
      await cleanMessage(gitDir)
      try {
        this.checkAutostash(await this.git([...KEEP_HASHES, kind, '--continue']))
      } finally {
        await restoreComments(gitDir)
      }
    })
  }

  skipOperation(): Promise<void> {
    return this.carryOn(async () => {
      const kind = this.requireOperation()
      if (kind === 'merge') fail('A merge cannot be skipped. Abort it instead.')
      if (kind === 'rebase') await skipMessage(this.paths.gitDir)
      this.checkAutostash(await this.git([kind, '--skip']))
    })
  }

  abortOperation(): Promise<void> {
    return this.cancel(() => this.git([this.requireOperation(), '--abort']))
  }

  async resolve(path: string, resolution: Resolution): Promise<void> {
    await this.enqueue(async () => {
      if (resolution.kind === 'side') return this.takeSide(path, resolution.side)
      if (resolution.kind === 'as-is' && !resolution.withMarkers) {
        const text = await readFile(inside(this.cwd, path), 'latin1').catch(() => '')
        if (/^<{7} [\s\S]*^>{7} /m.test(text)) throw gitError(`${path} still has conflict markers`, 'conflict-markers')
      }
      if (resolution.kind === 'content') await writeFile(inside(this.cwd, path), resolution.text)
      await this.git(['add', '-A', '--', path])
    })
  }

  private async takeSide(path: string, name: 'ours' | 'theirs'): Promise<void> {
    const sides = await readSides(this.cwd, path)
    const side = sides[name]
    if (sides.kind === 'submodule' && side?.mode !== '100644') {
      // The folder of a submodule is left as it is. It can have work in it that is not committed.
      await this.git(side ? ['update-index', '--cacheinfo', `${side.mode},${side.object},${path}`] : ['rm', '-q', '--cached', '--', path])
      return
    }
    if (!side) return void (await this.git(['rm', '-q', '-f', '--', path]))
    await this.git(['checkout', `--${name}`, '--', path])
    await this.git(['add', '-A', '--', path])
  }

  // ---- Tags --------------------------------------------------------------------------------------

  createTag(name: string, sha: string, message: string): Promise<void> {
    const args = message.trim() ? ['tag', '-a', '--cleanup=whitespace', '-F', '-'] : ['tag']
    return this.track(`Create tag ${name}`, 'keep', () => this.git([...args, safeRef(name), safeRef(sha)], { input: message }), {
      tags: true
    })
  }

  deleteTag(name: string): Promise<void> {
    return this.track(`Delete tag ${name}`, 'keep', () => this.git(['tag', '-d', safeRef(name)]), { tags: true })
  }

  async pushTag(remote: string, name: string): Promise<void> {
    await this.enqueue(() => this.remote(['push', '--progress', safeRef(remote), `refs/tags/${name}`]))
  }

  async deleteRemoteTag(remote: string, name: string): Promise<void> {
    await this.enqueue(() => this.remote(['push', '--progress', safeRef(remote), '--delete', `refs/tags/${name}`]))
  }

  // ---- Stashes -----------------------------------------------------------------------------------

  private async stashList(): Promise<string[]> {
    return (await this.ask(['stash', 'list', '--format=%H'])).split('\n').filter(Boolean)
  }

  /** Stash positions shift, so look the entry up by its commit each time. */
  private async stashRef(sha: string): Promise<string> {
    const index = (await this.stashList()).indexOf(sha)
    if (index === -1) fail('That stash no longer exists')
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
      const push = async (): Promise<string> => {
        const [last] = await this.stashList()
        await this.git(args)
        const [sha] = await this.stashList()
        return sha && sha !== last ? sha : fail('There are no changes to stash')
      }
      let current = await push()
      if (keepIndex) return
      this.journal.push({
        label: 'Stash changes',
        stash: () => current,
        undo: () => this.popStash('pop', current),
        redo: async () => {
          current = await push()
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
      const list = await this.ask(['stash', 'list', '--format=%H%x00%gs'])
      const message = list.split('\n').find((line) => line.startsWith(sha))?.split('\0')[1] ?? 'Restored stash'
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
    return this.track('Pull', 'keep', async () => this.checkAutostash(await this.remote(['pull', '--progress', ...flags])))
  }

  async push({ branch, force, publish, allow }: PushInput): Promise<void> {
    await this.enqueue(async () => {
      // The lease alone only checks that the last fetch is current, which a background fetch makes
      // true. The second flag also checks that the fetched commits were taken into this branch.
      const flags = force ? ['--force-with-lease', '--force-if-includes'] : []
      if (publish) {
        const target = `refs/heads/${safeRef(branch)}:refs/heads/${safeRef(publish.name)}`
        const track = publish.track !== false
        await this.remote(['push', '--progress', ...flags, ...(track ? ['-u'] : []), safeRef(publish.remote), target])
        if (track && publish.name !== branch) await this.allowPush(branch, `${publish.remote}/${publish.name}`)
        return
      }
      const [remote, merge, ownPush, defaultPush] = await Promise.all([
        this.config(`branch.${branch}.remote`),
        this.config(`branch.${branch}.merge`),
        this.config(`branch.${branch}.pushRemote`),
        this.config('remote.pushDefault')
      ])
      const noUpstream = !remote || remote === '.' || !merge
      // People who work on a fork pull from one remote and push to another, under the same name.
      const target = ownPush || defaultPush || remote
      // Commits of a pull request can be followed, but nobody can push to where they come from.
      if (noUpstream || (target === remote && !merge.startsWith(HEADS))) throw gitError(`${branch} has no upstream branch`, 'no-upstream')
      const name = target === remote ? merge.slice(HEADS.length) : branch
      const upstream = `${remote}/${name}`
      if (name !== branch && allow?.upstream !== upstream && !(await this.canPush(branch, upstream))) {
        throw gitError(`${branch} follows ${upstream}, which has another name.`, 'other-name')
      }
      await this.remote(['push', '--progress', ...flags, safeRef(target), `${HEADS}${branch}:${HEADS}${name}`])
      if (allow?.always && allow.upstream === upstream) await this.allowPush(branch, upstream)
    })
  }

  /**
   * Whether a branch may be pushed to one with another name. It often follows `main` only because it
   * was made from it, so git does not push there either, unless it is set up to.
   */
  private async canPush(branch: string, upstream: string): Promise<boolean> {
    const [mode, allowed] = await Promise.all([this.config('push.default'), this.config(`branch.${branch}.${PUSHES_TO}`)])
    return mode === 'upstream' || mode === 'tracking' || allowed === upstream
  }

  private async allowPush(branch: string, upstream: string): Promise<void> {
    await this.git(['config', `branch.${branch}.${PUSHES_TO}`, upstream])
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

  async applyPatchFile(file: string): Promise<void> {
    const start = (await readFile(file, 'latin1')).slice(0, 200)
    const mailbox = /^From [0-9a-f]{40,64} [^\n]*/.exec(start)?.[0]
    // Keep the line endings of the files, unless the patch itself was saved with Windows ones.
    const args = mailbox ? ['am', '--3way', ...(mailbox.endsWith('\r') ? [] : ['--keep-cr'])] : ['apply', '--3way']
    await this.track('Apply patch', 'keep', () => this.git([...args, file]))
  }

  undo(id: number | null = null): Promise<UndoResult> {
    return this.enqueue(() => this.journal.undo(id))
  }

  redo(): Promise<UndoResult> {
    return this.enqueue(() => this.journal.redo())
  }
}
