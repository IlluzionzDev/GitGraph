import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HeadInfo, OperationKind, OperationState, RefInfo } from '../../shared/types'

const HEADS = [
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert']
] as const

/** Says which operation has stopped part way, from the files that git leaves behind. */
export function operationInProgress(gitDir: string): OperationKind | null {
  const has = (...parts: string[]): boolean => existsSync(join(gitDir, ...parts))
  if (has('rebase-merge')) return 'rebase'
  if (has('rebase-apply')) return has('rebase-apply', 'applying') ? 'am' : 'rebase'
  return HEADS.find(([file]) => has(file))?.[1] ?? null
}

/**
 * Tells operations apart by where they started, so that one which goes on in a terminal is still the
 * same one, and a new one is not taken for the old. Returns null when there is none.
 */
export async function operationId(gitDir: string, head: string | null): Promise<string | null> {
  const kind = operationInProgress(gitDir)
  if (!kind) return null
  const read = (file: string): Promise<string | null> => readFile(join(gitDir, file), 'utf8').catch(() => null)
  const start =
    (await read('rebase-merge/orig-head')) ?? (await read('rebase-apply/orig-head')) ?? (await read('sequencer/head'))
  if (start) return `${kind} ${start.trim()}`
  // Without a list of commits to go through, HEAD stays where it is until the operation is over.
  const source = HEADS.find((entry) => entry[1] === kind)?.[0]
  return `${kind} ${head} ${source ? await read(source) : ''}`
}

/** Describes the operation in progress, with names for both of its sides. */
export async function readOperation(gitDir: string, head: HeadInfo, refs: RefInfo[]): Promise<OperationState | null> {
  const kind = operationInProgress(gitDir)
  if (!kind) return null
  const file = async (...parts: string[]): Promise<string | null> => {
    try {
      return (await readFile(join(gitDir, ...parts), 'utf8')).trim()
    } catch {
      return null
    }
  }
  const label = (sha: string | null | undefined): string => {
    if (!sha) return 'incoming'
    const ref = refs.find((r) => r.sha === sha && r.kind !== 'tag') ?? refs.find((r) => r.sha === sha)
    return ref?.name ?? sha.slice(0, 7)
  }
  const current = head.branch ?? head.sha?.slice(0, 7) ?? 'HEAD'
  if (kind === 'am') return { kind, ours: current, theirs: 'patch' }

  const message = (await file('MERGE_MSG'))?.replace(/^#.*\n?/gm, '').trim()
  if (kind !== 'rebase') {
    const source = HEADS.find((entry) => entry[1] === kind)![0]
    const sha = (await file(source))?.split('\n')[0]
    return { kind, ours: current, theirs: label(sha), ...(message && { message }) }
  }
  const merge = existsSync(join(gitDir, 'rebase-merge'))
  const dir = merge ? 'rebase-merge' : 'rebase-apply'
  const [step, total, name, onto, stopped] = await Promise.all([
    file(dir, merge ? 'msgnum' : 'next'),
    file(dir, merge ? 'end' : 'last'),
    file(dir, 'head-name'),
    file(dir, 'onto'),
    file(dir, 'stopped-sha')
  ])
  const branch = name?.replace('refs/heads/', '') ?? current
  return {
    kind,
    step: Number(step) || 1,
    total: Number(total) || 1,
    ours: label(onto),
    theirs: stopped ? `${branch} (${stopped.slice(0, 7)})` : branch,
    ...(message && { message })
  }
}
