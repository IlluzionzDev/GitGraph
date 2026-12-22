import { chmod, lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { GitError, runGit, type RunOptions, type RunResult } from './exec'
import { inside } from './reads'

/** How to move the current branch when undoing: keep changes staged, unstaged, or untouched. */
export type HeadMode = 'soft' | 'mixed' | 'keep'

export interface RefState {
  branch: string | null
  sha: string | null
  /** Branches and tags with the object each points at. */
  refs: Map<string, string>
  /** `branch.*` settings, so a restored branch keeps its upstream. */
  config: [key: string, value: string][]
}

export interface JournalEntry {
  label: string
  undo: () => Promise<void>
  redo: () => Promise<void>
  /** The stash this entry would restore, for entries that stop working once it is gone. */
  stash?: () => string
}

export interface FileBackup {
  path: string
  blob: string | null
  mode: number
}

const LIMIT = 100

function refuse(message: string): never {
  throw new GitError({ message, stderr: '', command: '', code: 'unknown' })
}

export class Journal {
  private done: JournalEntry[] = []
  private undone: JournalEntry[] = []

  constructor(private readonly root: string) {}

  get undoLabel(): string | null {
    return this.done.at(-1)?.label ?? null
  }

  get redoLabel(): string | null {
    return this.undone.at(-1)?.label ?? null
  }

  push(entry: JournalEntry): void {
    this.done.push(entry)
    if (this.done.length > LIMIT) this.done.shift()
    this.undone = []
  }

  /** Drops entries that relied on a stash which no longer exists. */
  forgetStash(sha: string): void {
    this.done = this.done.filter((entry) => entry.stash?.() !== sha)
    this.undone = this.undone.filter((entry) => entry.stash?.() !== sha)
  }

  async undo(): Promise<string> {
    const entry = this.done.at(-1) ?? refuse('Nothing to undo')
    await entry.undo()
    this.done.pop()
    this.undone.push(entry)
    return entry.label
  }

  async redo(): Promise<string> {
    const entry = this.undone.at(-1) ?? refuse('Nothing to redo')
    await entry.redo()
    this.undone.pop()
    this.done.push(entry)
    return entry.label
  }

  private git(args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> {
    return runGit(args, { cwd: this.root, write: true, ...options })
  }

  async capture(): Promise<RefState> {
    const cwd = this.root
    const [branch, sha, refs, config] = await Promise.all([
      runGit(['symbolic-ref', '-q', 'HEAD'], { cwd, okCodes: [0, 1] }),
      runGit(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { cwd, okCodes: [0, 1, 128] }),
      runGit(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags'], { cwd }),
      runGit(['config', '--local', '-z', '--get-regexp', '^branch\\.'], { cwd, okCodes: [0, 1] })
    ])
    return {
      branch: branch.stdout.trim() || null,
      sha: sha.stdout.trim() || null,
      refs: new Map(
        refs.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const space = line.lastIndexOf(' ')
            return [line.slice(0, space), line.slice(space + 1)]
          })
      ),
      config: config.stdout
        .split('\0')
        .filter(Boolean)
        .map((item) => {
          const newline = item.indexOf('\n')
          return newline === -1 ? [item, 'true'] : [item.slice(0, newline), item.slice(newline + 1)]
        })
    }
  }

  /** Builds an entry that moves HEAD, branches and tags between two states. */
  refEntry(label: string, before: RefState, after: RefState, mode: HeadMode): JournalEntry {
    return {
      label,
      undo: () => this.restore(after, before, mode),
      redo: () => this.restore(before, after, mode)
    }
  }

  private async restore(from: RefState, to: RefState, mode: HeadMode): Promise<void> {
    const now = await this.capture()
    const changed = [...new Set([...from.refs.keys(), ...to.refs.keys()])].filter(
      (ref) => from.refs.get(ref) !== to.refs.get(ref)
    )
    const moved =
      now.branch !== from.branch ||
      now.sha !== from.sha ||
      changed.some((ref) => now.refs.get(ref) !== from.refs.get(ref))
    if (moved) refuse('The repository has changed since then, so this step can no longer be undone or redone safely.')

    const handled = new Set<string>()
    if (from.branch !== to.branch) {
      if (to.branch) {
        const target = to.refs.get(to.branch)
        if (target && now.refs.get(to.branch) !== target) {
          await this.git(['update-ref', to.branch, target])
          await this.restoreConfig(to, to.branch)
        }
        handled.add(to.branch)
        await this.git(['checkout', to.branch.replace('refs/heads/', ''), '--'])
      } else if (to.sha) await this.git(['checkout', '--detach', to.sha])
    } else if (from.sha !== to.sha) {
      if (from.branch) handled.add(from.branch)
      if (!to.sha) await this.git(['update-ref', '-d', 'HEAD'])
      else if (!to.branch && mode === 'keep') await this.git(['checkout', '--detach', to.sha])
      else await this.git(['reset', `--${mode}`, to.sha])
    }

    for (const ref of changed) {
      if (handled.has(ref)) continue
      const target = to.refs.get(ref)
      if (target) {
        await this.git(['update-ref', ref, target])
        if (!from.refs.has(ref)) await this.restoreConfig(to, ref)
      } else if (ref.startsWith('refs/heads/')) await this.git(['branch', '-D', ref.slice(11)])
      else await this.git(['tag', '-d', ref.slice(10)])
    }
  }

  private async restoreConfig(state: RefState, ref: string): Promise<void> {
    const prefix = `branch.${ref.replace('refs/heads/', '')}.`
    for (const [key, value] of state.config) {
      if (key.startsWith(prefix)) await this.git(['config', '--local', key, value])
    }
  }

  /** Stores the exact bytes of each file in the object database. */
  async backup(paths: string[]): Promise<FileBackup[]> {
    const files = await Promise.all(
      paths.map(async (path) => {
        try {
          const info = await lstat(inside(this.root, path))
          return { path, exists: true, regular: info.isFile(), mode: info.mode & 0o777 }
        } catch {
          return { path, exists: false, regular: false, mode: 0 }
        }
      })
    )
    // Names with line breaks cannot be passed through --stdin-paths.
    const saved = files.filter((f) => f.regular && !f.path.includes('\n'))
    const { stdout } = saved.length
      ? await runGit(['hash-object', '-w', '--no-filters', '--stdin-paths'], {
          cwd: this.root,
          input: `${saved.map((f) => f.path).join('\n')}\n`
        })
      : { stdout: '' }
    const blobs = stdout.split('\n')
    const result: FileBackup[] = saved.map((f, i) => ({ path: f.path, blob: blobs[i]!, mode: f.mode }))
    for (const file of files) if (!file.exists) result.push({ path: file.path, blob: null, mode: 0 })
    return result
  }

  fileEntry(label: string, before: FileBackup[], after: FileBackup[]): JournalEntry {
    return {
      label,
      undo: () => this.restoreFiles(after, before),
      redo: () => this.restoreFiles(before, after)
    }
  }

  private async restoreFiles(from: FileBackup[], to: FileBackup[]): Promise<void> {
    const now = new Map((await this.backup(from.map((f) => f.path))).map((f) => [f.path, f.blob]))
    if (from.some((f) => now.get(f.path) !== f.blob)) {
      refuse('These files have changed since then, so this step can no longer be undone or redone safely.')
    }
    for (const file of to) {
      const full = inside(this.root, file.path)
      if (file.blob === null) {
        await rm(full, { force: true })
        continue
      }
      const { buffer } = await runGit(['cat-file', 'blob', file.blob], { cwd: this.root })
      await mkdir(dirname(full), { recursive: true })
      await writeFile(full, buffer)
      await chmod(full, file.mode)
    }
  }
}
