import { watch, type FSWatcher } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { RepoPaths } from './git/reads'

const DELAY = 250

/** Reports changes made outside the app: commits in a terminal, edits in an editor, and so on. */
export class RepoWatcher {
  private watchers: FSWatcher[] = []
  private timer: NodeJS.Timeout | null = null
  private kind: 'refs' | 'files' = 'files'

  constructor(
    paths: RepoPaths,
    private readonly onChange: (kind: 'refs' | 'files') => void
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
    this.add(root, true, (file) => {
      if (file === '.git' || file.startsWith(`.git${sep}`)) this.gitChange(file.slice(5))
      else this.schedule('files')
    })
    // Linked worktrees and submodules keep their git folder somewhere else.
    for (const dir of new Set([gitDir, commonDir])) {
      if (relative(root, dir) !== '.git') this.add(dir, true, (file) => this.gitChange(file))
    }
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []
  }

  private add(path: string, recursive: boolean, handler: (file: string) => void): void {
    try {
      const watcher = watch(path, { recursive, persistent: false }, (_event, file) => handler(file ?? ''))
      watcher.on('error', () => watcher.close())
      this.watchers.push(watcher)
    } catch {
      // Without a watcher the app still refreshes on focus and after each action.
    }
  }

  private gitChange(file: string): void {
    const path = file.replaceAll('\\', '/')
    if (path.endsWith('.lock') || /^(objects|logs|lfs|gitgraph|hooks|worktrees\/[^/]+\/logs)(\/|$)/.test(path)) return
    this.schedule(path === 'index' ? 'files' : 'refs')
  }

  private schedule(kind: 'refs' | 'files'): void {
    if (kind === 'refs') this.kind = 'refs'
    if (this.timer) return
    this.timer = setTimeout(() => {
      const pending = this.kind
      this.timer = null
      this.kind = 'files'
      this.onChange(pending)
    }, DELAY)
  }
}
