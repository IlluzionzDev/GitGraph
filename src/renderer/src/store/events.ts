import { app, git, onEvent } from '../lib/api'
import { isMac, isTyping, keyName } from '../lib/keys'
import { openOrInit } from './actions'
import { findCommand, runCommand } from './commands'
import { refresh } from './refresh'
import { getApp, getRepo, patchRepo, setApp, useApp } from './state'
import { restoreTabs } from './tabs'
import { showError } from './ui'

/** Whether something on top of the window has to be dealt with first. */
function isCovered(): boolean {
  const { dialog, menu, prompts, clone } = getApp()
  return dialog !== null || menu !== null || prompts.length > 0 || clone !== null
}

function handleKey(event: KeyboardEvent): void {
  if (event.isComposing || isCovered()) return
  const { overlay } = getApp()
  const key = keyName(event)
  if (overlay && !(overlay === 'palette' && key === 'mod+p')) return
  const target = event.target
  const typing = isTyping(target)
  const inTerminal = target instanceof HTMLElement && target.closest('.terminal') !== null
  // Shells need most Ctrl combinations. Only the terminal toggle, and Cmd keys on macOS, are ours.
  if (inTerminal && key !== 'ctrl+`' && key !== 'mod+`' && !(isMac && event.metaKey)) return
  const modified = event.metaKey || event.ctrlKey || (event.altKey && !typing)
  if (typing && !modified && key !== 'f3') return
  if (typing && (key === 'mod+z' || key === 'mod+shift+z')) return
  // Enter and space keep working on buttons that have the focus.
  if (!modified && key === 'enter' && target instanceof HTMLElement && target.closest('button, a, summary')) return
  const command = findCommand(key)
  if (!command) return
  event.preventDefault()
  command.run()
}

/** Connects the store to the keyboard, to dropped folders and to the main process. */
export function connect(): void {
  window.addEventListener('keydown', handleKey)
  window.addEventListener('dragover', (event) => event.preventDefault())
  window.addEventListener('drop', (event) => {
    event.preventDefault()
    for (const file of event.dataTransfer?.files ?? []) void openOrInit(window.gitgraph.pathForFile(file))
  })

  onEvent('repo-changed', ({ path, kind }) => {
    // Actions refresh when they finish. Skip the changes they cause along the way.
    if (!getRepo(path)?.busy && getApp().active === path) void refresh(path, kind === 'refs' ? 'all' : 'files')
  })
  onEvent('focus', () => {
    const path = getApp().active
    if (path && !getRepo(path)?.busy) void refresh(path)
  })
  onEvent('progress', ({ path, text }) => {
    if (path) patchRepo(path, { progress: text })
    else if (getApp().clone) setApp({ clone: { text } })
  })
  onEvent('activity', (entry) => setApp((s) => ({ activity: [...s.activity.slice(-499), entry] })))
  onEvent('prompt', (prompt) => setApp((s) => ({ prompts: [...s.prompts, prompt] })))
  onEvent('command', ({ id }) => {
    if (!isCovered() && !getApp().overlay) runCommand(id)
  })
  onEvent('open-path', ({ path }) => void openOrInit(path))

  startFetching()
}

/** Fetches the active repository from time to time, as often as the settings say. */
function startFetching(): void {
  let timer: ReturnType<typeof setInterval> | undefined
  const restart = (minutes: number): void => {
    clearInterval(timer)
    if (minutes > 0) timer = setInterval(() => void fetchActive(), minutes * 60_000)
  }
  restart(getApp().settings.autoFetchMinutes)
  useApp.subscribe(({ settings }, { settings: old }) => {
    if (settings.autoFetchMinutes !== old.autoFetchMinutes) restart(settings.autoFetchMinutes)
  })
}

async function fetchActive(): Promise<void> {
  const path = getApp().active
  const repo = getRepo(path ?? '')
  if (!path || !repo || repo.busy || repo.meta.remotes.length === 0) return
  // A failed background fetch is recorded in the activity log. It should not interrupt.
  await git(path).fetchInBackground().catch(() => {})
  if (!getRepo(path)?.busy) await refresh(path)
}

/** Loads the settings and brings back the tabs from last time. */
export async function start(): Promise<void> {
  // Neither of these is needed for the first screen.
  app.info().then((info) => setApp({ info }), showError)
  app.activity().then((past) => setApp(({ activity }) => ({ activity: [...past, ...activity].slice(-500) })), showError)
  try {
    const settings = await app.settings()
    setApp({ settings })
    await restoreTabs(settings)
  } catch (error) {
    setApp({ ready: true })
    showError(error)
  }
}
