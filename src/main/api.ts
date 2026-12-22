import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { app, clipboard, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { APP_METHODS, REPO_METHODS, type AppApi, type AppEvents, type CallResult } from '../shared/ipc'
import type { ActivityEntry } from '../shared/types'
import type { AskpassServer } from './askpass'
import { GitError, runGit, safeRef } from './git/exec'
import { resolveRepo } from './git/reads'
import { Repo } from './git/repo'
import type { SettingsStore } from './settings'
import type { Terminals } from './terminal'
import { RepoWatcher } from './watcher'

export type Emit = <K extends keyof AppEvents>(name: K, payload: AppEvents[K]) => void

interface Services {
  window: () => BrowserWindow | null
  settings: SettingsStore
  askpass: AskpassServer
  terminals: Terminals
  activity: ActivityEntry[]
  env: Record<string, string | undefined>
  /** Resolves once `env` is complete. */
  ready: Promise<void>
  emit: Emit
}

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

export function registerApi({ window, settings, askpass, terminals, activity, env, ready, emit }: Services): () => void {
  const open = new Map<string, { repo: Repo; watcher: RepoWatcher }>()
  let clone: AbortController | null = null

  const pick = async (title: string, property: 'openDirectory' | 'openFile'): Promise<string | null> => {
    const options = { title, properties: [property, 'createDirectory' as const] }
    const parent = window()
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))
    return result.canceled ? null : (result.filePaths[0] ?? null)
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
    saveSettings: async (patch) => settings.update(patch),
    pickDirectory: (title) => pick(title, 'openDirectory'),
    pickFile: (title) => pick(title, 'openFile'),
    async saveText(name, text) {
      const parent = window()
      const options = { defaultPath: join(homedir(), name) }
      const result = await (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, text)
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
          env,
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
      const paths = await resolveRepo(path)
      const name = basename(paths.root)
      if (!open.has(paths.root)) {
        const repo = new Repo(paths, {
          trash: (file) => shell.trashItem(file),
          progress: (text) => emit('progress', { path: paths.root, text })
        })
        const watcher = new RepoWatcher(paths, (kind) => emit('repo-changed', { path: paths.root, kind }))
        open.set(paths.root, { repo, watcher })
      }
      const recent = settings.get().recent.filter((item) => item.path !== paths.root)
      settings.update({ recent: [{ path: paths.root, name, openedAt: Date.now() }, ...recent].slice(0, 30) })
      return { path: paths.root, name }
    },
    async closeRepo(path) {
      open.get(path)?.watcher.close()
      open.delete(path)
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
    terminalClose: async (id) => terminals.close(id)
  }

  const trusted = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.senderFrame !== null && event.senderFrame === window()?.webContents.mainFrame

  ipcMain.handle('app', (event, method: string, args: unknown[]) =>
    respond(async () => {
      await ready
      if (!trusted(event) || !APP_METHODS.has(method)) throw new Error(`Unknown call: ${method}`)
      return (api as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args)
    })
  )
  ipcMain.handle('repo', (event, path: string, method: string, args: unknown[]) =>
    respond(() => {
      if (!trusted(event) || !REPO_METHODS.has(method)) throw new Error(`Unknown call: ${method}`)
      const entry = open.get(path)
      if (!entry) throw new Error('This repository is not open')
      return (entry.repo as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args)
    })
  )

  return () => {
    clone?.abort()
    for (const { watcher } of open.values()) watcher.close()
    open.clear()
  }
}
