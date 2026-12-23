import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { GitError, configureGit } from '../../src/main/git/exec'
import { resolveRepo } from '../../src/main/git/paths'
import { Repo } from '../../src/main/git/repo'
import type { Commit, LogQuery, OperationState, RebaseStep, RepoMeta, WorkingStatus } from '../../src/shared/types'

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  // Git refuses local submodules by default. The tests have no other kind.
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}
configureGit({ baseEnv: env })

/** Windows does not allow every name, link or permission that the tests use elsewhere. */
export const WINDOWS = process.platform === 'win32'

export class Sandbox {
  // The native one also writes out the short names that Windows has for folders.
  readonly dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gitgraph-test-')))
  readonly trashed: string[] = []
  private clock = 1_700_000_000

  constructor(readonly root = '') {
    this.root = join(this.dir, 'work tree')
    mkdirSync(this.root)
    this.git('init', '-q', '-b', 'main')
  }

  git(...args: string[]): string {
    return this.gitIn(this.root, ...args)
  }

  gitIn(cwd: string, ...args: string[]): string {
    const date = `${this.clock} +0000`
    return execFileSync('git', args, {
      cwd,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_EDITOR: 'true' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trimEnd()
  }

  write(path: string, text: string | Buffer): void {
    const full = join(this.root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text)
  }

  read(path: string): string {
    return readFileSync(join(this.root, path), 'utf8')
  }

  exists(path: string): boolean {
    return existsSync(join(this.root, path))
  }

  /** Writes files, commits everything and returns the new SHA. */
  commit(message: string, files: Record<string, string> = {}): string {
    this.clock += 60
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.sha('HEAD')
  }

  sha(rev: string): string {
    return this.git('rev-parse', rev)
  }

  subjects(rev = 'HEAD'): string[] {
    return this.git('log', '--format=%s', rev).split('\n')
  }

  async open(): Promise<Repo> {
    return new Repo(await resolveRepo(this.root), {
      trash: async (path) => {
        this.trashed.push(path)
        rmSync(path, { force: true })
      },
      progress: () => {}
    })
  }

  hook(name: string, script: string): void {
    this.write(`.git/hooks/${name}`, `#!/bin/sh\n${script}\n`)
    chmodSync(join(this.root, '.git/hooks', name), 0o755)
  }

  branch(): string {
    return this.git('branch', '--show-current')
  }

  /** Creates a bare remote called origin and pushes main to it. */
  addOrigin(): string {
    const origin = join(this.dir, 'origin.git')
    this.git('init', '-q', '--bare', '-b', 'main', origin)
    this.git('remote', 'add', 'origin', origin)
    this.git('push', '-q', '-u', 'origin', 'main')
    return origin
  }

  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }
}

export const QUERY = { limit: 1000, hidden: [], solo: [] }
export const DIFF = { ignoreWhitespace: false, fullFile: false }
export const lines = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('')

/** The code of the error a call fails with, or "ok". */
export async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return 'ok'
  } catch (error) {
    return error instanceof GitError ? error.info.code : String(error)
  }
}

/** Reads everything about a repository, like a tab that has just been opened. */
export async function load(repo: Repo, query: LogQuery = QUERY): Promise<{ meta: RepoMeta; status: WorkingStatus; commits: Commit[]; hasMore: boolean }> {
  const { meta, status, history } = await repo.snapshot(query, null)
  if (history?.kind !== 'replace') throw new Error('Expected the whole history')
  return { meta: meta!, status: status!, commits: history.commits, hasMore: history.hasMore }
}

export const statusOf = async (repo: Repo): Promise<WorkingStatus> => (await repo.status(0)).status!

export const operation = async (repo: Repo): Promise<OperationState | null> => (await load(repo)).meta.operation

/** The step that Undo would take back. */
export const nextUndo = async (repo: Repo): Promise<string | undefined> => (await load(repo)).meta.undo?.label

/** Rebases onto a commit with a plan made just now. */
export async function rebaseWith(repo: Repo, base: string, steps: RebaseStep[]): Promise<void> {
  await repo.rebaseInteractive(base, steps, (await repo.rebaseCandidates(base)).tip)
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** main and feature both change a.txt. */
export function diverge(box: Sandbox): void {
  box.git('checkout', '-q', '-b', 'feature')
  box.commit('feature change', { 'a.txt': 'feature\n' })
  box.git('checkout', '-q', 'main')
  box.commit('main change', { 'a.txt': 'main\n' })
}
