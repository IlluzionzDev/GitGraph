import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { CONFLICT_MARKER_SIZE } from '../../shared/types'
import type {
  BlameLine,
  Commit,
  CommitDetails,
  ConflictContent,
  DiffOptions,
  DiffPayload,
  DiffSource,
  FileChange,
  FileHistoryEntry,
  HeadInfo,
  LogQuery,
  OperationState,
  RebaseCandidate,
  ReflogEntry,
  RefInfo,
  RemoteInfo,
  RepoMeta,
  RepoSnapshot,
  StashInfo,
  SubmoduleInfo,
  WorkingStatus,
  WorktreeInfo
} from '../../shared/types'
import { GitError, runGit, safeRef } from './exec'
import {
  LOG_FORMAT,
  REF_FORMAT,
  parseBlame,
  parseCommitFields,
  parseFileChanges,
  parseLog,
  parseReflog,
  parseRefs,
  parseRemotes,
  parseStashes,
  parseStatus,
  parseSubmodules,
  parseWorktrees
} from './parsers'

export interface RepoPaths {
  root: string
  gitDir: string
  commonDir: string
}

export async function resolveRepo(path: string): Promise<RepoPaths> {
  if (!existsSync(path)) {
    throw new GitError({ message: `${path} no longer exists`, stderr: '', command: '', code: 'not-a-repo' })
  }
  const { stdout } = await runGit(
    ['rev-parse', '--is-bare-repository', '--absolute-git-dir', '--git-common-dir'],
    { cwd: path }
  )
  const [bare, gitDir, common] = stdout.trimEnd().split('\n') as [string, string, string]
  if (bare === 'true') {
    throw new GitError({
      message: 'Bare repositories are not supported. Open a clone or worktree of it instead.',
      stderr: '',
      command: '',
      code: 'not-a-repo'
    })
  }
  const top = await runGit(['rev-parse', '--show-toplevel'], { cwd: path })
  const root = resolve(top.stdout.replace(/\r?\n$/, ''))
  return { root, gitDir, commonDir: isAbsolute(common) ? common : resolve(path, common) }
}

async function readHead(cwd: string): Promise<HeadInfo> {
  const [symbolic, sha] = await Promise.all([
    runGit(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd, okCodes: [0, 1] }),
    runGit(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { cwd, okCodes: [0, 1, 128] })
  ])
  const branch = symbolic.stdout.trim() || null
  return { branch, sha: sha.stdout.trim() || null, detached: branch === null }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function readOperation(
  repo: RepoPaths,
  head: HeadInfo,
  refs: RefInfo[]
): Promise<OperationState | null> {
  const file = async (...parts: string[]): Promise<string | null> =>
    (await readText(join(repo.gitDir, ...parts)))?.trim() ?? null
  const label = (sha: string | null): string => {
    if (!sha) return 'incoming'
    const ref = refs.find((r) => r.sha === sha && r.kind !== 'tag') ?? refs.find((r) => r.sha === sha)
    return ref?.name ?? sha.slice(0, 7)
  }
  const current = head.branch ?? head.sha?.slice(0, 7) ?? 'HEAD'
  const message = (await file('MERGE_MSG'))?.replace(/^#.*\n?/gm, '').trim()

  for (const dir of ['rebase-merge', 'rebase-apply']) {
    if (!existsSync(join(repo.gitDir, dir))) continue
    const merge = dir === 'rebase-merge'
    if (!merge && existsSync(join(repo.gitDir, dir, 'applying'))) {
      return { kind: 'am', ours: current, theirs: 'patch' }
    }
    const [step, total, name, onto, stopped] = await Promise.all([
      file(dir, merge ? 'msgnum' : 'next'),
      file(dir, merge ? 'end' : 'last'),
      file(dir, 'head-name'),
      file(dir, 'onto'),
      file(dir, 'stopped-sha')
    ])
    const branch = name?.replace('refs/heads/', '') ?? current
    return {
      kind: 'rebase',
      step: Number(step) || 1,
      total: Number(total) || 1,
      ours: label(onto),
      theirs: stopped ? `${branch} (${stopped.slice(0, 7)})` : branch,
      ...(message && { message })
    }
  }

  const heads = [
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert']
  ] as const
  for (const [name, kind] of heads) {
    const sha = (await file(name))?.split('\n')[0]
    if (sha) return { kind, ours: current, theirs: label(sha), ...(message && { message }) }
  }
  return null
}

async function readRemotes(cwd: string): Promise<RemoteInfo[]> {
  return parseRemotes((await runGit(['remote', '-v'], { cwd })).stdout)
}

async function readStashes(cwd: string): Promise<StashInfo[]> {
  const { stdout } = await runGit(['stash', 'list', '--format=%H%x00%P%x00%ct%x00%gs'], { cwd, okCodes: [0, 128] })
  return parseStashes(stdout)
}

async function readWorktrees(repo: RepoPaths): Promise<WorktreeInfo[]> {
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], { cwd: repo.root })
  return parseWorktrees(stdout.replace(/\r/g, ''), repo.root.replace(/\\/g, '/'))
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

export async function readStatus(cwd: string): Promise<WorkingStatus> {
  const { stdout } = await runGit(['status', '--porcelain=v2', '-z', '--untracked-files=all'], { cwd })
  return parseStatus(stdout)
}

export async function readMeta(repo: RepoPaths): Promise<Omit<RepoMeta, 'undo' | 'redo'>> {
  const cwd = repo.root
  const [head, remotes, stashes, worktrees, submodules, refOutput] = await Promise.all([
    readHead(cwd),
    readRemotes(cwd),
    readStashes(cwd),
    readWorktrees(repo),
    readSubmodules(cwd),
    runGit(['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], { cwd })
  ])
  const refs = parseRefs(
    refOutput.stdout,
    remotes.map((r) => r.name)
  )
  const operation = await readOperation(repo, head, refs)
  return { head, refs, stashes, remotes, worktrees, submodules, operation }
}

async function readLog(
  cwd: string,
  tips: string[],
  stashes: StashInfo[],
  limit: number
): Promise<{ commits: Commit[]; hasMore: boolean }> {
  if (tips.length === 0) return { commits: [], hasMore: false }
  const { stdout } = await runGit(
    ['log', '--date-order', `--max-count=${limit + 1}`, `--format=${LOG_FORMAT}`, '--stdin'],
    { cwd, input: `${tips.join('\n')}\n` }
  )
  const all = parseLog(stdout)
  const hasMore = all.length > limit
  if (hasMore) all.pop()

  // A stash is a merge of its base with helper commits for the index and untracked files.
  // Show it as a single commit on its base.
  const byStash = new Map(stashes.map((s) => [s.sha, s]))
  const helpers = new Set<string>()
  for (const commit of all) if (byStash.has(commit.sha)) commit.parents.slice(1).forEach((p) => helpers.add(p))
  const commits = all
    .filter((commit) => !helpers.has(commit.sha))
    .map((commit) => {
      const stash = byStash.get(commit.sha)
      return stash
        ? { ...commit, parents: commit.parents.slice(0, 1), stash: stash.index, subject: stash.message }
        : commit
    })
  return { commits, hasMore }
}

export async function readSnapshot(
  repo: RepoPaths,
  query: LogQuery,
  knownKey: string | null
): Promise<Omit<RepoSnapshot, 'meta'> & { meta: Omit<RepoMeta, 'undo' | 'redo'> }> {
  const [meta, status] = await Promise.all([readMeta(repo), readStatus(repo.root)])
  const hidden = new Set(query.hidden)
  const solo = new Set(query.solo)
  const visible = meta.refs.filter((ref) => (solo.size > 0 ? solo.has(ref.full) : !hidden.has(ref.full)))
  const tips = new Set(visible.map((ref) => ref.sha))
  if (meta.head.sha && solo.size === 0) tips.add(meta.head.sha)
  if (solo.size === 0) for (const stash of meta.stashes) tips.add(stash.sha)

  const logKey = createHash('sha1')
    .update([query.limit, ...[...tips].toSorted(), ...meta.stashes.map((s) => `${s.index}:${s.sha}`)].join('\n'))
    .digest('hex')
  if (logKey === knownKey) return { meta, status, logKey, hasMore: false }
  const log = await readLog(repo.root, [...tips], meta.stashes, query.limit)
  return { meta, status, logKey, ...log }
}

const DETAIL_FORMAT = `${LOG_FORMAT}%x00%ce%x00%G?%x00%GS%x00%B`

export async function readCommit(cwd: string, sha: string): Promise<CommitDetails> {
  const { stdout } = await runGit(['show', '-s', `--format=${DETAIL_FORMAT}`, safeRef(sha)], { cwd })
  const fields = stdout.split('\0')
  const commit = parseCommitFields(fields)
  const message = (fields[11] ?? '').trimEnd()
  const newline = message.indexOf('\n')
  const signature = { G: 'Good signature', U: 'Good signature, unknown trust', B: 'Bad signature', X: 'Expired signature', Y: 'Expired key', R: 'Revoked key', E: 'Signature cannot be checked' }[
    fields[9] ?? ''
  ]
  return {
    ...commit,
    committerEmail: fields[8] ?? '',
    body: newline === -1 ? '' : message.slice(newline + 1).trim(),
    ...(signature && { signature: fields[10] ? `${signature} by ${fields[10]}` : signature }),
    files: await readCommitFiles(cwd, commit.sha, commit.parents)
  }
}

async function readCommitFiles(cwd: string, sha: string, parents: string[]): Promise<FileChange[]> {
  const files = await readRangeFiles(cwd, parents[0] ?? null, sha)
  // The third parent of a stash holds its untracked files.
  if (parents.length === 3 && (await isStash(cwd, sha))) {
    const stashTree = parents[2]!
    for (const file of await readRangeFiles(cwd, null, stashTree)) files.push({ ...file, stashTree })
  }
  return files
}

async function isStash(cwd: string, sha: string): Promise<boolean> {
  const { stdout } = await runGit(['stash', 'list', '--format=%H'], { cwd })
  return stdout.split('\n').includes(sha)
}

/** Files changed between two commits. A null `from` means the empty tree. */
export async function readRangeFiles(cwd: string, from: string | null, to: string): Promise<FileChange[]> {
  const range = from ? [safeRef(from), safeRef(to)] : ['--root', safeRef(to)]
  const base = ['diff-tree', '-r', '-M', '-z', '--no-commit-id']
  const [names, stats] = await Promise.all([
    runGit([...base, '--name-status', ...range], { cwd }),
    runGit([...base, '--numstat', ...range], { cwd })
  ])
  return parseFileChanges(names.stdout, stats.stdout)
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
}

const MAX_TEXT = 1_500_000
const MAX_IMAGE = 20_000_000
const MAX_PATCH = 3_000_000

/** Resolves a repository path and refuses anything outside the working tree. */
export function inside(root: string, path: string): string {
  const full = resolve(root, path)
  const rel = relative(root, full)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${path} is outside the repository`)
  return full
}

type Blob = { spec: string } | { file: string } | null

async function readBlob(cwd: string, blob: Blob, limit: number): Promise<Buffer | null> {
  if (!blob) return null
  try {
    if ('file' in blob) {
      const info = await stat(blob.file)
      return info.isFile() && info.size <= limit ? await readFile(blob.file) : null
    }
    const result = await runGit(['cat-file', 'blob', blob.spec], { cwd, maxBytes: limit })
    return result.truncated ? null : result.buffer
  } catch {
    return null
  }
}

export async function readDiff(cwd: string, source: DiffSource, options: DiffOptions): Promise<DiffPayload> {
  const { path } = source
  const oldPath = 'oldPath' in source && source.oldPath ? source.oldPath : path
  const paths = oldPath === path ? [path] : [oldPath, path]
  const flags = ['--no-ext-diff', '--no-textconv', '--no-color', '-M']
  if (options.ignoreWhitespace) flags.push('-w')
  flags.push(options.fullFile ? '-U1000000' : '-U3')

  let args: string[]
  let before: Blob
  let after: Blob
  let okCodes = [0]
  if (source.kind === 'unstaged' && source.untracked) {
    args = ['diff', '--no-index', ...flags, '--', '/dev/null', path]
    okCodes = [0, 1]
    before = null
    after = { file: inside(cwd, path) }
  } else if (source.kind === 'unstaged') {
    args = ['diff', ...flags, '--', path]
    before = { spec: `:0:${path}` }
    after = { file: inside(cwd, path) }
  } else if (source.kind === 'staged') {
    args = ['diff', '--cached', ...flags, '--', ...paths]
    before = { spec: `HEAD:${oldPath}` }
    after = { spec: `:0:${path}` }
  } else {
    const from = source.kind === 'range' ? safeRef(source.from) : source.parent && safeRef(source.parent)
    const to = source.kind === 'range' ? safeRef(source.to) : safeRef(source.sha)
    args = ['diff-tree', '-r', '-p', '--no-commit-id', ...flags, ...(from ? [from, to] : ['--root', to]), '--', ...paths]
    before = from ? { spec: `${from}:${oldPath}` } : null
    after = { spec: `${to}:${path}` }
  }

  const result = await runGit(args, { cwd, okCodes, ...(!options.force && { maxBytes: MAX_PATCH }) })
  const mime = IMAGE_TYPES[extname(path).toLowerCase()]
  const binary = /^(Binary files |GIT binary patch)/m.test(result.stdout.slice(0, 4000))
  const payload: DiffPayload = {
    patch: result.truncated ? '' : result.stdout,
    oldText: null,
    newText: null,
    binary,
    tooLarge: result.truncated
  }

  if (mime) {
    const [a, b] = await Promise.all([readBlob(cwd, before, MAX_IMAGE), readBlob(cwd, after, MAX_IMAGE)])
    const url = (data: Buffer | null): string | null =>
      data && data.length > 0 ? `data:${mime};base64,${data.toString('base64')}` : null
    payload.image = { before: url(a), after: url(b) }
  }
  if (!binary && !payload.tooLarge) {
    const [a, b] = await Promise.all([readBlob(cwd, before, MAX_TEXT), readBlob(cwd, after, MAX_TEXT)])
    payload.oldText = a?.toString('utf8') ?? null
    payload.newText = b?.toString('utf8') ?? null
  }
  return payload
}

export async function readBlame(cwd: string, path: string, rev: string | null): Promise<BlameLine[]> {
  const { stdout } = await runGit(['blame', '--porcelain', ...(rev ? [safeRef(rev)] : []), '--', path], { cwd })
  return parseBlame(stdout)
}

export async function readFileHistory(cwd: string, path: string, rev: string | null): Promise<FileHistoryEntry[]> {
  const { stdout } = await runGit(
    ['log', '--follow', '-M', '--name-status', '--max-count=1000', `--format=%x01${LOG_FORMAT}`, ...(rev ? [safeRef(rev)] : []), '--', path],
    { cwd }
  )
  return stdout
    .split('\x01')
    .filter(Boolean)
    .flatMap((block) => {
      const [first, ...rest] = block.split('\n')
      const change = rest.find((line) => line.includes('\t'))?.split('\t')
      if (!change) return []
      const status = change[0]![0] as FileHistoryEntry['status']
      return [
        {
          commit: parseCommitFields(first!.split('\0')),
          status,
          path: change.at(-1)!,
          ...(change.length === 3 && { oldPath: change[1]! })
        }
      ]
    })
}

export async function readReflog(cwd: string): Promise<ReflogEntry[]> {
  const { stdout } = await runGit(['reflog', '--max-count=300', '--format=%H%x00%ct%x00%gs', 'HEAD'], {
    cwd,
    okCodes: [0, 128]
  })
  return parseReflog(stdout)
}

/** Searches the whole history. Supports `author:`, `file:` and `change:` prefixes and SHAs. */
export async function searchCommits(cwd: string, query: string, signal: AbortSignal): Promise<string[]> {
  const text = query.trim()
  if (!text) return []
  const match = /^(author|file|change):\s*(.+)$/is.exec(text)
  const value = match?.[2]?.trim() ?? text
  const base = ['log', '--all', '--date-order', '--max-count=2000', '--format=%H']
  let args: string[]
  switch (match?.[1]?.toLowerCase()) {
    case 'author':
      args = [...base, '-i', '--fixed-strings', `--author=${value}`]
      break
    case 'file':
      args = [...base, '--', /[*?[]/.test(value) ? value : `:(icase)*${value}*`]
      break
    case 'change':
      args = [...base, `-S${value}`]
      break
    default:
      args = [...base, '-i', '--fixed-strings', `--grep=${value}`]
  }
  const { stdout } = await runGit(args, { cwd, signal, globs: true })
  const shas = stdout.split('\n').filter(Boolean)
  if (/^[0-9a-f]{4,64}$/i.test(text)) {
    const exact = await runGit(['rev-parse', '-q', '--verify', `${text}^{commit}`], { cwd, okCodes: [0, 1, 128] })
    const sha = exact.stdout.trim()
    if (sha && !shas.includes(sha)) shas.unshift(sha)
  }
  return shas
}

export async function readConflict(cwd: string, path: string): Promise<ConflictContent> {
  const status = await readStatus(cwd)
  const code = status.conflicts.find((c) => c.path === path)?.code
  if (!code) throw new Error(`${path} no longer has conflicts`)

  const stage = async (n: number): Promise<Buffer | null> => {
    const result = await runGit(['cat-file', 'blob', `:${n}:${path}`], { cwd, okCodes: [0, 128] })
    return result.code === 0 ? result.buffer : null
  }
  const [base, ours, theirs] = await Promise.all([stage(1), stage(2), stage(3)])
  const binary = [base, ours, theirs].some((b) => b?.subarray(0, 8000).includes(0))
  const content = { path, code, binary, merged: '', hasOurs: ours !== null, hasTheirs: theirs !== null }
  if (binary || !ours || !theirs) return content

  const dir = await mkdtemp(join(tmpdir(), 'gitgraph-merge-'))
  try {
    const files = [join(dir, 'ours'), join(dir, 'base'), join(dir, 'theirs')] as const
    await Promise.all([writeFile(files[0], ours), writeFile(files[1], base ?? ''), writeFile(files[2], theirs)])
    // The exit code is the number of conflicts, or 255 on failure.
    const result = await runGit(
      ['merge-file', '-p', '--diff3', `--marker-size=${CONFLICT_MARKER_SIZE}`, '-L', 'ours', '-L', 'base', '-L', 'theirs', ...files],
      { cwd, okCodes: Array.from({ length: 128 }, (_, i) => i) }
    )
    return { ...content, merged: result.stdout }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Commits that an interactive rebase onto `base` would replay, oldest first. */
export async function readRebaseCandidates(
  cwd: string,
  base: string
): Promise<{ commits: RebaseCandidate[]; merges: number }> {
  const range = `${safeRef(base)}..HEAD`
  const [log, merges] = await Promise.all([
    runGit(['log', '--reverse', '--topo-order', '--no-merges', '--format=%H%x00%an%x00%at%x00%B%x01', range], { cwd }),
    runGit(['rev-list', '--count', '--merges', range], { cwd })
  ])
  const commits = log.stdout
    .split('\x01')
    .map((block) => block.replace(/^\n/, ''))
    .filter(Boolean)
    .map((block) => {
      const [sha, author, date, message] = block.split('\0')
      const text = (message ?? '').trim()
      return { sha: sha!, author: author!, date: Number(date), subject: text.split('\n')[0]!, message: text }
    })
  return { commits, merges: Number(merges.stdout.trim()) }
}
