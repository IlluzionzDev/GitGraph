import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { gitError, runGit } from './exec'

export interface RepoPaths {
  root: string
  gitDir: string
  /** The same as `gitDir`, except in a linked worktree. */
  commonDir: string
}

export async function resolveRepo(path: string): Promise<RepoPaths> {
  if (!existsSync(path)) throw gitError(`${path} no longer exists`, 'not-a-repo')
  const ask = (...questions: string[]) => runGit(['rev-parse', ...questions], { cwd: path })
  // A bare repository has no top level, so only that question fails there.
  const [facts, top] = await Promise.all([
    ask('--is-bare-repository', '--absolute-git-dir', '--git-common-dir'),
    ask('--show-toplevel').catch((error: unknown) => error as Error)
  ])
  const [bare, gitDir, common] = facts.stdout.trimEnd().split(/\r?\n/) as [string, string, string]
  if (bare === 'true') {
    throw gitError('Bare repositories are not supported. Open a clone or worktree of it instead.', 'not-a-repo')
  }
  if (top instanceof Error) throw top
  return {
    root: resolve(top.stdout.replace(/\r?\n$/, '')),
    gitDir,
    commonDir: isAbsolute(common) ? common : resolve(path, common)
  }
}

/** Resolves a repository path and refuses anything outside the working tree. */
export function inside(root: string, path: string): string {
  const full = resolve(root, path)
  const rel = relative(root, full)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`${path} is outside the repository`)
  return full
}
