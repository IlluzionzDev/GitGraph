import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

type Vars = Record<string, string | undefined>

/** What the last run found out, so that the next one can start without waiting. */
interface Remembered {
  path?: string
  git?: string
}

const APPLE_LAUNCHER = '/usr/bin/git'
/** Settings from the login shell that can change what git reads. */
const READ_SETTINGS = /^(PATH|HOME|XDG_CONFIG_HOME|GIT_.*)$/

/**
 * The environment that git, hooks, editors and terminals run in.
 *
 * Apps started from the Dock or a launcher get a minimal PATH, which hides Homebrew's git, git-lfs
 * and the tools used by hooks. The user's login shell knows the right one, but asking it can take a
 * second. Reading a repository only needs the PATH, so it starts with the one from the last run.
 */
export class Environment {
  /** Filled in place, so everything that holds on to it sees the changes. */
  readonly vars: Vars = { ...process.env }
  /** Resolves when the login shell has answered. Anything that can run a user's program waits for it. */
  readonly ready: Promise<void>
  /** Resolves when git can be used to read. */
  readonly readable: Promise<void>
  /** Whether the login shell gave different settings than the ones the first reads used. */
  readsChanged = false
  private git = 'git'

  constructor(private readonly file: string) {
    delete this.vars.ELECTRON_RUN_AS_NODE
    const remembered = this.remembered()
    if (remembered.git && existsSync(remembered.git)) this.git = remembered.git
    if (!needsShell()) {
      this.ready = this.readable = Promise.resolve()
      void this.findGit()
      return
    }
    if (remembered.path) this.vars.PATH = remembered.path
    const early = { ...this.vars }
    this.ready = readShellEnv().then((vars) => {
      Object.assign(this.vars, vars)
      this.readsChanged = Object.keys(this.vars).some((key) => READ_SETTINGS.test(key) && this.vars[key] !== early[key])
      void this.findGit()
    })
    this.readable = remembered.path ? Promise.resolve() : this.ready
  }

  /** The program to run for git. */
  readonly gitProgram = (): string => {
    // It can move while the app is open, for example when Xcode is updated.
    if (this.git !== 'git' && !existsSync(this.git)) this.git = 'git'
    return this.git
  }

  private remembered(): Remembered {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>
      return {
        ...(typeof saved.path === 'string' && { path: saved.path }),
        ...(typeof saved.git === 'string' && { git: saved.git })
      }
    } catch {
      return {}
    }
  }

  /**
   * On a Mac without another git, /usr/bin/git is a launcher that looks up the real program every
   * time, which takes longer than most git commands do. Look it up once instead.
   */
  private async findGit(): Promise<void> {
    const first = (this.vars.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find(isProgram)
    const real = process.platform === 'darwin' && first === APPLE_LAUNCHER ? await appleGit(this.vars) : null
    this.git = real ?? 'git'
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify({ path: this.vars.PATH, ...(real && { git: real }) } satisfies Remembered))
    } catch {
      // The next start is slower. Nothing else depends on this file.
    }
  }
}

function needsShell(): boolean {
  return process.platform !== 'win32' && !process.env.TERM_PROGRAM && !process.env.GITGRAPH_SKIP_SHELL_ENV
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function appleGit(vars: Vars): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/xcrun', ['-f', 'git'], { env: vars as NodeJS.ProcessEnv, timeout: 5000 }, (error, stdout) => {
      const path = stdout.trim()
      resolve(!error && path !== APPLE_LAUNCHER && isProgram(path) ? path : null)
    })
  })
}

/** Asks the user's login shell for its environment. Returns nothing when it does not answer in time. */
async function readShellEnv(): Promise<Vars> {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
  const marker = randomUUID()
  const output = await new Promise<string>((resolve) => {
    const child = spawn(shell, ['-ilc', `printf '%s' ${marker}; env -0 2>/dev/null || env; printf '%s' ${marker}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true
    })
    const chunks: Buffer[] = []
    const finish = (): void => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks).toString('utf8'))
      // A startup file can leave a program running that keeps the output open.
      child.stdout.destroy()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish()
    }, 5000)
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      if (chunk.includes(marker) && Buffer.concat(chunks).toString('utf8').split(marker).length > 2) finish()
    })
    child.on('error', finish)
    child.on('close', finish)
  })

  const vars: Vars = {}
  const parts = output.split(marker)
  const body = parts.length > 2 ? parts[1]! : ''
  for (const line of body.split(body.includes('\0') ? '\0' : '\n')) {
    const equals = line.indexOf('=')
    if (equals > 0 && /^\w+$/.test(line.slice(0, equals))) vars[line.slice(0, equals)] = line.slice(equals + 1)
  }
  delete vars.ELECTRON_RUN_AS_NODE
  return vars
}
