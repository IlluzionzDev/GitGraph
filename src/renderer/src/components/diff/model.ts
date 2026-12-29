import { changedRanges, lineKey, type FileDiff, type LineKey, type Range } from '../../../../shared/diff'
import type { DiffSide, LineRange } from '../../../../shared/provider'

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

// ---- Comments --------------------------------------------------------------------------------------

/** One line on one side of a diff. */
export interface Spot {
  hunk: number
  index: number
  side: DiffSide
}

/** GitHub only takes comments this close to a change. */
const REACH = 3

/** Finds lines by their number, and says which of them can be commented on. */
export function lineFinder(diff: FileDiff, rows: Row[]) {
  const spots = new Map<string, Spot>()
  const near = new Set<LineKey>()
  diff.hunks.forEach(({ lines }, hunk) => {
    let last = -Infinity
    lines.forEach(({ kind, oldLine, newLine }, index) => {
      if (kind !== 'add') spots.set(`old:${oldLine}`, { hunk, index, side: 'old' })
      if (kind !== 'del') spots.set(`new:${newLine}`, { hunk, index, side: 'new' })
      if (kind !== 'context') {
        for (let i = Math.max(0, index - REACH, last + 1); i < index; i++) near.add(lineKey(hunk, i))
        last = index
      }
      if (index - last <= REACH) near.add(lineKey(hunk, index))
    })
  })
  const rowOf = new Map<LineKey, number>()
  rows.forEach((row, i) => {
    if (row.kind === 'line') rowOf.set(lineKey(row.hunk, row.index), i)
    else if (row.kind === 'pair') for (const index of [row.left, row.right]) if (index !== null) rowOf.set(lineKey(row.hunk, index), i)
  })
  const find = (side: DiffSide, line: number | null): Spot | null => spots.get(`${side}:${line}`) ?? null
  return {
    find,
    canComment: (hunk: number, index: number): boolean => near.has(lineKey(hunk, index)),
    /** The row that shows a line. -1 is above all of them, for lines that are not in the diff. */
    rowOf: (side: DiffSide, line: number | null): number => {
      const spot = find(side, line)
      return spot ? (rowOf.get(lineKey(spot.hunk, spot.index)) ?? -1) : -1
    }
  }
}

/** The lines between two spots, whichever comes first. Null when they are too far apart to be one comment. */
export function rangeBetween(diff: FileDiff, a: Spot, b: Spot): LineRange | null {
  if (a.hunk !== b.hunk) return null
  const [first, last] = a.index <= b.index ? [a, b] : [b, a]
  const numberOf = ({ hunk, index, side }: Spot): number | null => {
    const line = diff.hunks[hunk]!.lines[index]!
    return side === 'old' ? line.oldLine : line.newLine
  }
  const [startLine, line] = [numberOf(first), numberOf(last)]
  return startLine === null || line === null ? null : { startSide: first.side, startLine, side: last.side, line }
}
