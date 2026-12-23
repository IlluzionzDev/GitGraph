import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Environment } from '../../src/main/environment'
import { resolveRepo } from '../../src/main/git/paths'
import type { Repo } from '../../src/main/git/repo'
import { RepoWatcher } from '../../src/main/watcher'
import { Sandbox, WINDOWS, outcome, pause } from './helpers'

let box: Sandbox
let repo: Repo
beforeEach(async () => {
  box = new Sandbox()
  box.commit('first', { 'a.txt': 'one\n' })
  repo = await box.open()
})
afterEach(() => {
  vi.unstubAllEnvs()
  box.destroy()
})

const CONTENT = { message: 'x', amend: null, noVerify: false }

describe('hooks', () => {
  it('do not hold up the app when they leave a program running', async () => {
    box.hook('post-commit', 'sleep 6 &')
    box.write('a.txt', '2\n')
    await repo.stageAll()
    const start = Date.now()
    await repo.commit(CONTENT)
    expect(Date.now() - start).toBeLessThan(3000)
    expect(box.subjects()[0]).toBe('x')
  })

  it('see the same environment as in a terminal', async () => {
    box.git('branch', 'other')
    box.hook('post-checkout', `git ls-files -- '*.txt' > "${box.dir}/seen"`)
    await repo.checkout('other', 'keep')
    expect(readFileSync(`${box.dir}/seen`, 'utf8')).toBe('a.txt\n')
  })

  it('finish before idle() resolves', async () => {
    box.hook('pre-commit', 'sleep 0.5')
    box.write('a.txt', '2\n')
    await repo.stageAll()
    void repo.commit(CONTENT)
    void repo.createTag('later', 'HEAD', '')
    await repo.idle()
    expect([box.subjects()[0], box.sha('later')]).toEqual(['x', box.sha('HEAD')])
  })
})

it('classifies errors by what git says, not by names in it', async () => {
  box.commit('c', { 'src/conflict.ts': '1\n' })
  box.git('checkout', '-q', '-b', 'fix-conflicts')
  box.commit('c2', { 'src/conflict.ts': '2\n' })
  box.git('checkout', '-q', 'main')
  box.write('src/conflict.ts', 'dirty\n')
  expect(await outcome(repo.checkout('fix-conflicts', 'keep'))).toBe('dirty-worktree')
  renameSync(box.root, `${box.root}-moved`)
  await expect(repo.status(0)).rejects.toThrow(/no longer exists/)
  renameSync(`${box.root}-moved`, box.root)
})

describe('watching', () => {
  // There only the git folder is watched, so an edit shows once it is staged.
  const LINUX = process.platform === 'linux'
  const watch = async (path = box.root): Promise<{ seen: string[]; watcher: RepoWatcher }> => {
    const seen: string[] = []
    // Changes made just before arrive late.
    await pause(700)
    const watcher = new RepoWatcher(await resolveRepo(path), (kind) => seen.push(kind))
    await pause(700)
    seen.length = 0
    return { seen, watcher }
  }

  it('reports files and refs, but nothing in ignored folders', async () => {
    box.commit('ignore', { '.gitignore': 'node_modules\nbuild/\n', 'node_modules/x/i.js': '', 'build/o.js': '' })
    const { seen, watcher } = await watch()
    for (let i = 0; i < 20; i++) box.write(`node_modules/x/${i}.js`, String(i))
    box.write('build/o.js', 'changed')
    await pause(900)
    expect(seen).toEqual([])
    box.write('a.txt', 'two\n')
    if (LINUX) box.git('add', 'a.txt')
    await vi.waitFor(() => expect(seen).toContain('files'), 4000)
    box.git('branch', 'new')
    await vi.waitFor(() => expect(seen).toContain('refs'), 4000)
    watcher.close()
  })

  it.skipIf(LINUX)('notices when a folder is no longer ignored', async () => {
    box.commit('ignore', { '.gitignore': 'build/\n', 'build/o.js': '' })
    const { seen, watcher } = await watch()
    box.write('build/o.js', '1')
    await pause(700)
    box.write('.gitignore', '')
    await vi.waitFor(() => expect(seen).toContain('files'), 4000)
    await pause(500)
    seen.length = 0
    box.write('build/o.js', '2')
    await vi.waitFor(() => expect(seen).toContain('files'), 4000)
    watcher.close()
  })

  it('works in a linked worktree', async () => {
    const linked = join(box.dir, 'linked')
    box.git('worktree', 'add', '-q', '-b', 'linked', linked)
    const { seen, watcher } = await watch(linked)
    box.gitIn(linked, 'commit', '-q', '--allow-empty', '-m', 'x')
    await vi.waitFor(() => expect(seen).toContain('refs'), 4000)
    writeFileSync(join(linked, 'n.txt'), 'n')
    if (LINUX) box.gitIn(linked, 'add', 'n.txt')
    await vi.waitFor(() => expect(seen).toContain('files'), 4000)
    watcher.close()
  })
})

describe.skipIf(WINDOWS)('the login shell', () => {
  const start = async (script: string): Promise<{ environment: Environment; file: string }> => {
    const shell = join(box.dir, 'shell')
    writeFileSync(shell, `#!/bin/sh\n${script}\nexec /bin/sh -c "$2"\n`)
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    vi.stubEnv('TERM_PROGRAM', '')
    vi.stubEnv('GITGRAPH_SKIP_SHELL_ENV', '')
    const file = join(box.dir, 'data', 'environment.json')
    return { environment: new Environment(file), file }
  }

  it('is used even when a startup file leaves a program running', async () => {
    const { environment } = await start('export FROM_PROFILE=yes\nsleep 8 &')
    const before = Date.now()
    await environment.ready
    expect(environment.vars.FROM_PROFILE).toBe('yes')
    expect(Date.now() - before).toBeLessThan(4000)
  })

  it('is not waited for by reads once its PATH is known', async () => {
    const script = 'sleep 0.5\nexport PATH="/custom/bin:$PATH"'
    const { environment, file } = await start(script)
    await environment.ready
    expect(environment.readsChanged).toBe(true)
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), 6000)
    const next = (await start(script)).environment
    const order: string[] = []
    void next.ready.then(() => order.push('ready'))
    await next.readable
    expect([order, next.vars.PATH?.startsWith('/custom/bin:')]).toEqual([[], true])
    await next.ready
    expect(next.readsChanged).toBe(false)
  })
})
