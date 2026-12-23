import type {
  BlameLine,
  Commit,
  ConflictCode,
  FileChange,
  FileStatus,
  HeadInfo,
  ReflogEntry,
  RefInfo,
  RemoteInfo,
  StashInfo,
  SubmoduleInfo,
  WorkingStatus,
  WorktreeInfo
} from '../../shared/types'

export const LOG_FORMAT = '%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ct%x00%s'
export const LOG_FIELDS = 8
/** Adds the committer's email address and the whole message. */
export const DETAIL_FORMAT = `${LOG_FORMAT}%x00%ce%x00%B`
export const DETAIL_FIELDS = 10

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

/** Fields that git can list without opening any objects. */
export const REF_LIST_FORMAT = ['%(refname)', '%(objectname)', '%(upstream)', '%(symref)', '%(worktreepath)'].join('%00')
export const REF_FORMAT = [
  REF_LIST_FORMAT,
  '%(objecttype)',
  '%(*objecttype)',
  '%(*objectname)',
  '%(upstream:track)',
  '%(creatordate:unix)'
].join('%00')

export function parseRefs(output: string, remotes: string[]): RefInfo[] {
  const refs: RefInfo[] = []
  // Longest first, so a remote called "a/b" wins over one called "a".
  const names = remotes.toSorted((a, b) => b.length - a.length)
  for (const line of output.split('\n')) {
    if (!line) continue
    const [full, object, upstream, symref, worktree, type, peeledType, peeled, track, date] = line.split('\0') as string[] & { length: 10 }
    if (symref || (type !== 'commit' && peeledType !== 'commit')) continue
    const base = {
      full: full!,
      sha: peeledType === 'commit' ? peeled! : object!,
      ahead: Number(/ahead (\d+)/.exec(track!)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track!)?.[1] ?? 0),
      date: Number(date) || 0
    }
    if (base.full.startsWith('refs/heads/')) {
      refs.push({
        ...base,
        kind: 'local',
        name: base.full.slice(11),
        ...(upstream && { upstream: upstream.replace(/^refs\/(remotes|heads)\//, '') }),
        ...(track!.includes('gone') && { upstreamGone: true }),
        ...(worktree && { worktree })
      })
    } else if (base.full.startsWith('refs/remotes/')) {
      const name = base.full.slice(13)
      const remote = names.find((r) => name.startsWith(`${r}/`)) ?? name.split('/')[0]!
      refs.push({ ...base, kind: 'remote', name, remote })
    } else if (base.full.startsWith('refs/tags/')) {
      refs.push({ ...base, kind: 'tag', name: base.full.slice(10) })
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

/** Reads the branch headers of `git status --porcelain=v2 -z --branch`. */
export function parseHead(output: string): HeadInfo {
  const header = (name: string): string => new RegExp(`(?:^|\\0)# branch\\.${name} ([^\\0]*)`).exec(output)?.[1] ?? ''
  const sha = header('oid')
  const branch = header('head')
  const detached = branch === '(detached)'
  return { sha: sha === '(initial)' ? null : sha, branch: detached ? null : branch, detached }
}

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

/** Parses the records of `--raw --numstat -z`, which lists every file twice: how it changed, then how much. */
export function parseFileChanges(records: string[]): FileChange[] {
  const files = new Map<string, FileChange>()
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!
    const change = /^\n?:\S+ \S+ \S+ \S+ ([A-Z])\d*$/.exec(record)
    if (change) {
      const status = change[1] as FileStatus
      const oldPath = renamed(status) ? records[++i]! : undefined
      const path = records[++i]!
      files.set(path, { path, status, ...(oldPath !== undefined && { oldPath }) })
      continue
    }
    const counts = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(record)
    if (!counts) continue
    // A renamed file has its two names in records of their own.
    if (!counts[3]) i += 2
    const file = files.get(counts[3] || records[i]!)
    if (!file) continue
    if (counts[1] === '-') file.binary = true
    else Object.assign(file, { additions: Number(counts[1]), deletions: Number(counts[2]) })
  }
  return [...files.values()]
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
