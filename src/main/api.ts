import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { app, clipboard, dialog, ipcMain, nativeTheme, shell, type BrowserWindow } from 'electron'
import { APP_METHODS, PROVIDER_METHODS, REPO_METHODS, type AppApi, type AppEvents, type CallResult, type RepoApi } from '../shared/ipc'
import type { ProjectRef } from '../shared/provider'
import type { ActivityEntry } from '../shared/types'
import type { AskpassServer } from './askpass'
import type { Environment } from './environment'
import { GitError, runGit, safeRef } from './git/exec'
import { resolveRepo } from './git/paths'
import { Repo } from './git/repo'
import type { Providers } from './providers'
import type { SettingsStore } from './settings'
import type { Terminals } from './terminal'
import { RepoWatcher } from './watcher'

export type Emit = <K extends keyof AppEvents>(name: K, payload: AppEvents[K]) => boolean

interface Services {
  window: () => BrowserWindow | null
  settings: SettingsStore
  askpass: AskpassServer
  terminals: Terminals
  activity: ActivityEntry[]
  environment: Environment
  providers: Providers
  emit: Emit
}

/** Calls that only read, and never start a program of the user's such as a hook or a password helper. */
const READS: ReadonlySet<string> = new Set([
  'info', 'settings', 'saveSettings', 'activity', 'openRepo', 'closeRepo', 'snapshot', 'status', 'commitsFrom', 'commitDetails', 'rangeFiles', 'diff'
] satisfies (keyof AppApi | keyof RepoApi)[])

/** Reads the folder name out of a clone URL. */
export function repoNameFromUrl(url: string): string {
  return (
    url
      .trim()
      .replace(/[\\/]+$/, '')
      .replace(/\.git$/, '')
      .split(/[\\/:]/)
      .pop() || 'repository'
  )
}

const respond = async (work: () => unknown): Promise<CallResult> => {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    if (error instanceof GitError) return { ok: false, error: error.info }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: { message, stderr: '', command: '', code: 'unknown' } }
  }
}

export interface Api {
  /** Starts reading a repository before the interface asks for it. */
  prepare: (path: string) => void
  /** Tells the interface to read every open repository again. */
  refresh: () => void
  /** Stops watching, and resolves once every change to a repository has finished. */
  dispose: () => Promise<void>
}

export function registerApi({ window, settings, askpass, terminals, activity, environment, providers, emit }: Services): Api {
  const open = new Map<string, { repo: Repo; watcher: RepoWatcher }>()
  /** Repositories whose tab has closed while they were still busy. */
  const finishing = new Map<string, Repo>()
  let clone: AbortController | null = null

  const pick = async (title: string, property: 'openDirectory' | 'openFile'): Promise<string | null> => {
    const options = { title, properties: [property, 'createDirectory' as const] }
    const parent = window()
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }

  const openAt = async (path: string): Promise<{ repo: Repo; watcher: RepoWatcher }> => {
    // Tabs are opened with the path that an earlier call returned, so there is nothing to look up.
    const known = open.get(path)
    if (known && existsSync(path)) return known
    const paths = await resolveRepo(path)
    const { root } = paths
    let entry = open.get(root)
    if (!entry) {
      // Two of them for one repository would not wait for each other.
      const repo =
        finishing.get(root) ??
        new Repo(paths, {
          trash: (file) => shell.trashItem(file),
          progress: (text) => emit('progress', { path: root, text })
        })
      entry = { repo, watcher: new RepoWatcher(paths, (kind) => emit('repo-changed', { path: root, kind })) }
      open.set(root, entry)
    }
    return entry
  }

  const api: AppApi = {
    async info() {
      const version = await runGit(['--version'], { cwd: homedir() }).catch(() => null)
      return {
        version: app.getVersion(),
        gitVersion: version ? version.stdout.trim().replace('git version ', '') : null,
        platform: process.platform as 'darwin' | 'win32' | 'linux',
        home: homedir()
      }
    },
    settings: async () => settings.get(),
    async saveSettings(patch) {
      settings.update(patch)
      // Decides which theme `prefers-color-scheme` reports, also for "Match system".
      if (patch.theme) nativeTheme.themeSource = patch.theme
    },
    pickDirectory: (title) => pick(title, 'openDirectory'),
    pickFile: (title) => pick(title, 'openFile'),
    async saveFile(name, data) {
      const parent = window()
      const options = { defaultPath: join(homedir(), name) }
      const result = await (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, data)
      return true
    },
    copyText: async (text) => clipboard.writeText(text),
    reveal: async (path) => shell.showItemInFolder(resolve(path)),
    async openWithSystem(path) {
      const error = await shell.openPath(resolve(path))
      if (error) throw new Error(error)
    },
    openInEditor(path) {
      const [command, ...args] = settings.get().editorCommand.match(/"[^"]+"|\S+/g)?.map((p) => p.replace(/^"|"$/g, '')) ?? []
      if (!command) throw new Error('Set an editor command in Settings first')
      return new Promise((done, fail) => {
        // Editors on Windows are usually .cmd files, which need a shell to start.
        const windows = process.platform === 'win32'
        const target = resolve(path)
        const child = spawn(windows ? `"${command}"` : command, [...args, windows ? `"${target}"` : target], {
          detached: true,
          stdio: 'ignore',
          env: environment.vars,
          shell: windows
        })
        child.on('error', () => fail(new Error(`Could not start "${command}". Check the editor command in Settings.`)))
        child.on('spawn', () => {
          child.unref()
          done()
        })
      })
    },
    async openRepo(path) {
      const { repo } = await openAt(path)
      const { root } = repo.paths
      const name = basename(root)
      const recent = settings.get().recent.filter((item) => item.path !== root)
      settings.update({ recent: [{ path: root, name, openedAt: Date.now() }, ...recent].slice(0, 30) })
      return { path: root, name }
    },
    async closeRepo(path) {
      const entry = open.get(path)
      if (!entry) return
      entry.watcher.close()
      providers.close(path)
      open.delete(path)
      finishing.set(path, entry.repo)
      void entry.repo.idle().then(() => finishing.delete(path))
    },
    async initRepo(path) {
      await mkdir(path, { recursive: true })
      await runGit(['init'], { cwd: path, write: true })
    },
    async clone(url, directory) {
      const target = join(directory, repoNameFromUrl(url))
      if (existsSync(target)) throw new Error(`${target} already exists`)
      await mkdir(directory, { recursive: true })
      clone = new AbortController()
      try {
        await runGit(['clone', '--progress', '--recurse-submodules', '--', safeRef(url.trim()), target], {
          cwd: directory,
          write: true,
          signal: clone.signal,
          onProgress: (text) => emit('progress', { path: '', text })
        })
      } finally {
        clone = null
      }
      return target
    },
    cancelClone: async () => clone?.abort(),
    activity: async () => activity,
    answerPrompt: async (id, answer) => askpass.answer(id, answer),
    terminalOpen: async (cwd, cols, rows) => terminals.create(cwd, cols, rows),
    terminalWrite: async (id, data) => terminals.write(id, data),
    terminalResize: async (id, cols, rows) => terminals.resize(id, cols, rows),
    terminalClose: async (id) => terminals.close(id),
    async openLink(url) {
      // Anything else could start a program.
      if (!URL.canParse(url) || !['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) throw new Error(`Cannot open ${url}`)
      await shell.openExternal(url)
    },
    projects: (remotes) => providers.projects(remotes),
    account: () => providers.account(),
    signIn: (_provider, token) => providers.signIn(token),
    signOut: () => providers.signOut()
  }

  /** Runs one call from the interface, once the programs it may need can be found. */
  const answer = (method: string, methods: ReadonlySet<string>, event: Electron.IpcMainInvokeEvent, work: () => unknown): Promise<CallResult> =>
    respond(async () => {
      if (!trusted(event) || !methods.has(method)) throw new Error(`Unknown call: ${method}`)
      await (READS.has(method) ? environment.readable : environment.ready)
      return work()
    })
  type Methods = Record<string, (...args: unknown[]) => unknown>

  const trusted = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.senderFrame !== null && event.senderFrame === window()?.webContents.mainFrame

  ipcMain.handle('app', (event, method: string, args: unknown[]) =>
    answer(method, APP_METHODS, event, () => (api as unknown as Methods)[method]!(...args))
  )
  ipcMain.handle('repo', (event, path: string, method: string, args: unknown[]) =>
    answer(method, REPO_METHODS, event, () => {
      const entry = open.get(path)
      if (!entry) throw new Error('This repository is not open')
      return (entry.repo as unknown as Methods)[method]!(...args)
    })
  )
  ipcMain.handle('provider', (event, path: string, project: ProjectRef, method: string, args: unknown[]) =>
    answer(method, PROVIDER_METHODS, event, () => {
      if (!open.has(path)) throw new Error('This repository is not open')
      return (providers.project(path, project) as unknown as Methods)[method]!(...args)
    })
  )

  return {
    prepare(path) {
      void environment.readable
        .then(() => openAt(path))
        .then(({ repo }) => repo.prepare())
        // The interface opens it again and shows what is wrong.
        .catch(() => {})
    },
    refresh() {
      for (const path of open.keys()) emit('repo-changed', { path, kind: 'refs' })
    },
    async dispose() {
      clone?.abort()
      for (const { watcher } of open.values()) watcher.close()
      await Promise.all([...[...open.values()].map(({ repo }) => repo), ...finishing.values()].map((repo) => repo.idle()))
    }
  }
}
