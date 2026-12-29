import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { app, BrowserWindow, nativeTheme, protocol, session } from 'electron'
import type { AppEvents } from '../shared/ipc'
import type { ActivityEntry } from '../shared/types'
import { registerApi } from './api'
import { AskpassServer } from './askpass'
import { Environment } from './environment'
import { configureGit } from './git/exec'
import { buildMenu } from './menu'
import { Providers } from './providers'
import { SettingsStore } from './settings'
import { Terminals } from './terminal'

const ORIGIN = 'app://gitgraph'
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const RENDERER = join(import.meta.dirname, '../renderer')
const ACTIVITY_LIMIT = 500
/** The longest that quitting waits for git. */
const QUIT_LIMIT = 10_000

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }
])

let window: BrowserWindow | null = null
let pendingPath: string | null = null
/** Set once the app is ready for its first window. */
let openWindow: (() => void) | null = null

/** Tells the interface about something. Returns false when there is no window. */
function emit<K extends keyof AppEvents>(name: K, payload: AppEvents[K]): boolean {
  if (!window || window.isDestroyed()) return false
  window.webContents.send('event', name, payload)
  return true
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
  if (window && !window.webContents.isLoading()) return void emit('open-path', { path })
  pendingPath = path
  // On a Mac, the app can be running without one.
  if (!window) openWindow?.()
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
}

/** Serves the built UI, and blocks every request that is not for the app itself. */
function lockDownNetwork(providers: Providers): void {
  protocol.handle('app', async (request) => {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname === '/image') return providers.image(searchParams.get('from') ?? '')
    const path = decodeURIComponent(pathname)
    const file = normalize(join(RENDERER, path === '/' ? 'index.html' : path))
    if (!file.startsWith(RENDERER + sep)) return new Response(null, { status: 403 })
    try {
      const type = TYPES[extname(file)] ?? 'application/octet-stream'
      return new Response(await readFile(file), { headers: { 'content-type': type } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  const allowed = [`${ORIGIN}/`, 'devtools:', 'data:', 'blob:', 'file:']
  if (DEV_URL) allowed.push(DEV_URL, DEV_URL.replace(/^http/, 'ws'))
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !allowed.some((prefix) => details.url.startsWith(prefix)) })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}

function createWindow(settings: SettingsStore, onClosed: () => void): void {
  nativeTheme.themeSource = settings.get().theme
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
  window.on('closed', () => {
    window = null
    onClosed()
  })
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

  const environment = new Environment(join(app.getPath('userData'), 'environment.json'))

  void app.whenReady().then(() => {
    pendingPath ??= folderFromArgs(process.argv, process.cwd())
    const providers = new Providers(environment, app.getPath('userData'), process.env.GITGRAPH_GITHUB_API)
    lockDownNetwork(providers)
    const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
    const activity: ActivityEntry[] = []
    const askpass = new AskpassServer(join(app.getPath('userData'), 'askpass'), (request) => emit('prompt', request))
    configureGit({
      binary: environment.gitProgram,
      baseEnv: environment.vars,
      promptEnv: askpass.start(),
      onActivity: (entry) => {
        activity.push(entry)
        if (activity.length > ACTIVITY_LIMIT) activity.shift()
        emit('activity', entry)
      }
    })
    const terminals = new Terminals(
      environment.vars,
      (id, data) => emit('terminal-data', { id, data }),
      (id) => emit('terminal-exit', { id })
    )
    const api = registerApi({ window: () => window, settings, askpass, terminals, activity, environment, providers, emit })
    // The window takes a moment to load. Git can use that time.
    const { activeTab } = settings.get()
    if (activeTab) api.prepare(activeTab)
    buildMenu((id) => emit('command', { id }))
    const open = (): void =>
      createWindow(settings, () => {
        // The next window knows nothing of these.
        askpass.cancelAll()
        if (!finished) void terminals.closeAll()
      })
    let finished = false
    open()
    openWindow = open
    void environment.ready.then(() => environment.readsChanged && api.refresh())

    app.on('activate', () => {
      if (!window) open()
    })
    app.on('will-quit', (event) => {
      if (finished) return
      finished = true
      settings.save()
      askpass.cancelAll()
      // Wait for git to finish what it is doing, or a change could stop half way. A terminal that
      // ends while the app is shutting down crashes it, so end those first too. Then quit from a
      // later turn: Electron ignores a request made while it is handling this one.
      event.preventDefault()
      const limit = new Promise((resolve) => setTimeout(resolve, QUIT_LIMIT))
      void Promise.all([Promise.race([api.dispose(), limit]), terminals.closeAll()]).finally(() => {
        askpass.stop()
        setImmediate(() => app.quit())
      })
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
