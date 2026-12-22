import { existsSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, nativeTheme, net, protocol, session } from 'electron'
import type { AppEvents } from '../shared/ipc'
import type { ActivityEntry } from '../shared/types'
import { registerApi } from './api'
import { AskpassServer } from './askpass'
import { configureGit } from './git/exec'
import { buildMenu } from './menu'
import { SettingsStore } from './settings'
import { loadShellEnv } from './shell-env'
import { Terminals } from './terminal'

const ORIGIN = 'app://gitgraph'
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const RENDERER = join(import.meta.dirname, '../renderer')
const ACTIVITY_LIMIT = 500

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let window: BrowserWindow | null = null
let pendingPath: string | null = null

function emit<K extends keyof AppEvents>(name: K, payload: AppEvents[K]): void {
  if (window && !window.isDestroyed()) window.webContents.send('event', name, payload)
}

/** Finds a folder passed on the command line, e.g. `gitgraph .` */
function folderFromArgs(args: string[], cwd: string): string | null {
  for (const arg of args.slice(app.isPackaged ? 1 : 2)) {
    if (arg.startsWith('-')) continue
    const path = join(arg.startsWith(sep) || /^[a-z]:/i.test(arg) ? '' : cwd, arg)
    if (existsSync(path) && statSync(path).isDirectory()) return path
  }
  return null
}

function openPath(path: string): void {
  if (window && !window.webContents.isLoading()) emit('open-path', { path })
  else pendingPath = path
}

/** Serves the built UI, and blocks every request that is not for the app itself. */
function lockDownNetwork(): void {
  protocol.handle('app', (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname)
    const file = normalize(join(RENDERER, path === '/' ? 'index.html' : path))
    if (!file.startsWith(RENDERER + sep)) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })
  const allowed = [`${ORIGIN}/`, 'devtools:', 'data:', 'blob:', 'file:']
  if (DEV_URL) allowed.push(DEV_URL, DEV_URL.replace(/^http/, 'ws'))
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !allowed.some((prefix) => details.url.startsWith(prefix)) })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}

function createWindow(settings: SettingsStore): void {
  const theme = settings.get().theme
  nativeTheme.themeSource = theme
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: 'GitGraph',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171c' : '#f4f5f7',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    // Installed apps and the Mac's Dock have the icon already. This is for Windows and Linux in development.
    ...(!app.isPackaged && process.platform !== 'darwin' && { icon: join(app.getAppPath(), 'build/icon.png') }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Chromium downloads spelling dictionaries from the internet on Windows and Linux.
      spellcheck: false
    }
  })
  window.once('ready-to-show', () => {
    if (!process.env.GITGRAPH_HIDDEN) window?.show()
  })
  window.on('focus', () => emit('focus', {}))
  window.on('closed', () => (window = null))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('did-finish-load', () => {
    if (pendingPath) emit('open-path', { path: pendingPath })
    pendingPath = null
  })
  void window.loadURL(DEV_URL ?? `${ORIGIN}/index.html`)
}

if (process.env.GITGRAPH_USER_DATA) app.setPath('userData', process.env.GITGRAPH_USER_DATA)

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, args, cwd) => {
    const path = folderFromArgs(args, cwd)
    if (path) openPath(path)
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on('open-file', (event, path) => {
    event.preventDefault()
    openPath(path)
  })

  // Reading the login shell's environment can take a second, so the window opens without waiting
  // for it. Calls from the interface wait instead, because git needs the right PATH.
  const env: Record<string, string | undefined> = {}
  const ready = loadShellEnv().then((loaded) => void Object.assign(env, loaded))

  void app.whenReady().then(() => {
    pendingPath ??= folderFromArgs(process.argv, process.cwd())
    lockDownNetwork()
    const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
    const activity: ActivityEntry[] = []
    const askpass = new AskpassServer(join(app.getPath('userData'), 'askpass'), (request) => emit('prompt', request))
    configureGit({
      baseEnv: env,
      promptEnv: askpass.start(),
      onActivity: (entry) => {
        activity.push(entry)
        if (activity.length > ACTIVITY_LIMIT) activity.shift()
        emit('activity', entry)
      }
    })
    const terminals = new Terminals(
      env,
      (id, data) => emit('terminal-data', { id, data }),
      (id) => emit('terminal-exit', { id })
    )
    const dispose = registerApi({ window: () => window, settings, askpass, terminals, activity, env, ready, emit })
    buildMenu((id) => emit('command', { id }))
    createWindow(settings)

    app.on('activate', () => {
      if (!window) createWindow(settings)
    })
    let finished = false
    app.on('will-quit', (event) => {
      if (finished) return
      finished = true
      dispose()
      askpass.stop()
      if (!terminals.anyRunning) return
      // A terminal that ends while the app is shutting down crashes it, so end them all first. Then
      // quit from a later turn: Electron ignores a request made while it is handling this one.
      event.preventDefault()
      void terminals.closeAll().finally(() => setImmediate(() => app.quit()))
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
