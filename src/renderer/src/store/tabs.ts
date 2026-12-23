import type { Settings } from '../../../shared/types'
import { app, forgetClient, git } from '../lib/api'
import { splitPath } from '../lib/format'
import { refresh } from './refresh'
import { EMPTY_DRAFT, EMPTY_REPO, getApp, patchRepo, setApp, type AppState, type Draft, type RepoTab } from './state'
import { showError, updateSettings } from './ui'

const RECENT_LIMIT = 30

function saveTabs(): void {
  const { tabs, active } = getApp()
  updateSettings({ openTabs: tabs, activeTab: active })
}

const closing = new Set<(path: string) => void>()

/** Runs for each tab that closes, so that nothing is kept for it. */
export function onTabClosed(handler: (path: string) => void): void {
  closing.add(handler)
}
onTabClosed(forgetClient)

/** Commit messages of tabs that were closed, in case they are opened again. */
const drafts = new Map<string, Draft>()

const newTab = (path: string, name: string): RepoTab => ({ ...EMPTY_REPO, path, name, draft: drafts.get(path) ?? EMPTY_DRAFT })

function addTab({ tabs, repos }: AppState, path: string, name: string): Pick<AppState, 'tabs' | 'repos'> {
  return {
    tabs: tabs.includes(path) ? tabs : [...tabs, path],
    repos: repos[path] ? repos : { ...repos, [path]: newTab(path, name) }
  }
}

/** The main process keeps this list. This copy is for the welcome screen and the palette. */
function noteRecent(repo: { path: string; name: string }): void {
  setApp(({ settings }) => ({
    settings: {
      ...settings,
      recent: [{ ...repo, openedAt: Date.now() }, ...settings.recent.filter((r) => r.path !== repo.path)].slice(0, RECENT_LIMIT)
    }
  }))
}

/** Opens a repository in a tab and shows it. Returns false when that failed. */
export async function openRepo(path: string, onError: (error: unknown) => void = showError): Promise<boolean> {
  try {
    const repo = await app.openRepo(path)
    setApp((state) => ({
      ...addTab(state, repo.path, repo.name),
      active: repo.path
    }))
    noteRecent(repo)
    saveTabs()
    await refresh(repo.path)
    return true
  } catch (error) {
    onError(error)
    return false
  }
}

/** Brings back the tabs from last time, the active one first. */
export async function restoreTabs({ openTabs, activeTab, recent }: Settings): Promise<void> {
  const nameOf = (path: string): string =>
    recent.find((r) => r.path === path)?.name ?? splitPath(path.replaceAll('\\', '/')).name
  setApp({
    tabs: openTabs,
    repos: Object.fromEntries(openTabs.map((path) => [path, newTab(path, nameOf(path))])),
    active: activeTab !== null && openTabs.includes(activeTab) ? activeTab : null,
    ready: true
  })
  const { active } = getApp()
  if (active) await restoreTab(active)
  // The others only need their dot for now. The rest is read when they are shown.
  for (const path of openTabs) if (path !== active) await restoreTab(path)
}

/**
 * A folder can have another name than last time, for example when a link to it took its place. All
 * calls use the one that git gives. When that repository has a tab already, the two become one.
 */
function renameTab(from: string, { path, name }: { path: string; name: string }): void {
  setApp(({ tabs, repos: { [from]: old, ...repos }, active }) => ({
    tabs: [...new Set(tabs.map((tab) => (tab === from ? path : tab)))],
    repos: repos[path] || !old ? repos : { ...repos, [path]: { ...old, path, name } },
    active: active === from ? path : active
  }))
  for (const handler of closing) handler(from)
  saveTabs()
}

async function restoreTab(saved: string): Promise<void> {
  let path = saved
  try {
    const opened = await app.openRepo(saved)
    // It can have been closed in the meantime.
    if (opened.path !== saved && getApp().repos[saved]) renameTab(saved, opened)
    path = opened.path
    noteRecent(opened)
    if (getApp().active === path) return await refresh(path)
    const { status } = await git(path).status(0)
    if (status) patchRepo(path, (repo) => (repo.versions ? {} : { status }))
  } catch (error) {
    // Its folder may be gone.
    removeTab(path)
    showError(error)
  }
}

export function activateTab(path: string | null): void {
  setApp({ active: path, menu: null })
  saveTabs()
  if (path) void refresh(path)
}

function removeTab(path: string): void {
  const draft = getApp().repos[path]?.draft
  if (draft && (draft.summary || draft.body)) drafts.set(path, draft)
  else drafts.delete(path)
  setApp((state) => {
    const position = state.tabs.indexOf(path)
    const tabs = state.tabs.filter((tab) => tab !== path)
    const repos = { ...state.repos }
    delete repos[path]
    const active = state.active === path ? (tabs[Math.min(position, tabs.length - 1)] ?? null) : state.active
    return { tabs, repos, active }
  })
  for (const handler of closing) handler(path)
  saveTabs()
}

export function closeTab(path: string): void {
  void app.closeRepo(path)
  const wasActive = getApp().active === path
  removeTab(path)
  const { active } = getApp()
  if (wasActive && active) void refresh(active)
}

export function moveTab(from: string, to: string): void {
  setApp((state) => {
    const tabs = state.tabs.filter((tab) => tab !== from)
    tabs.splice(state.tabs.indexOf(to), 0, from)
    return { tabs }
  })
  saveTabs()
}
