import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Starts the comments that git writes. No message has this character. */
const COMMENT = '\x01'
/**
 * Git drops every comment from a message when an operation continues. Those usually start with `#`,
 * but so do headings and issue numbers that belong to the message.
 */
export const KEEP_HASHES = ['-c', `core.commentChar=${COMMENT}`]

/** The list of files that git adds below a message when there are conflicts. */
const CONFLICTS = /\n*^(.) Conflicts:\n(?:\1\t.*(?:\n|$))+/m

async function edit(file: string, change: (text: string) => string): Promise<void> {
  const text = await readFile(file, 'utf8').catch(() => null)
  if (text === null) return
  const next = change(text)
  if (next !== text) await writeFile(file, next)
}

/** Takes out what git would otherwise have removed as a comment. */
export async function cleanMessage(gitDir: string): Promise<void> {
  for (const name of ['MERGE_MSG', 'rebase-merge/message']) await edit(join(gitDir, name), (text) => text.replace(CONFLICTS, '\n'))
}

/** A later stop writes its comments with our character. A terminal expects the usual one. */
export async function restoreComments(gitDir: string): Promise<void> {
  await edit(join(gitDir, 'MERGE_MSG'), (text) =>
    text
      .split('\n')
      .map((line) => (line.startsWith(COMMENT) ? `#${line.slice(1)}` : line))
      .join('\n')
  )
}

const RENAME = /^(?:x|exec) .*[\\/]gitgraph[\\/]message-\d+/
const JOIN = /^(?:f|fixup|s|squash)\b/

/**
 * New messages are set by a command after the commit. When that commit is skipped, the command would
 * rename the one before it instead.
 */
export async function skipMessage(gitDir: string): Promise<void> {
  const read = (text: string): string[] => text.split('\n').filter((line) => line && !line.startsWith('#'))
  const done = read(await readFile(join(gitDir, 'rebase-merge/done'), 'utf8').catch(() => ''))
  await edit(join(gitDir, 'rebase-merge/git-rebase-todo'), (text) => {
    const todo = read(text)
    const next = (pattern: RegExp): boolean => todo[0] !== undefined && pattern.test(todo[0])
    if (JOIN.test(done.at(-1) ?? '')) {
      // The message was for this commit and the one it joins. With others in between, it still fits.
      if (next(RENAME) && !JOIN.test(done.at(-2) ?? '')) todo.shift()
    } else {
      if (next(RENAME)) todo.shift()
      // The commits that were going to join the skipped one stay together without it.
      if (next(JOIN)) todo[0] = todo[0]!.replace(JOIN, 'pick')
    }
    return todo.length > 0 ? `${todo.join('\n')}\n` : ''
  })
}
