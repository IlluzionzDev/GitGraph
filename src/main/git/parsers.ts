import type {
  BlameLine,
  Commit,
  ConflictCode,
  FileChange,
  FileStatus,
  ReflogEntry,
  RefInfo,
  RemoteInfo,
  StashInfo,
  SubmoduleInfo,
  WorkingStatus,
  WorktreeInfo
} from '../../shared/types'

export const LOG_FORMAT = '%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ct%x00%s'
const LOG_FIELDS = 8

export function parseCommitFields(fields: string[]): Commit {
  return {
    sha: fields[0]!,
    parents: fields[1] ? fields[1].split(' ') : [],
    author: fields[2]!,
    email: fields[3]!,
    authorDate: Number(fields[4]),
    committer: fields[5]!,
    commitDate: Number(fields[6]),
    subject: fields[7] ?? ''
  }
}

export function parseLog(output: string): Commit[] {
  const commits: Commit[] = []
  for (const line of output.split('\n')) {
    if (!line) continue
    const fields = line.split('\0')
    if (fields.length >= LOG_FIELDS) commits.push(parseCommitFields(fields))
  }
  return commits
}

export const REF_FORMAT = [
  '%(refname)',
  '%(objecttype)',
  '%(objectname)',
  '%(*objecttype)',
  '%(*objectname)',
  '%(upstream)',
  '%(upstream:track)',
  '%(creatordate:unix)',
  '%(symref)',
  '%(worktreepath)'
].join('%00')

export function parseRefs(output: string, remotes: string[]): RefInfo[] {
  const refs: RefInfo[] = []
  // Longest first, so a remote called "a/b" wins over one called "a".
  const names = remotes.toSorted((a, b) => b.length - a.length)
  for (const line of output.split('\n')) {
    if (!line) continue
    const f = line.split('\0')
    const full = f[0]!
    const isCommit = f[1] === 'commit' || f[3] === 'commit'
    if (!isCommit || f[8]) continue
    const sha = f[3] === 'commit' ? f[4]! : f[2]!
    const track = f[6] ?? ''
    const base = {
      full,
      sha,
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
      date: Number(f[7]) || 0
    }
    if (full.startsWith('refs/heads/')) {
      refs.push({
        ...base,
        kind: 'local',
        name: full.slice(11),
        ...(f[5] && { upstream: f[5].replace(/^refs\/(remotes|heads)\//, '') }),
        ...(track.includes('gone') && { upstreamGone: true }),
        ...(f[9] && { worktree: f[9] })
      })
    } else if (full.startsWith('refs/remotes/')) {
      const name = full.slice(13)
      const remote = names.find((r) => name.startsWith(`${r}/`)) ?? name.split('/')[0]!
      refs.push({ ...base, kind: 'remote', name, remote })
    } else if (full.startsWith('refs/tags/')) {
      refs.push({ ...base, kind: 'tag', name: full.slice(10) })
    }
  }
  return refs
}

export function parseStashes(output: string): StashInfo[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      const [sha, parents, date, message] = line.split('\0')
      return { index, sha: sha!, parent: parents!.split(' ')[0]!, date: Number(date), message: (message ?? '').replace(/^On [^:]+: /, '') }
    })
}

export function parseRemotes(output: string): RemoteInfo[] {
  const remotes = new Map<string, RemoteInfo>()
  for (const line of output.split('\n')) {
    const match = /^(\S+)\t(.*) \((fetch|push)\)/.exec(line)
    if (!match) continue
    const [, name, url, direction] = match as unknown as [string, string, string, string]
    const remote = remotes.get(name) ?? { name, fetchUrl: '', pushUrl: '' }
    if (direction === 'fetch') remote.fetchUrl = url
    else remote.pushUrl = url
    remotes.set(name, remote)
  }
  return [...remotes.values()]
}

/** Parses `git worktree list --porcelain`. */
export function parseWorktrees(output: string, current: string): WorktreeInfo[] {
  return output
    .split(/\n\n+/)
    .filter((block) => block.trim())
    .map((block, index) => {
      const get = (key: string): string | undefined =>
        block
          .split('\n')
          .find((line) => line === key || line.startsWith(`${key} `))
          ?.slice(key.length + 1)
      const path = get('worktree') ?? ''
      const branch = get('branch')?.replace('refs/heads/', '')
      return {
        path,
        sha: get('HEAD') ?? '',
        ...(branch && { branch }),
        isMain: index === 0,
        isCurrent: path === current,
        locked: get('locked') !== undefined,
        prunable: get('prunable') !== undefined
      }
    })
}

export function parseSubmodules(output: string): SubmoduleInfo[] {
  const states = { ' ': 'ok', '-': 'uninitialized', '+': 'modified', U: 'conflict' } as const
  return output
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const match = /^([ \-+U])([0-9a-f]+) (.*?)(?: \([^()]*\))?$/.exec(line)
      if (!match) return []
      return [{ state: states[match[1] as keyof typeof states], sha: match[2]!, path: match[3]! }]
    })
}

const renamed = (code: string | undefined): boolean => code === 'R' || code === 'C'

/** Parses `git status --porcelain=v2 -z`. */
export function parseStatus(output: string): WorkingStatus {
  const status: WorkingStatus = { staged: [], unstaged: [], conflicts: [] }
  const records = output.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!
    const type = record[0]
    if (type === '1' || type === '2') {
      const fields = record.split(' ')
      const [x, y] = fields[1]!
      const submodule = fields[2]!.startsWith('S')
      const path = fields.slice(type === '1' ? 8 : 9).join(' ')
      const oldPath = type === '2' ? records[++i] : undefined
      const extra = submodule ? { submodule } : {}
      if (x !== '.') {
        status.staged.push({ path, status: x as FileStatus, ...(renamed(x) && { oldPath }), ...extra })
      }
      if (y !== '.') {
        status.unstaged.push({ path, status: y as FileStatus, ...(renamed(y) && { oldPath }), ...extra })
      }
    } else if (type === 'u') {
      const fields = record.split(' ')
      status.conflicts.push({ code: fields[1] as ConflictCode, path: fields.slice(10).join(' ') })
    } else if (type === '?') {
      status.unstaged.push({ path: record.slice(2), status: '?' })
    }
  }
  return status
}

/** Combines `--name-status -z` and `--numstat -z` output for the same diff. */
export function parseFileChanges(nameStatus: string, numstat: string): FileChange[] {
  const files: FileChange[] = []
  const names = nameStatus.split('\0')
  for (let i = 0; i < names.length - 1; ) {
    const code = names[i++]!
    const status = code[0] as FileStatus
    if (status === 'R' || status === 'C') {
      const oldPath = names[i++]!
      files.push({ status, oldPath, path: names[i++]! })
    } else files.push({ status, path: names[i++]! })
  }

  const counts = new Map<string, { additions?: number; deletions?: number; binary?: boolean }>()
  const stats = numstat.split('\0')
  for (let i = 0; i < stats.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(stats[i]!)
    if (!match) continue
    let path = match[3]!
    if (!path) {
      path = stats[i + 2]!
      i += 2
    }
    counts.set(
      path,
      match[1] === '-' ? { binary: true } : { additions: Number(match[1]), deletions: Number(match[2]) }
    )
  }
  return files.map((file) => ({ ...file, ...counts.get(file.path) }))
}

export function parseBlame(output: string): BlameLine[] {
  const commits = new Map<string, { author: string; date: number; summary: string }>()
  const lines: BlameLine[] = []
  let sha = ''
  let line = 0
  let current = { author: '', date: 0, summary: '' }
  for (const row of output.split('\n')) {
    if (row.startsWith('\t')) {
      lines.push({ sha, line, text: row.slice(1), ...current })
      continue
    }
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(row)
    if (header) {
      sha = header[1]!
      line = Number(header[2])
      current = commits.get(sha) ?? { author: '', date: 0, summary: '' }
      commits.set(sha, current)
    } else if (row.startsWith('author ')) current.author = row.slice(7)
    else if (row.startsWith('author-time ')) current.date = Number(row.slice(12))
    else if (row.startsWith('summary ')) current.summary = row.slice(8)
  }
  return lines
}

export function parseReflog(output: string): ReflogEntry[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      const [sha, date, message] = line.split('\0')
      return { sha: sha!, selector: `HEAD@{${index}}`, date: Number(date), message: message ?? '' }
    })
}
