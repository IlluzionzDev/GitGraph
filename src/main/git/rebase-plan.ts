import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RebaseStep } from '../../shared/types'
import { gitError, safeRef } from './exec'

/** Quotes a path for the shell that git runs editors and `exec` lines with. */
const quote = (path: string): string => `'${path.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`

/**
 * Writes the to-do list for an interactive rebase, and one file for each new message. Returns the
 * "editor" that hands the list to git.
 */
export async function writeRebasePlan(dir: string, steps: RebaseStep[]): Promise<string> {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })

  const todo: string[] = []
  const dropped: string[] = []
  let files = 0
  // Messages are set by amending after the commit is made, which needs no editor.
  const rename = async (message: string | undefined): Promise<void> => {
    if (message === undefined) return
    const file = join(dir, `message-${files++}`)
    await writeFile(file, `${message.trim()}\n`)
    todo.push(`exec git commit --amend --no-verify -q -F ${quote(file)}`)
  }
  /** The message for a commit and everything squashed into it. */
  let combined: string | undefined
  for (const step of steps) {
    const sha = safeRef(step.sha)
    if (step.action === 'drop') {
      dropped.push(`drop ${sha}`)
      continue
    }
    if (step.action === 'squash' || step.action === 'fixup') {
      if (todo.length === 0) throw gitError('The first commit cannot be squashed. There is nothing before it.')
      todo.push(`fixup ${sha}`)
      if (step.action === 'squash') combined = step.message ?? combined
      continue
    }
    await rename(combined)
    combined = undefined
    todo.push(`${step.action === 'edit' ? 'edit' : 'pick'} ${sha}`)
    if (step.action === 'reword') await rename(step.message)
  }
  await rename(combined)
  // Git refuses an empty list, so these say that leaving every commit out is on purpose.
  todo.push(...dropped)

  const plan = join(dir, 'todo')
  await writeFile(plan, `${todo.join('\n')}\n`)
  return `cp ${quote(plan)}`
}
