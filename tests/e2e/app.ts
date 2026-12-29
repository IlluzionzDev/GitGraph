import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron, test as base, type ElectronApplication, type Page } from '@playwright/test'
import type { Settings } from '../../src/shared/types'

// The machine's own git settings can convert line endings or answer password prompts.
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
/** Nothing answers here. Keeps the tests away from GitHub, and from the login of whoever runs them. */
const NO_GITHUB = { GITGRAPH_GITHUB_API: 'http://127.0.0.1:9', GITGRAPH_GITHUB_TOKEN: '' }
const ROOT = join(import.meta.dirname, '../..')
// Tests run in a hidden window, so that they are not in the way. On Windows and Linux such a window
// can stop drawing, which clicks wait for. Build machines show it, also when another one covers it.
const SHOWN = Boolean(process.env.CI) && process.platform !== 'darwin'
const FLAGS = SHOWN ? ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows'] : []
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

export class TestRepo {
  readonly root: string
  private clock = Math.floor(Date.now() / 1000) - 100_000

  constructor(dir: string, name = 'project') {
    this.root = join(dir, name)
    mkdirSync(this.root)
    this.git('init', '-q', '-b', 'main')
    this.git('config', 'user.name', 'Test User')
    this.git('config', 'user.email', 'test@example.com')
  }

  git(...args: string[]): string {
    const date = `${this.clock} +0000`
    return execFileSync('git', args, {
      cwd: this.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    }).trimEnd()
  }

  write(path: string, text: string): void {
    mkdirSync(dirname(join(this.root, path)), { recursive: true })
    writeFileSync(join(this.root, path), text)
  }

  read(path: string): string {
    return readFileSync(join(this.root, path), 'utf8')
  }

  commit(message: string, files: Record<string, string> = {}): string {
    this.clock += 600
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }

  subjects(): string[] {
    return this.git('log', '--format=%s').split('\n')
  }
}

export interface Launched {
  app: ElectronApplication
  page: Page
}

interface Fixtures {
  dir: string
  repo: TestRepo
  launch: (paths?: string[], settings?: Partial<Settings>, env?: Record<string, string>) => Promise<Launched>
}

export const test = base.extend<Fixtures>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright needs a destructured argument
  dir: async ({}, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gitgraph-e2e-')))
    await use(dir)
    rmSync(dir, { recursive: true, force: true })
  },
  repo: async ({ dir }, use) => {
    await use(new TestRepo(dir))
  },
  launch: async ({ dir }, use) => {
    const running: ElectronApplication[] = []
    const profile = join(dir, 'profile')
    await use(async (paths, settings, env) => {
      if (paths) {
        mkdirSync(profile, { recursive: true })
        writeFileSync(join(profile, 'settings.json'), JSON.stringify({ openTabs: paths, activeTab: paths[0] ?? null, ...settings }))
      }
      const app = await _electron.launch({
        // Set GITGRAPH_APP to the program inside a packaged build to test that instead.
        ...(process.env.GITGRAPH_APP ? { executablePath: process.env.GITGRAPH_APP, args: FLAGS } : { args: [ROOT, ...FLAGS] }),
        cwd: ROOT,
        env: {
          ...(process.env as Record<string, string>),
          ...GIT_ENV,
          ...NO_GITHUB,
          SHELL: '/bin/sh',
          GITGRAPH_USER_DATA: profile,
          GITGRAPH_HIDDEN: SHOWN ? '' : '1',
          GITGRAPH_SKIP_SHELL_ENV: '1',
          ...env
        }
      })
      running.push(app)
      const page = await app.firstWindow()
      page.on('pageerror', (error) => {
        throw error
      })
      return { app, page }
    })
    for (const app of running) await app.close().catch(() => {})
  }
})

export { expect } from '@playwright/test'

/** On Linux only the git folder is watched, so edits show up when the window gets the focus. */
export async function noticeEdits(app: ElectronApplication): Promise<void> {
  if (process.platform === 'linux') await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.emit('focus'))
}

export const row = (page: Page, text: string) => page.locator('.commit-row', { hasText: text })
export const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })
export const file = (page: Page, list: 'Staged files' | 'Unstaged files' | 'Changed files', name: string) =>
  page.getByRole('list', { name: list, exact: true }).getByRole('listitem').filter({ hasText: name })
