/** Unified diff parsing, partial patch building and intra-line change detection. */

export type DiffLineKind = 'context' | 'add' | 'del'

export interface DiffLine {
  kind: DiffLineKind
  text: string
  oldLine: number | null
  newLine: number | null
  /** The file ends here without a trailing newline. */
  noNewline?: boolean
}

export interface DiffHunk {
  header: string
  section: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: DiffLine[]
}

export interface FileDiff {
  oldPath: string | null
  newPath: string | null
  oldMode: string | null
  newMode: string | null
  isNew: boolean
  isDeleted: boolean
  binary: boolean
  hunks: DiffHunk[]
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

/** Parses the first file in a patch. */
export function parseDiff(patch: string): FileDiff {
  const diff: FileDiff = {
    oldPath: null,
    newPath: null,
    oldMode: null,
    newMode: null,
    isNew: false,
    isDeleted: false,
    binary: false,
    hunks: []
  }
  const lines = patch.split('\n')
  if (lines.at(-1) === '') lines.pop()

  let hunk: DiffHunk | null = null
  let oldLine = 0
  let newLine = 0
  let oldLeft = 0
  let newLeft = 0
  let files = 0

  for (const line of lines) {
    if (hunk && (oldLeft > 0 || newLeft > 0 || line.startsWith('\\'))) {
      const marker = line[0]
      const text = line.slice(1)
      if (marker === '+') {
        hunk.lines.push({ kind: 'add', text, oldLine: null, newLine: newLine++ })
        newLeft--
        continue
      }
      if (marker === '-') {
        hunk.lines.push({ kind: 'del', text, oldLine: oldLine++, newLine: null })
        oldLeft--
        continue
      }
      if (marker === '\\') {
        const last = hunk.lines.at(-1)
        if (last) last.noNewline = true
        continue
      }
      hunk.lines.push({ kind: 'context', text, oldLine: oldLine++, newLine: newLine++ })
      oldLeft--
      newLeft--
      continue
    }

    const match = HUNK.exec(line)
    if (match) {
      oldLine = Number(match[1])
      newLine = Number(match[3])
      oldLeft = match[2] === undefined ? 1 : Number(match[2])
      newLeft = match[4] === undefined ? 1 : Number(match[4])
      hunk = {
        header: line,
        section: match[5] ?? '',
        oldStart: oldLine,
        oldCount: oldLeft,
        newStart: newLine,
        newCount: newLeft,
        lines: []
      }
      diff.hunks.push(hunk)
      continue
    }

    hunk = null
    if (line.startsWith('diff --git ')) {
      if (++files > 1) break
    } else if (line.startsWith('--- ')) diff.oldPath = stripPrefix(line.slice(4))
    else if (line.startsWith('+++ ')) diff.newPath = stripPrefix(line.slice(4))
    else if (line.startsWith('new file mode ')) {
      diff.isNew = true
      diff.newMode = line.slice(14).trim()
    } else if (line.startsWith('deleted file mode ')) {
      diff.isDeleted = true
      diff.oldMode = line.slice(18).trim()
    } else if (line.startsWith('old mode ')) diff.oldMode = line.slice(9).trim()
    else if (line.startsWith('new mode ')) diff.newMode = line.slice(9).trim()
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') diff.binary = true
  }
  return diff
}

function stripPrefix(path: string): string | null {
  const clean = path.replace(/\t$/, '')
  if (clean === '/dev/null') return null
  return clean.replace(/^[ab]\//, '')
}

/** Identifies a line as `hunkIndex:lineIndex`. */
export type LineKey = `${number}:${number}`

export const lineKey = (hunk: number, line: number): LineKey => `${hunk}:${line}`

/** Every changed line of one hunk. */
export function hunkKeys(diff: FileDiff, hunk: number): Set<LineKey> {
  const keys = new Set<LineKey>()
  diff.hunks[hunk]?.lines.forEach((line, i) => {
    if (line.kind !== 'context') keys.add(lineKey(hunk, i))
  })
  return keys
}

/**
 * Builds a patch holding only the selected lines.
 *
 * With `reverse`, the patch is meant for `git apply --reverse` (unstaging and discarding), so the
 * unselected lines have to match the new side of the diff instead of the old side.
 */
export function buildPatch(
  diff: FileDiff,
  path: string,
  selected: ReadonlySet<LineKey>,
  reverse: boolean
): string | null {
  const body: string[] = []
  let delta = 0
  let everythingSelected = true

  diff.hunks.forEach((hunk, h) => {
    const out: PatchLine[] = []
    let oldCount = 0
    let newCount = 0
    let changed = false

    hunk.lines.forEach((line, i) => {
      const isSelected = line.kind !== 'context' && selected.has(lineKey(h, i))
      let marker: ' ' | '+' | '-'
      if (line.kind === 'context') marker = ' '
      else if (isSelected) {
        marker = line.kind === 'add' ? '+' : '-'
        changed = true
      } else {
        everythingSelected = false
        const keep = reverse ? line.kind === 'add' : line.kind === 'del'
        if (!keep) return
        marker = ' '
      }
      if (marker !== '+') oldCount++
      if (marker !== '-') newCount++
      out.push({ marker, text: line.text, noNewline: line.noNewline === true })
    })

    if (!changed) return
    // A side with no lines starts at the line before it, so shift by one when a count drops to zero
    // or stops being zero compared with the original hunk.
    let oldStart: number
    let newStart: number
    if (reverse) {
      newStart = hunk.newStart
      const firstOld = (newCount === 0 ? newStart + 1 : newStart) - delta
      oldStart = oldCount === 0 ? firstOld - 1 : firstOld
    } else {
      oldStart = hunk.oldStart
      const firstNew = (oldCount === 0 ? oldStart + 1 : oldStart) + delta
      newStart = newCount === 0 ? firstNew - 1 : firstNew
    }
    delta += newCount - oldCount
    body.push(`@@ -${Math.max(0, oldStart)},${oldCount} +${Math.max(0, newStart)},${newCount} @@`, ...writeLines(out))
  })

  if (body.length === 0) return null

  // A partial patch of a new or deleted file is an edit of that file, except when it creates the
  // file in the index (staging part of an untracked file).
  const creates = diff.isNew && (!reverse || everythingSelected)
  const deletes = diff.isDeleted && (reverse || everythingSelected)
  const a = quotePath(`a/${path}`)
  const b = quotePath(`b/${path}`)
  const header = [`diff --git ${a} ${b}`]
  if (creates) header.push(`new file mode ${diff.newMode ?? '100644'}`, '--- /dev/null', `+++ ${b}`)
  else if (deletes) header.push(`deleted file mode ${diff.oldMode ?? '100644'}`, `--- ${a}`, '+++ /dev/null')
  else header.push(`--- ${a}`, `+++ ${b}`)
  // Git ends unquoted names containing spaces with a tab so the name's end is unambiguous.
  for (let i = 1; i < header.length; i++) {
    const line = header[i]!
    if (/^(---|\+\+\+) [ab]\/.* /.test(line)) header[i] = `${line}\t`
  }

  return [...header, ...body, ''].join('\n')
}

interface PatchLine {
  marker: ' ' | '+' | '-'
  text: string
  noNewline: boolean
}

const NO_NEWLINE = '\\ No newline at end of file'

function writeLines(lines: PatchLine[]): string[] {
  const lastOf = (side: '-' | '+'): number => lines.findLastIndex(({ marker }) => marker !== (side === '-' ? '+' : '-'))
  const [lastOld, lastNew] = [lastOf('-'), lastOf('+')]
  return lines.flatMap(({ marker, text, noNewline }, i) => {
    if (!noNewline) return [marker + text]
    // Lines that were left out can put others after the end of the file, which then needs a line break.
    if (marker === ' ' && i === lastOld && i !== lastNew) return [`-${text}`, NO_NEWLINE, `+${text}`]
    if (marker === ' ' && i === lastNew && i !== lastOld) return [`-${text}`, `+${text}`, NO_NEWLINE]
    return i === (marker === '-' ? lastOld : lastNew) ? [marker + text, NO_NEWLINE] : [marker + text]
  })
}

function quotePath(path: string): string {
  if (!/["\\\t\n\r]/.test(path)) return path
  const escaped = path
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
  return `"${escaped}"`
}

export type Range = [start: number, end: number]

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu

/**
 * Finds the changed character ranges between two versions of a line. Returns null when the lines
 * have too little in common for highlighting parts of them to help.
 */
export function changedRanges(before: string, after: string): { before: Range[]; after: Range[] } | null {
  if (before === after || before.length > 2000 || after.length > 2000) return null
  const a = before.match(TOKEN) ?? []
  const b = after.match(TOKEN) ?? []

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const keepA = a.map((_, i) => i < start || i >= endA)
  const keepB = b.map((_, i) => i < start || i >= endB)
  const n = endA - start
  const m = endB - start

  if (n > 0 && m > 0 && n * m <= 40_000) {
    const width = m + 1
    const table = new Uint16Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] =
          a[start + i] === b[start + j]
            ? table[(i + 1) * width + j + 1]! + 1
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        keepA[start + i++] = true
        keepB[start + j++] = true
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++
      else j++
    }
  }

  const common = a.reduce((sum, token, i) => sum + (keepA[i] && token.trim() ? token.length : 0), 0)
  const longest = Math.max(before.trim().length, after.trim().length)
  if (longest > 0 && common / longest < 0.3) return null
  return { before: toRanges(a, keepA), after: toRanges(b, keepB) }
}

function toRanges(tokens: string[], keep: boolean[]): Range[] {
  const ranges: Range[] = []
  let position = 0
  tokens.forEach((token, i) => {
    const end = position + token.length
    if (!keep[i]) {
      const last = ranges.at(-1)
      if (last && last[1] === position) last[1] = end
      else ranges.push([position, end])
    }
    position = end
  })
  return ranges
}
