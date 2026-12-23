import type {
  BlameLine,
  Commit,
  CommitPage,
  FileHistoryEntry,
  RebaseCandidates,
  ReflogEntry,
  StashInfo
} from '../../shared/types'
import { runGit, safeRef } from './exec'
import { LOG_FIELDS, LOG_FORMAT, parseBlame, parseCommitFields, parseLog, parseReflog } from './parsers'

/**
 * Lists commits by date, starting from some commits and leaving out everything that others lead to.
 *
 * Git can also promise that children come before their parents, but then it has to read the whole
 * history before it lists anything. `indexHistory` puts right the few that need it.
 */
export async function readLog(
  cwd: string,
  { from, without = [], limit, stashes }: { from: Iterable<string>; without?: Iterable<string>; limit: number; stashes: StashInfo[] }
): Promise<CommitPage> {
  const input = [...from, ...[...without].map((sha) => `^${sha}`)]
  if (input.length === 0 || input[0]!.startsWith('^')) return { commits: [], hasMore: false }
  const { stdout } = await runGit(
    ['log', '--ignore-missing', `--max-count=${limit + 1}`, `--format=${LOG_FORMAT}`, '--stdin'],
    { cwd, input: `${input.join('\n')}\n` }
  )
  const commits = parseLog(stdout)
  const hasMore = commits.length > limit
  if (hasMore) commits.pop()
  return { commits: foldStashes(commits, stashes), hasMore }
}

/**
 * A stash is a merge of its base with helper commits for the index and untracked files. Shows it as
 * a single commit on its base.
 */
function foldStashes(commits: Commit[], stashes: StashInfo[]): Commit[] {
  if (stashes.length === 0) return commits
  const bySha = new Map(stashes.map((stash) => [stash.sha, stash]))
  const helpers = new Set<string>()
  for (const commit of commits) if (bySha.has(commit.sha)) commit.parents.slice(1).forEach((p) => helpers.add(p))
  return commits
    .filter((commit) => !helpers.has(commit.sha))
    .map((commit) => {
      const stash = bySha.get(commit.sha)
      return stash ? { ...commit, parents: commit.parents.slice(0, 1), stash: true, subject: stash.message } : commit
    })
}

export async function readHeadMessage(cwd: string): Promise<string> {
  return (await runGit(['log', '-1', '--format=%B'], { cwd })).stdout.trim()
}

export async function readBlame(cwd: string, path: string, rev: string | null): Promise<BlameLine[]> {
  const { stdout } = await runGit(['blame', '--porcelain', ...(rev ? [safeRef(rev)] : []), '--', path], { cwd })
  return parseBlame(stdout)
}

export async function readFileHistory(cwd: string, path: string, rev: string | null): Promise<FileHistoryEntry[]> {
  const { stdout } = await runGit(
    ['log', '--follow', '-M', '--name-status', '-z', '--max-count=1000', `--format=%x01${LOG_FORMAT}`, ...(rev ? [safeRef(rev)] : []), '--', path],
    { cwd }
  )
  return stdout
    .split('\x01')
    .filter(Boolean)
    .flatMap((block) => {
      const fields = block.split('\0')
      const at = fields.findIndex((field, i) => i >= LOG_FIELDS && /^\n?[A-Z]\d*$/.test(field))
      if (at === -1) return []
      const status = fields[at]!.trim()[0] as FileHistoryEntry['status']
      const [first, second] = [fields[at + 1]!, fields[at + 2]]
      const renamed = status === 'R' || status === 'C'
      return [{ commit: parseCommitFields(fields), status, path: renamed ? second! : first, ...(renamed && { oldPath: first }) }]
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
export async function searchCommits(cwd: string, query: string, stashes: StashInfo[], signal: AbortSignal): Promise<string[]> {
  const text = query.trim()
  if (!text) return []
  const match = /^(author|file|change):\s*(.+)$/is.exec(text)
  const value = match?.[2]?.trim() ?? text
  // Other refs, such as the ones that hold a stash or notes, lead to commits that the graph does not show.
  const base = ['log', '--branches', '--remotes', '--tags', '--ignore-missing', 'HEAD', '--date-order', '--max-count=2000', '--format=%H']
  let args: string[]
  switch (match?.[1]?.toLowerCase()) {
    case 'author':
      args = [...base, '-i', '--fixed-strings', `--author=${value}`]
      break
    case 'file': {
      // Brackets are common in the names of web pages, and rarely meant as a pattern. As a set of one
      // they stand for themselves. Escaping them does not work on Windows, where \ separates folders.
      const plain = value.replaceAll('[', '[[]')
      args = [...base, '--', `:(icase)${/[*?]/.test(value) ? plain : `*${process.platform === 'win32' ? plain : plain.replaceAll('\\', '\\\\')}*`}`]
      break
    }
    case 'change':
      args = [...base, `-S${value}`]
      break
    default:
      args = [...base, '-i', '--fixed-strings', `--grep=${value}`]
  }
  const { stdout } = await runGit(args, { cwd, signal, globs: true })
  const shas = stdout.split('\n').filter(Boolean)
  if (!match) for (const stash of stashes) if (stash.message.toLowerCase().includes(text.toLowerCase())) shas.push(stash.sha)
  if (/^[0-9a-f]{4,64}$/i.test(text)) {
    const exact = await runGit(['rev-parse', '-q', '--verify', `${text}^{commit}`], { cwd, okCodes: [0, 1, 128] })
    const sha = exact.stdout.trim()
    if (sha && !shas.includes(sha)) shas.unshift(sha)
  }
  return shas
}

/** Commits that an interactive rebase onto `base` would replay, oldest first. */
export async function readRebaseCandidates(
  cwd: string,
  base: string
): Promise<RebaseCandidates> {
  const range = `${safeRef(base)}..HEAD`
  const [log, merges, branch, tip] = await Promise.all([
    runGit(['log', '--reverse', '--topo-order', '--no-merges', '--format=%H%x00%an%x00%at%x00%B%x01', range], { cwd }),
    runGit(['rev-list', '--count', '--merges', range], { cwd }),
    runGit(['symbolic-ref', '-q', 'HEAD'], { cwd, okCodes: [0, 1] }),
    runGit(['rev-parse', 'HEAD'], { cwd })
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
  return {
    commits,
    merges: Number(merges.stdout.trim()),
    tip: { branch: branch.stdout.trim().replace('refs/heads/', '') || null, sha: tip.stdout.trim() }
  }
}
