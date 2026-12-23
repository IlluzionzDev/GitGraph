import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { UndoResult, UndoStep } from '../../shared/types'
import { gitError, runGit, type RunOptions, type RunResult } from './exec'
import { inside } from './paths'

/**
 * Windows does not let go of a file while another program has it open. Editors and virus scanners
 * do that for a moment, so try again for about a second.
 */
async function persist(change: () => Promise<void>): Promise<void> {
  for (let wait = 10; ; wait *= 2) {
    try {
      return await change()
    } catch (error) {
      const { code = '' } = error as NodeJS.ErrnoException
      if (process.platform !== 'win32' || wait > 640 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

/** How to move the current branch when undoing: keep changes staged, unstaged, or untouched. */
export type HeadMode = 'soft' | 'mixed' | 'keep'

export interface RefState {
  /** Full name of the branch that is checked out. */
  branch: string | null
  sha: string | null
  /** Branches and tags with the object each points at. */
  refs: Map<string, string>
  /** `branch.*` settings, so a restored branch keeps its upstream. */
  config: [key: string, value: string][]
}

export interface JournalEntry {
  label: string
  /** Can return a note for the user, when not everything went as hoped. */
  undo: () => Promise<string | void>
  redo: () => Promise<string | void>
  /** The stash this entry would restore, for entries that stop working once it is gone. */
  stash?: () => string
}

export interface FileBackup {
  path: string
  /** Folders are only noted, not saved. A tracked path that is a folder is a submodule. */
  kind: 'file' | 'link' | 'folder' | 'missing'
  blob: string | null
  mode: number
}

const LIMIT = 100
const HEADS = 'refs/heads/'
/** Names that `--stdin-paths` cannot take, or reads differently. */
const UNUSUAL_NAME = /^"|\n|\r$/

function refuse(message: string): never {
  throw gitError(message)
}

const MOVED = 'The repository has changed since then, so this step can no longer be undone or redone safely.'
const EDITED = 'These files have changed since then, so this step can no longer be undone or redone safely.'

export function sameRefs(a: RefState, b: RefState): boolean {
  return a.branch === b.branch && a.sha === b.sha && a.refs.size === b.refs.size && [...a.refs].every(([ref, sha]) => b.refs.get(ref) === sha)
}

const sameFile = (a: FileBackup, b: FileBackup | undefined): boolean => a.kind === b?.kind && a.blob === b.blob

export const sameFiles = (a: FileBackup[], b: FileBackup[]): boolean => {
  const other = new Map(b.map((file) => [file.path, file]))
  return a.length === b.length && a.every((file) => sameFile(file, other.get(file.path)))
}

let nextId = 1

export class Journal {
  private done: (JournalEntry & { id: number })[] = []
  private undone: (JournalEntry & { id: number })[] = []

  constructor(private readonly root: string) {}

  /** The steps that undo and redo would take next. */
  get next(): { undo: UndoStep | null; redo: UndoStep | null } {
    const step = (entry: UndoStep | undefined): UndoStep | null => (entry ? { id: entry.id, label: entry.label } : null)
    return { undo: step(this.done.at(-1)), redo: step(this.undone.at(-1)) }
  }

  push(entry: JournalEntry): void {
    this.done.push({ ...entry, id: nextId++ })
    if (this.done.length > LIMIT) this.done.shift()
    this.undone = []
  }

  /** Drops entries that relied on a stash which no longer exists. */
  forgetStash(sha: string): void {
    this.done = this.done.filter((entry) => entry.stash?.() !== sha)
    this.undone = this.undone.filter((entry) => entry.stash?.() !== sha)
  }

  /** Takes back the last step. With an id, only if that is still the last one. */
  async undo(id: number | null = null): Promise<UndoResult> {
    const entry = this.done.at(-1) ?? refuse('Nothing to undo')
    if (id !== null && entry.id !== id) refuse('Something else was done after that. Use Undo in the toolbar to go back step by step.')
    const note = await entry.undo()
    this.done.pop()
    this.undone.push(entry)
    return { label: entry.label, ...(note && { note }) }
  }

  async redo(): Promise<UndoResult> {
    const entry = this.undone.at(-1) ?? refuse('Nothing to redo')
    const note = await entry.redo()
    this.undone.pop()
    this.done.push(entry)
    return { label: entry.label, ...(note && { note }) }
  }

  private git(args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> {
    return runGit(args, { cwd: this.root, write: true, ...options })
  }

  // ---- Branches, tags and HEAD ---------------------------------------------------------------------

  async capture(): Promise<RefState> {
    const cwd = this.root
    const [listing, config] = await Promise.all([
      runGit(['for-each-ref', '--format=%(HEAD)%(refname) %(objectname)', HEADS, 'refs/tags'], { cwd }),
      runGit(['config', '--local', '-z', '--get-regexp', '^branch\\.'], { cwd, okCodes: [0, 1] })
    ])
    let head: Pick<RefState, 'branch' | 'sha'> | null = null
    const refs = new Map<string, string>()
    for (const line of listing.stdout.split('\n')) {
      if (!line) continue
      const space = line.lastIndexOf(' ')
      const [ref, sha] = [line.slice(1, space), line.slice(space + 1)]
      refs.set(ref, sha)
      if (line.startsWith('*')) head = { branch: ref, sha }
    }
    return {
      ...(head ?? (await this.unlistedHead())),
      refs,
      config: config.stdout
        .split('\0')
        .filter(Boolean)
        .map((item) => {
          const newline = item.indexOf('\n')
          return newline === -1 ? [item, 'true'] : [item.slice(0, newline), item.slice(newline + 1)]
        })
    }
  }

  /** Reads HEAD when it is detached, or on a branch without commits. */
  private async unlistedHead(): Promise<Pick<RefState, 'branch' | 'sha'>> {
    const cwd = this.root
    const [branch, sha] = await Promise.all([
      runGit(['symbolic-ref', '-q', 'HEAD'], { cwd, okCodes: [0, 1] }),
      runGit(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { cwd, okCodes: [0, 1, 128] })
    ])
    return { branch: branch.stdout.trim() || null, sha: sha.stdout.trim() || null }
  }

  /** Builds an entry that moves HEAD, branches and tags between two states. */
  refEntry(label: string, before: RefState, after: RefState, mode: HeadMode): JournalEntry {
    return {
      label,
      undo: () => this.restore(after, before, mode),
      redo: () => this.restore(before, after, mode)
    }
  }

  /** Refuses to go on when HEAD is not where a step expects it. */
  async expectHead({ branch, sha }: RefState): Promise<void> {
    const now = await this.capture()
    if (now.branch !== branch || now.sha !== sha) refuse(MOVED)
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
    if (moved) refuse(MOVED)

    // Git checks for changes that are in the way before it moves anything, so move HEAD first.
    const handled = new Set<string>()
    if (from.branch !== to.branch || from.sha !== to.sha) {
      if (from.branch === to.branch && from.branch) handled.add(from.branch)
      if (!to.sha) await this.toEmpty(from, to, mode)
      else if (from.branch === to.branch && (mode !== 'keep' || (to.branch && from.sha))) await this.git(['reset', `--${mode}`, to.sha])
      else if (!to.branch) await this.git(['checkout', '--detach', to.sha])
      else {
        const name = to.branch.slice(HEADS.length)
        const args = now.refs.get(to.branch) === to.sha ? [name] : ['--no-track', '-B', name, to.sha]
        await this.git(['checkout', ...args, '--'])
        if (!now.refs.has(to.branch)) await this.restoreConfig(to, to.branch)
        handled.add(to.branch)
      }
    }

    for (const ref of changed) {
      if (handled.has(ref)) continue
      const target = to.refs.get(ref)
      if (target) {
        await this.git(['update-ref', ref, target])
        if (!from.refs.has(ref)) await this.restoreConfig(to, ref)
      } else if (ref.startsWith(HEADS)) await this.git(['branch', '-D', ref.slice(HEADS.length)])
      else await this.git(['tag', '-d', ref.slice(10)])
    }
  }

  /** Goes back to a branch that has no commits yet. */
  private async toEmpty(from: RefState, to: RefState, mode: HeadMode): Promise<void> {
    if (mode === 'keep') {
      const { stdout } = await this.git(['hash-object', '-w', '-t', 'tree', '--stdin'])
      await this.git(['read-tree', '-m', '-u', 'HEAD', stdout.trim()])
    }
    if (from.branch === to.branch) await this.git(['update-ref', '-d', 'HEAD'])
    else if (to.branch) await this.git(['symbolic-ref', 'HEAD', to.branch])
  }

  private async restoreConfig(state: RefState, ref: string): Promise<void> {
    const prefix = `branch.${ref.replace(HEADS, '')}.`
    for (const [key, value] of state.config) {
      if (key.startsWith(prefix)) await this.git(['config', '--local', key, value])
    }
  }

  // ---- Files ---------------------------------------------------------------------------------------

  /** Stores the exact bytes of each file in the object database. */
  async backup(paths: string[]): Promise<FileBackup[]> {
    const files = await Promise.all(paths.map((path) => this.inspect(path)))
    const many = files.filter(({ kind, path }) => kind === 'file' && !UNUSUAL_NAME.test(path))
    if (many.length > 0) {
      const { stdout } = await runGit(['hash-object', '-w', '--no-filters', '--stdin-paths'], {
        cwd: this.root,
        input: `${many.map((file) => file.path).join('\n')}\n`
      })
      const blobs = stdout.split('\n')
      many.forEach((file, i) => (file.blob = blobs[i]!))
    }
    for (const file of files) {
      if (file.blob !== null || (file.kind !== 'file' && file.kind !== 'link')) continue
      const { stdout } =
        file.kind === 'file'
          ? await runGit(['hash-object', '-w', '--no-filters', '--', file.path], { cwd: this.root })
          : await runGit(['hash-object', '-w', '--stdin'], { cwd: this.root, input: await readlink(inside(this.root, file.path)) })
      file.blob = stdout.trim()
    }
    return files
  }

  private async inspect(path: string): Promise<FileBackup> {
    const none = { path, blob: null, mode: 0 }
    try {
      const info = await lstat(inside(this.root, path))
      if (info.isSymbolicLink()) return { ...none, kind: 'link' }
      return info.isFile() ? { ...none, kind: 'file', mode: info.mode & 0o777 } : { ...none, kind: 'folder' }
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ...none, kind: 'missing' }
      throw error
    }
  }

  fileEntry(label: string, before: FileBackup[], after: FileBackup[]): JournalEntry {
    const move = async (from: FileBackup[], to: FileBackup[]): Promise<void> => {
      const now = await this.backup(from.map((file) => file.path))
      if (!sameFiles(from, now)) refuse(EDITED)
      await this.putBack(to)
    }
    return { label, undo: () => move(after, before), redo: () => move(before, after) }
  }

  /** Writes files back the way they were saved. Each one is replaced in one go, or left as it is. */
  async putBack(files: FileBackup[]): Promise<void> {
    for (const { path, kind, blob, mode } of files) {
      if (kind === 'folder') continue
      const full = inside(this.root, path)
      if (blob === null) {
        await persist(() => rm(full, { force: true }))
        continue
      }
      const { buffer } = await runGit(['cat-file', 'blob', blob], { cwd: this.root })
      const folder = dirname(full)
      await mkdir(folder, { recursive: true })
      const fresh = join(folder, `.gitgraph-${randomUUID()}`)
      try {
        if (kind === 'link') await symlink(buffer.toString('utf8'), fresh)
        else {
          await writeFile(fresh, buffer)
          await chmod(fresh, mode)
        }
        // Takes the place of a symbolic link too, instead of changing the file it points at.
        await persist(() => rename(fresh, full))
      } catch (error) {
        await rm(fresh, { force: true })
        throw error
      }
    }
  }
}
