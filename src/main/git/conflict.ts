import { isUtf8 } from 'node:buffer'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONFLICT_MARKER_SIZE, type ConflictCode, type ConflictContent } from '../../shared/types'
import { gitError, runGit } from './exec'

/** Which sides of a conflict have the file: the common ancestor, ours and theirs. */
const CODES: Record<string, ConflictCode> = {
  '1': 'DD',
  '2': 'AU',
  '3': 'UA',
  '12': 'UD',
  '13': 'DU',
  '23': 'AA',
  '123': 'UU'
}
const SUBMODULE = '160000'
const LINK = '120000'

export interface ConflictSide {
  mode: string
  object: string
}

export interface ConflictSides {
  base?: ConflictSide
  ours?: ConflictSide
  theirs?: ConflictSide
  code: ConflictCode
  /** Submodules and links have no text to merge. */
  kind: 'file' | 'submodule' | 'link'
}

/** Paths of all files with conflicts. */
export async function conflictedPaths(cwd: string): Promise<string[]> {
  const { stdout } = await runGit(['ls-files', '--unmerged', '-z'], { cwd })
  return [...new Set(stdout.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1)))]
}

export async function readSides(cwd: string, path: string): Promise<ConflictSides> {
  const { stdout } = await runGit(['ls-files', '--unmerged', '-z', '--', path], { cwd })
  const stages = new Map<string, ConflictSide>()
  for (const entry of stdout.split('\0')) {
    const match = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]*)$/.exec(entry)
    if (match?.[4] === path) stages.set(match[3]!, { mode: match[1]!, object: match[2]! })
  }
  const code = CODES[[...stages.keys()].toSorted().join('')]
  if (!code) throw gitError(`${path} no longer has conflicts`)
  const has = (mode: string): boolean => [...stages.values()].some((side) => side.mode === mode)
  const [base, ours, theirs] = [stages.get('1'), stages.get('2'), stages.get('3')]
  return {
    code,
    kind: has(SUBMODULE) ? 'submodule' : has(LINK) ? 'link' : 'file',
    ...(base && { base }),
    ...(ours && { ours }),
    ...(theirs && { theirs })
  }
}

export async function readConflict(cwd: string, path: string): Promise<ConflictContent> {
  const { kind, code, ...sides } = await readSides(cwd, path)
  const content = { path, code, merged: '', hasOurs: Boolean(sides.ours), hasTheirs: Boolean(sides.theirs) }
  if (kind !== 'file') return { ...content, kind }

  const read = async (side: ConflictSide | undefined): Promise<Buffer | null> =>
    side ? (await runGit(['cat-file', 'blob', side.object], { cwd })).buffer : null
  const [base, ours, theirs] = await Promise.all([read(sides.base), read(sides.ours), read(sides.theirs)])
  const files = [base, ours, theirs].filter((data) => data !== null)
  if (files.some((data) => data.subarray(0, 8000).includes(0))) return { ...content, kind: 'binary' }
  if (!files.every((data) => isUtf8(data))) return { ...content, kind: 'encoding' }
  if (!ours || !theirs) return { ...content, kind: 'text' }

  const dir = await mkdtemp(join(tmpdir(), 'gitgraph-merge-'))
  try {
    const names = [join(dir, 'ours'), join(dir, 'base'), join(dir, 'theirs')] as const
    await Promise.all([writeFile(names[0], ours), writeFile(names[1], base ?? ''), writeFile(names[2], theirs)])
    // The exit code is the number of conflicts, or 255 on failure.
    const result = await runGit(
      ['merge-file', '-p', '--diff3', `--marker-size=${CONFLICT_MARKER_SIZE}`, '-L', 'ours', '-L', 'base', '-L', 'theirs', ...names],
      { cwd, okCodes: Array.from({ length: 128 }, (_, i) => i) }
    )
    // The markers add a line break at the end, also when neither version has one.
    const ends = [ours, theirs].some((data) => data.at(-1) === 0x0a)
    return { ...content, kind: 'text', merged: ends ? result.stdout : result.stdout.replace(/\n$/, '') }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
