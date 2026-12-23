import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type { CommitDetails, DiffOptions, DiffPayload, DiffSource, FileChange } from '../../shared/types'
import { runGit, safeRef, type RunResult } from './exec'
import { DETAIL_FIELDS, DETAIL_FORMAT, parseCommitFields, parseFileChanges } from './parsers'
import { inside } from './paths'

const CHANGES = ['-r', '-M', '-z', '--raw', '--numstat', '--no-textconv']

/** Reads a commit's message and files. `isStash` says whether a commit is a stash. */
export async function readCommit(cwd: string, sha: string, isStash: (sha: string) => boolean): Promise<CommitDetails> {
  const { stdout } = await runGit(
    // Merges are compared with their first parent, whatever the user's settings say.
    ['-c', 'log.showRoot=true', '-c', 'log.diffMerges=separate', 'log', '-1', '-m', '--first-parent', ...CHANGES, `--format=${DETAIL_FORMAT}`, safeRef(sha), '--'],
    { cwd }
  )
  const fields = stdout.split('\0')
  const commit = parseCommitFields(fields)
  const message = (fields[9] ?? '').trimEnd()
  const newline = message.indexOf('\n')
  const files = parseFileChanges(fields.slice(DETAIL_FIELDS))
  // The third parent of a stash holds its untracked files.
  const stashTree = commit.parents.length === 3 && isStash(commit.sha) ? commit.parents[2]! : null
  if (stashTree) for (const file of await readRangeFiles(cwd, null, stashTree)) files.push({ ...file, stashTree })
  return {
    ...commit,
    committerEmail: fields[8] ?? '',
    body: newline === -1 ? '' : message.slice(newline + 1).trim(),
    files
  }
}

const SIGNATURES: Record<string, string> = {
  G: 'Good signature',
  U: 'Good signature, unknown trust',
  B: 'Bad signature',
  X: 'Expired signature',
  Y: 'Expired key',
  R: 'Revoked key',
  E: 'Signature cannot be checked'
}

/** Checks a commit's signature, which can start another program and take a while. */
export async function readSignature(cwd: string, sha: string): Promise<string | null> {
  const { stdout } = await runGit(['log', '-1', '--format=%G?%x00%GS', safeRef(sha), '--'], { cwd })
  const [code = '', signer = ''] = stdout.trim().split('\0')
  const text = SIGNATURES[code]
  return text ? (signer ? `${text} by ${signer}` : text) : null
}

/** Files changed between two commits. A null `from` means the empty tree. */
export async function readRangeFiles(cwd: string, from: string | null, to: string): Promise<FileChange[]> {
  const range = from ? [safeRef(from), safeRef(to)] : ['--root', safeRef(to)]
  const { stdout } = await runGit(['diff-tree', ...CHANGES, '--no-commit-id', ...range], { cwd })
  return parseFileChanges(stdout.split('\0'))
}

export async function readPatch(cwd: string, sha: string): Promise<Uint8Array> {
  return (await runGit(['format-patch', '-1', '--stdout', safeRef(sha)], { cwd })).buffer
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

type Blob = { spec: string } | { file: string } | null

async function readBlob(cwd: string, blob: Blob, limit: number): Promise<Buffer | 'too-large' | null> {
  if (!blob) return null
  try {
    if ('file' in blob) {
      const info = await stat(blob.file)
      if (!info.isFile()) return null
      return info.size > limit ? 'too-large' : await readFile(blob.file)
    }
    const result = await runGit(['cat-file', 'blob', blob.spec], { cwd, maxBytes: limit })
    return result.truncated ? 'too-large' : result.buffer
  } catch {
    return null
  }
}

interface Sides {
  args: string[]
  before: Blob
  after: Blob
  okCodes?: number[]
}

/** Works out which git command shows a diff, and where the two versions of the file are. */
function sidesOf(cwd: string, source: DiffSource, flags: string[]): Sides {
  const { path } = source
  const oldPath = 'oldPath' in source && source.oldPath ? source.oldPath : path
  const paths = oldPath === path ? [path] : [oldPath, path]
  switch (source.kind) {
    case 'unstaged': {
      const after = { file: inside(cwd, path) }
      if (!source.untracked) return { args: ['diff', ...flags, '--', path], before: { spec: `:0:${path}` }, after }
      // This command says there are differences with an exit code of 1.
      return { args: ['diff', '--no-index', ...flags, '--', '/dev/null', path], before: null, after, okCodes: [0, 1] }
    }
    case 'staged':
      return {
        args: ['diff', '--cached', ...flags, '--', ...paths],
        before: { spec: `HEAD:${oldPath}` },
        after: { spec: `:0:${path}` }
      }
    default: {
      const from = source.kind === 'range' ? safeRef(source.from) : source.parent && safeRef(source.parent)
      const to = safeRef(source.kind === 'range' ? source.to : source.sha)
      return {
        args: ['diff-tree', '-r', '-p', '--no-commit-id', ...flags, ...(from ? [from, to] : ['--root', to]), '--', ...paths],
        before: from ? { spec: `${from}:${oldPath}` } : null,
        after: { spec: `${to}:${path}` }
      }
    }
  }
}

export async function readDiff(cwd: string, source: DiffSource, options: DiffOptions): Promise<DiffPayload> {
  const flags = ['--no-ext-diff', '--no-textconv', '--no-color', '-M']
  if (options.ignoreWhitespace) flags.push('-w')
  flags.push(options.fullFile ? '-U1000000' : '-U3')
  const { args, before, after, okCodes = [0] } = sidesOf(cwd, source, flags)
  const mime = IMAGE_TYPES[extname(source.path).toLowerCase()]
  const limit = mime ? MAX_IMAGE : MAX_TEXT

  // Both versions are nearly always needed, so read them while git works out the diff.
  const [result, old, current] = await Promise.all([
    runGit(args, { cwd, okCodes, ...(!options.force && { maxBytes: MAX_PATCH }) }),
    readBlob(cwd, before, limit),
    readBlob(cwd, after, limit)
  ])
  const binary = isBinaryPatch(result)
  type Content = Awaited<ReturnType<typeof readBlob>>
  const text = (data: Content): string | null =>
    data && data !== 'too-large' && !binary && !result.truncated && data.length <= MAX_TEXT ? data.toString('utf8') : null
  const url = (data: Content): string | null =>
    data && data !== 'too-large' && data.length > 0 ? `data:${mime};base64,${data.toString('base64')}` : null
  return {
    patch: result.truncated ? '' : result.stdout,
    oldText: text(old),
    newText: text(current),
    binary,
    tooLarge: result.truncated,
    // Leaving one version out would look as if the file had not existed.
    ...(mime && old !== 'too-large' && current !== 'too-large' && { image: { before: url(old), after: url(current) } })
  }
}

const isBinaryPatch = ({ buffer }: RunResult): boolean =>
  /^(Binary files |GIT binary patch)/m.test(buffer.toString('utf8', 0, 4000))
