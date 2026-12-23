import { app, errorInfo } from '../../lib/api'
import { getApp, setApp } from '../state'
import { openRepo } from '../tabs'
import { ask, confirm, showError, updateSettings } from '../ui'

export async function browseForRepo(): Promise<void> {
  const path = await app.pickDirectory('Open a repository')
  if (path) await openOrInit(path)
}

/** Opens a folder, offering to create a repository when it is not one yet. */
export async function openOrInit(path: string): Promise<void> {
  let failure: unknown
  if (await openRepo(path, (error) => (failure = error))) return
  const { code, message } = errorInfo(failure)
  if (code !== 'not-a-repo' || !/not a git repository/i.test(message)) return showError(failure)
  if (await confirm('This folder is not a git repository', path, 'Initialise repository here')) await initAt(path)
}

async function initAt(path: string): Promise<void> {
  try {
    await app.initRepo(path)
  } catch (error) {
    return showError(error)
  }
  await openRepo(path)
}

export async function initRepo(): Promise<void> {
  const path = await app.pickDirectory('Choose a folder for the new repository')
  if (path) await initAt(path)
}

export async function cloneRepo(): Promise<void> {
  const { settings, info } = getApp()
  const result = await ask({
    title: 'Clone a repository',
    fields: [
      {
        name: 'url',
        label: 'Repository URL or path',
        placeholder: 'git@host:team/project.git',
        validate: (v) => (v.trim() ? null : 'Enter a URL or path')
      },
      {
        name: 'directory',
        label: 'Clone into',
        type: 'directory',
        value: settings.cloneDirectory || info?.home || '',
        hint: 'A folder named after the repository is created here.',
        validate: (v) => (v.trim() ? null : 'Choose a folder')
      }
    ],
    actions: [{ id: 'ok', label: 'Clone', kind: 'primary' }]
  })
  if (!result) return
  const directory = String(result.values.directory)
  setApp({ clone: { text: 'Starting…' } })
  updateSettings({ cloneDirectory: directory })
  try {
    const path = await app.clone(String(result.values.url), directory)
    setApp({ clone: null })
    await openRepo(path)
  } catch (error) {
    setApp({ clone: null })
    showError(error)
  }
}
