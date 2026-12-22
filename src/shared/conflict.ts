import { CONFLICT_MARKER_SIZE } from './types'

export type MergeSegment =
  | { kind: 'common'; lines: string[] }
  | { kind: 'conflict'; id: number; ours: string[]; base: string[]; theirs: string[] }

export interface ConflictPick {
  side: 'ours' | 'theirs'
  line: number
}

/** Splits `git merge-file --diff3` output into common and conflicting parts. */
export function parseConflicts(text: string, size = CONFLICT_MARKER_SIZE): MergeSegment[] {
  const open = '<'.repeat(size)
  const base = '|'.repeat(size)
  const middle = '='.repeat(size)
  const close = '>'.repeat(size)
  const segments: MergeSegment[] = []
  let common: string[] = []
  let conflict: Extract<MergeSegment, { kind: 'conflict' }> | null = null
  let side: 'ours' | 'base' | 'theirs' = 'ours'
  let id = 0

  for (const line of text.split('\n')) {
    if (!conflict && line.startsWith(open)) {
      if (common.length) segments.push({ kind: 'common', lines: common })
      common = []
      conflict = { kind: 'conflict', id: id++, ours: [], base: [], theirs: [] }
      side = 'ours'
    } else if (conflict && line.startsWith(base)) side = 'base'
    else if (conflict && line.trimEnd() === middle) side = 'theirs'
    else if (conflict && line.startsWith(close)) {
      segments.push(conflict)
      conflict = null
    } else if (conflict) conflict[side].push(line)
    else common.push(line)
  }
  if (conflict) segments.push(conflict)
  if (common.length) segments.push({ kind: 'common', lines: common })
  return segments
}

/** Joins the segments using the picked lines, in the order they were picked. */
export function resolveConflicts(segments: MergeSegment[], picks: Record<number, ConflictPick[]>): string {
  const lines: string[] = []
  for (const segment of segments) {
    if (segment.kind === 'common') lines.push(...segment.lines)
    else for (const pick of picks[segment.id] ?? []) lines.push(segment[pick.side][pick.line] ?? '')
  }
  return lines.join('\n')
}
