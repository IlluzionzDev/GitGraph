import { statSync, watch, type FSWatcher } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { runGit } from './git/exec'
import type { RepoPaths } from './git/paths'

type Kind = 'refs' | 'files'

const DELAY = 250
/** With more changed folders than this at once, it is quicker to just look at the files again. */
const MAX_FOLDERS = 200

/** Parts of the git folder that change without anything the interface shows changing. */
const QUIET = /^(objects|logs|lfs|gitgraph|hooks|worktrees\/[^/]+\/logs)(\/|$)|\.lock$/

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Reports changes made outside the app: commits in a terminal, edits in an editor, and so on.
 *
 * Builds and package managers can write to ignored folders all day long. Those folders are
 * remembered, so that they do not make the app read the repository over and over.
 */
export class RepoWatcher {
  private watchers: FSWatcher[] = []
  private timer: NodeJS.Timeout | null = null
  private kind: Kind = 'files'
  /** Folders with changes since the last report. */
  private folders = new Set<string>()
  private readonly ignored = new Set<string>()
  private closed = false

  constructor(
    private readonly paths: RepoPaths,
    private readonly onChange: (kind: Kind) => void
  ) {
    const { root, gitDir, commonDir } = paths
    // On Linux a recursive watch uses one handle per folder, which node_modules can exhaust. There
    // only the git folder is watched, and edits are picked up when the window gains focus.
    if (process.platform === 'linux') {
      this.add(gitDir, false, (file) => this.gitChange(file))
      if (commonDir !== gitDir) this.add(commonDir, false, (file) => this.gitChange(file))
      this.add(join(commonDir, 'refs'), true, () => this.schedule('refs'))
      return
    }
    this.add(root, true, (file, event) => {
      // Windows also reports every folder that something changed in, as a change next to that folder.
      const echo = process.platform === 'win32' && event === 'change'
      if (file === '.git' || file.startsWith(`.git${sep}`)) {
        if (!echo || file !== '.git') this.gitChange(file.slice(5))
      } else this.fileChange(file.replaceAll('\\', '/'), echo)
    })
    // Linked worktrees and submodules keep their git folder somewhere else.
    for (const dir of new Set([gitDir, commonDir])) {
      if (relative(root, dir) !== '.git') this.add(dir, true, (file) => this.gitChange(file))
    }
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []
  }

  private add(path: string, recursive: boolean, handler: (file: string, event: string) => void): void {
    try {
      const watcher = watch(path, { recursive, persistent: false }, (event, file) => handler(file ?? '', event))
      watcher.on('error', () => watcher.close())
      this.watchers.push(watcher)
    } catch {
      // Without a watcher the app still refreshes on focus and after each action.
    }
  }

  private gitChange(file: string): void {
    const path = file.replaceAll('\\', '/')
    if (QUIET.test(path)) return
    // A file that was ignored may have been added, or the rules in the git folder changed.
    if (path === 'index' || path.startsWith('info')) this.ignored.clear()
    this.schedule(path === 'index' ? 'files' : 'refs')
  }

  private fileChange(path: string, maybeFolder: boolean): void {
    if (path === '.gitignore' || path.endsWith('/.gitignore')) this.ignored.clear()
    const parts = path.split('/')
    let folder = ''
    for (const part of parts.slice(0, -1)) {
      folder += `${part}/`
      if (this.ignored.has(folder)) return
    }
    if (maybeFolder && isFolder(join(this.paths.root, path))) return
    // A change right in the root folder has no folder to look up, and always counts.
    this.folders.add(folder)
    this.schedule('files')
  }

  private schedule(kind: Kind): void {
    if (kind === 'refs') this.kind = 'refs'
    this.timer ??= setTimeout(() => void this.report(), DELAY)
  }

  private async report(): Promise<void> {
    const { kind, folders } = this
    this.kind = 'files'
    this.folders = new Set()
    // Changes that come in while git is asked start a new wait.
    this.timer = null
    const matters = kind === 'refs' || folders.size === 0 || !(await this.allIgnored(folders))
    if (matters && !this.closed) this.onChange(kind)
  }

  /** Asks git which folders are ignored, and remembers them. */
  private async allIgnored(folders: ReadonlySet<string>): Promise<boolean> {
    if (folders.has('') || folders.size > MAX_FOLDERS) return false
    // An ignored folder is reported for everything inside it, so ask about the folders above too.
    const asked = new Set<string>()
    for (const folder of folders) {
      let at = folder.indexOf('/')
      for (; at !== -1; at = folder.indexOf('/', at + 1)) asked.add(folder.slice(0, at + 1))
    }
    try {
      const { stdout } = await runGit(['check-ignore', '-z', '--stdin'], {
        cwd: this.paths.root,
        input: `${[...asked].join('\0')}\0`,
        okCodes: [0, 1]
      })
      const found = new Set(stdout.split('\0').filter(Boolean))
      const tops = [...found].filter((folder) => ![...found].some((other) => other !== folder && folder.startsWith(other)))
      for (const folder of tops) this.ignored.add(folder)
      return [...folders].every((folder) => found.has(folder))
    } catch {
      return false
    }
  }
}
