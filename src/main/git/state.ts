import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { visibleTips } from '../../shared/history'
import type {
  CommitPage,
  HeadInfo,
  LogQuery,
  RemoteInfo,
  RepoMeta,
  RepoSnapshot,
  StashInfo,
  StatusUpdate,
  SubmoduleInfo,
  Versions,
  WorkingStatus,
  WorktreeInfo
} from '../../shared/types'
import { runGit } from './exec'
import { readLog } from './history'
import { readOperation } from './operation'
import { parseHead, parseRefs, parseRemotes, parseStashes, parseStatus, parseSubmodules, parseWorktrees } from './parsers'
import type { RepoPaths } from './paths'
import { RefReader } from './refs'

/** Above this many new commits, reading the history again is as quick as adding to it. */
const MAX_ADDED = 5000

/** Shared by all repositories, so a version from a tab that was closed never matches a new one. */
let nextVersion = 1

/** Remembers a value and the text it was made from. It only changes when the text does. */
class Tracked<T> {
  private source: string | null = null
  version = 0
  value!: T

  update(source: string, make: () => T): void {
    if (source === this.source) return
    this.value = make()
    this.source = source
    this.version = nextVersion++
  }
}

async function readStatus(cwd: string): Promise<string> {
  const args = ['status', '--porcelain=v2', '-z', '--branch', '--no-ahead-behind', '--untracked-files=all']
  return (await runGit(args, { cwd })).stdout
}

async function readRemotes(cwd: string): Promise<RemoteInfo[]> {
  return parseRemotes((await runGit(['remote', '-v'], { cwd })).stdout)
}

async function readStashes(cwd: string): Promise<StashInfo[]> {
  const { stdout } = await runGit(['stash', 'list', '--format=%H%x00%P%x00%ct%x00%gs'], { cwd, okCodes: [0, 128] })
  return parseStashes(stdout)
}

async function readSubmodules(cwd: string): Promise<SubmoduleInfo[]> {
  if (!existsSync(join(cwd, '.gitmodules'))) return []
  try {
    return parseSubmodules((await runGit(['submodule', 'status'], { cwd })).stdout)
  } catch {
    // A broken .gitmodules must not stop the rest of the repository from loading.
    return []
  }
}

/** Returns nothing when the repository has only its own working tree. */
async function readLinkedWorktrees({ root, gitDir, commonDir }: RepoPaths): Promise<WorktreeInfo[] | null> {
  try {
    if (readdirSync(join(commonDir, 'worktrees')).length === 0) return null
  } catch {
    return null
  }
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], { cwd: root })
  const path = root.replace(/\\/g, '/')
  const trees = parseWorktrees(stdout.replace(/\r/g, ''), path)
  // For a submodule, git names its git folder instead of its working tree.
  const isMain = gitDir === commonDir && !trees.some((tree) => tree.isCurrent)
  return trees.map((tree) => (isMain && tree.isMain ? { ...tree, path, isCurrent: true } : tree))
}

function onlyWorktree(root: string, { sha, branch }: HeadInfo): WorktreeInfo[] {
  const path = root.replace(/\\/g, '/')
  return [{ path, sha: sha ?? '', ...(branch && { branch }), isMain: true, isCurrent: true, locked: false, prunable: false }]
}

/**
 * Reads everything the interface shows about a repository. It remembers the last answer, so that
 * reading again costs little and only sends what has changed.
 */
export class StateReader {
  private readonly status = new Tracked<WorkingStatus>()
  private readonly meta = new Tracked<RepoMeta>()
  private readonly refs = new Tracked<RepoMeta['refs']>()
  private readonly refReader: RefReader
  private stashes: StashInfo[] = []
  private log: { key: string; tips: ReadonlySet<string> } | null = null

  constructor(
    private readonly paths: RepoPaths,
    private readonly steps: () => Pick<RepoMeta, 'undo' | 'redo'>
  ) {
    this.refReader = new RefReader(paths.root)
  }

  /** The stashes, as of the last time everything was read. */
  get knownStashes(): readonly StashInfo[] {
    return this.stashes
  }

  readonly isStash = (sha: string): boolean => this.stashes.some((stash) => stash.sha === sha)

  async readStatus(known: number): Promise<StatusUpdate> {
    this.updateStatus(await readStatus(this.paths.root))
    const { version, value } = this.status
    return { version, ...(version !== known && { status: value }) }
  }

  async read(query: LogQuery, known: Versions | null): Promise<RepoSnapshot> {
    const cwd = this.paths.root
    const [status, refText, remotes, worktrees, submodules, likelyStashes] = await Promise.all([
      readStatus(cwd),
      this.refReader.read(),
      readRemotes(cwd),
      readLinkedWorktrees(this.paths),
      readSubmodules(cwd),
      // Most repositories have no stashes. Only ask right away when there were some last time.
      this.stashes.length > 0 ? readStashes(cwd) : null
    ])
    this.stashes = RefReader.hasStash(refText) ? (likelyStashes ?? (await readStashes(cwd))) : []
    this.updateStatus(status)

    const names = remotes.map((remote) => remote.name)
    this.refs.update(`${names.join('\n')}\0${refText}`, () => parseRefs(refText, names))
    const head = parseHead(status)
    const rest = {
      head,
      stashes: this.stashes,
      remotes,
      worktrees: worktrees ?? onlyWorktree(cwd, head),
      submodules,
      operation: await readOperation(this.paths.gitDir, head, this.refs.value),
      ...this.steps()
    }
    this.meta.update(JSON.stringify([this.refs.version, rest]), () => ({ ...rest, refs: this.refs.value }))

    const { value: meta, version: metaVersion } = this.meta
    const { value: files, version: statusVersion } = this.status
    const { key, history } = await this.readHistory(visibleTips(meta, query), query.limit, known?.log ?? null)
    return {
      versions: { meta: metaVersion, status: statusVersion, log: key },
      ...(metaVersion !== known?.meta && { meta }),
      ...(statusVersion !== known?.status && { status: files }),
      ...(history && { history })
    }
  }

  /** Reads further back, from the ends of what is loaded. */
  readPage(from: string[], limit: number): Promise<CommitPage> {
    return readLog(this.paths.root, { from, limit, stashes: this.stashes })
  }

  private updateStatus(output: string): void {
    this.status.update(output, () => parseStatus(output))
  }

  private async readHistory(
    tips: ReadonlySet<string>,
    limit: number,
    known: string | null
  ): Promise<{ key: string; history?: RepoSnapshot['history'] }> {
    const key = createHash('sha1').update([...tips].toSorted().join('\n')).digest('hex')
    const previous = this.log
    if (key === known) {
      this.log = { key, tips }
      return { key }
    }
    const { stashes } = this
    const cwd = this.paths.root
    let history: RepoSnapshot['history']
    if (previous !== null && previous.key === known) {
      const from = [...tips].filter((tip) => !previous.tips.has(tip))
      const added = await readLog(cwd, { from, without: previous.tips, limit: MAX_ADDED, stashes })
      if (!added.hasMore) history = { kind: 'add', commits: added.commits }
    }
    history ??= { kind: 'replace', ...(await readLog(cwd, { from: tips, limit, stashes })) }
    this.log = { key, tips }
    return { key, history }
  }
}
