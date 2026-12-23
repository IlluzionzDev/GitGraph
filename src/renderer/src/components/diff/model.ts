import { changedRanges, lineKey, type FileDiff, type LineKey, type Range } from '../../../../shared/diff'

type Row =
  | { kind: 'hunk'; hunk: number }
  | { kind: 'line'; hunk: number; index: number }
  | { kind: 'pair'; hunk: number; left: number | null; right: number | null }

export interface Model {
  rows: Row[]
  /** First row of each group of changes. */
  changes: { start: number; end: number }[]
  /** For each changed line, the line it replaced or was replaced by. */
  partners: Map<LineKey, number>
  width: number
}

export function buildModel(diff: FileDiff, split: boolean, fullFile: boolean, tabSize: number): Model {
  const rows: Row[] = []
  const changes: Model['changes'] = []
  const partners = new Map<LineKey, number>()
  let width = 0
  diff.hunks.forEach((hunk, h) => {
    if (!fullFile) rows.push({ kind: 'hunk', hunk: h })
    const { lines } = hunk
    for (const { text } of lines) {
      const tabs = text.includes('\t') ? text.split('\t').length - 1 : 0
      width = Math.max(width, text.length + tabs * (tabSize - 1))
    }
    let i = 0
    while (i < lines.length) {
      if (lines[i]!.kind === 'context') {
        rows.push(split ? { kind: 'pair', hunk: h, left: i, right: i } : { kind: 'line', hunk: h, index: i })
        i++
        continue
      }
      const start = rows.length
      const removed: number[] = []
      const added: number[] = []
      for (; i < lines.length && lines[i]!.kind !== 'context'; i++) (lines[i]!.kind === 'del' ? removed : added).push(i)
      for (let n = 0; n < Math.min(removed.length, added.length); n++) {
        partners.set(lineKey(h, removed[n]!), added[n]!)
        partners.set(lineKey(h, added[n]!), removed[n]!)
      }
      if (split) {
        for (let n = 0; n < Math.max(removed.length, added.length); n++) {
          rows.push({ kind: 'pair', hunk: h, left: removed[n] ?? null, right: added[n] ?? null })
        }
      } else for (const index of [...removed, ...added]) rows.push({ kind: 'line', hunk: h, index })
      changes.push({ start, end: rows.length })
    }
  })
  return { rows, changes, partners, width }
}

/** Finds which characters changed in a line. Works them out on demand, for the lines that come into view. */
export function markFinder(diff: FileDiff, partners: Model['partners']): (hunk: number, index: number) => Range[] | undefined {
  const marks = new Map<LineKey, Range[] | undefined>()
  return (hunk, index) => {
    const key = lineKey(hunk, index)
    if (marks.has(key)) return marks.get(key)
    const partner = partners.get(key)
    if (partner === undefined) return undefined
    const lines = diff.hunks[hunk]!.lines
    const isOld = lines[index]!.kind === 'del'
    const [a, b] = isOld ? [index, partner] : [partner, index]
    const found = changedRanges(lines[a]!.text, lines[b]!.text)
    marks.set(lineKey(hunk, a), found?.before)
    marks.set(lineKey(hunk, b), found?.after)
    return isOld ? found?.before : found?.after
  }
}
