import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ActivityEntry, GitErrorCode, GitErrorInfo } from '../../shared/types'

export class GitError extends Error {
  constructor(readonly info: GitErrorInfo) {
    super(info.message)
    this.name = 'GitError'
  }
}

export interface RunOptions {
  cwd: string
  input?: string | Buffer
  /** Exit codes that count as success. */
  okCodes?: number[]
  env?: Record<string, string>
  signal?: AbortSignal
  onProgress?: (line: string) => void
  /** Marks commands that change the repository. They are logged and may take locks. */
  write?: boolean
  /** Allows wildcards in paths. By default paths are taken literally. */
  globs?: boolean
  /** Stops reading after this many bytes and reports `truncated`. */
  maxBytes?: number
}

export class RunResult {
  private text: string | null = null

  constructor(
    readonly buffer: Buffer,
    readonly stderr: string,
    readonly code: number,
    readonly truncated: boolean
  ) {}

  /** The output as text. File contents are often used as bytes only, so this waits until it is asked for. */
  get stdout(): string {
    return (this.text ??= this.buffer.toString('utf8'))
  }
}

const config = {
  binary: (): string => 'git',
  baseEnv: { ...process.env } as Record<string, string | undefined>,
  promptEnv: {} as Record<string, string>,
  onActivity: (_entry: ActivityEntry): void => {}
}

export function configureGit(options: Partial<typeof config>): void {
  Object.assign(config, options)
}

const FLAGS = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'log.showSignature=false']

function buildEnv(args: string[], options: RunOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...config.baseEnv, ...config.promptEnv }
  // Error messages are matched in English. Only the message language changes: LC_ALL would also
  // change the character encoding seen by hooks.
  if (env.LC_ALL) {
    env.LANG = env.LC_ALL
    delete env.LC_ALL
  }
  delete env.LANGUAGE
  // A parent git process (for example when started from a hook) must not redirect our commands.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[key]
  env.LC_MESSAGES = 'C'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_EDITOR = 'true'
  env.GIT_SEQUENCE_EDITOR = 'true'
  if (!options.globs && hasPatterns(args, options.input)) env.GIT_LITERAL_PATHSPECS = '1'
  if (!options.write) env.GIT_OPTIONAL_LOCKS = '0'
  return { ...env, ...options.env }
}

/**
 * Whether git would read a path as a pattern. Hooks see the variable that turns this off, and may
 * use patterns themselves, so it is only set when a path needs it.
 */
function hasPatterns(args: string[], input: RunOptions['input']): boolean {
  const separator = args.indexOf('--')
  const paths = separator === -1 ? [] : args.slice(separator + 1)
  if (typeof input === 'string' && args.some((arg) => arg.startsWith('--pathspec-from-file'))) paths.push(...input.split('\0'))
  return paths.some((path) => /^:|[*?[\\]/.test(path))
}

/** How long a finished command may leave its output open before it is cut off. */
const LINGER = 200
let activityId = 0

/** Adds something that the app has changed to the activity log. */
export function logActivity(entry: Omit<ActivityEntry, 'id' | 'durationMs'>): void {
  const output = entry.output.trim().slice(0, 20_000)
  config.onActivity({ ...entry, id: ++activityId, durationMs: Date.now() - entry.startedAt, output })
}

export function runGit(args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const child = spawn(config.binary(), [...FLAGS, ...args], {
      cwd: options.cwd,
      env: buildEnv(args, options),
      signal: options.signal,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let truncated = false
    let progressTail = ''
    let settled = false

    const log = (exitCode: number, output: string): void => {
      if (!options.write) return
      logActivity({ repo: options.cwd, command: `git ${args.map(quoteArg).join(' ')}`, startedAt, exitCode, output })
    }

    const fail = (info: Omit<GitErrorInfo, 'command'>, exitCode: number): void => {
      if (settled) return
      settled = true
      log(exitCode, info.stderr || info.message)
      reject(new GitError({ ...info, command: `git ${args.map(quoteArg).join(' ')}` }))
    }

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.name === 'AbortError') fail({ message: 'Cancelled', stderr: '', code: 'cancelled' }, -1)
      else if (error.code === 'ENOENT' && !existsSync(options.cwd)) {
        fail({ message: `${options.cwd} no longer exists`, stderr: '', code: 'not-a-repo' }, -1)
      } else if (error.code === 'ENOENT') {
        fail(
          { message: 'Git was not found. Install Git, then restart GitGraph.', stderr: '', code: 'git-missing' },
          -1
        )
      } else fail({ message: error.message, stderr: '', code: 'unknown' }, -1)
    })

    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return
      out.push(chunk)
      size += chunk.length
      if (options.maxBytes && size > options.maxBytes) {
        truncated = true
        child.kill()
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      err.push(chunk)
      if (!options.onProgress) return
      const parts = (progressTail + chunk.toString('utf8')).split(/[\r\n]+/)
      progressTail = parts.pop() ?? ''
      for (const part of parts) if (part.trim()) options.onProgress(part.trim())
    })

    // Git may exit before reading all of its input. The exit code reports that failure.
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')

    const finish = (exit: number | null): void => {
      if (settled) return
      const code = exit ?? (truncated ? 0 : -1)
      const result = new RunResult(Buffer.concat(out), Buffer.concat(err).toString('utf8'), code, truncated)
      if (truncated || (options.okCodes ?? [0]).includes(code)) {
        settled = true
        if (options.write) log(code, [result.stdout, result.stderr].filter(Boolean).join('\n'))
        resolve(result)
        return
      }
      const text = [result.stderr, result.stdout].map((t) => t.trim()).filter(Boolean).join('\n')
      fail({ message: summarise(text, code), stderr: text, code: classify(text) }, code)
    }
    child.on('close', finish)
    if (!options.write) return
    // A hook can start a program that keeps running and holds on to the output. Do not wait for it.
    child.on('exit', (exit) => {
      let seen = -1
      const check = (): void => {
        if (settled) return
        const now = out.length + err.length
        if (now !== seen) {
          seen = now
          setTimeout(() => setImmediate(check), LINGER)
          return
        }
        child.stdout.destroy()
        child.stderr.destroy()
        finish(exit)
      }
      check()
    })
  })
}

function quoteArg(arg: string): string {
  if (arg === '') return "''"
  return /^[\w@%+=:,./^~{}-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`
}

export function classify(text: string): GitErrorCode {
  // Messages also quote file and branch names, so match how git starts them.
  if (/^(?:CONFLICT \(|error: could not apply |.*: needs merge$|.*fix conflicts and |.*you have unmerged files|.*Resolve all conflicts )/im.test(text))
    return 'conflict'
  if (/\[rejected\]|non-fast-forward|fetch first|stale info|Not possible to fast-forward|divergent branches/i.test(text))
    return 'non-fast-forward'
  if (/no upstream branch|no tracking information|does not have any commits yet.*upstream/i.test(text))
    return 'no-upstream'
  if (/is not fully merged/i.test(text)) return 'not-merged'
  if (
    /would be overwritten by|Please commit your changes or stash|You have unstaged changes|index contains uncommitted|not uptodate\. Cannot merge|contains modified or untracked files/i.test(
      text
    )
  )
    return 'dirty-worktree'
  if (/index\.lock|Unable to create '.*\.lock'/i.test(text)) return 'locked'
  if (/Please tell me who you are|unable to auto-detect email|empty ident name/i.test(text)) return 'identity'
  if (
    /Authentication failed|could not read (Username|Password)|Permission denied \(|Host key verification failed|terminal prompts disabled/i.test(
      text
    )
  )
    return 'auth'
  if (/not a git repository/i.test(text)) return 'not-a-repo'
  return 'unknown'
}

/** Picks the most useful line out of git's output for a one-line message. */
function summarise(text: string, code: number): string {
  if (/doing so would make\s+it empty/.test(text)) return 'That would leave the last commit empty. Reset to the commit before it instead.'
  if (/\((stale info|remote ref updated since checkout)\)/.test(text)) {
    return 'Force push stopped: the remote has commits that this branch never had. Pull them first.'
  }
  const lines = text.split('\n').map((line) => line.trim())
  const important =
    lines.find((line) => /^(fatal|error):/i.test(line)) ??
    lines.find((line) => /^(CONFLICT|! \[)/.test(line)) ??
    lines.find((line) => line && !line.startsWith('hint:'))
  const message = important?.replace(/^(fatal|error):\s*/i, '').replace(/:$/, '')
  return message || `Git exited with code ${code}`
}

/** An error of our own, in the same shape as those that come from git. */
export function gitError(message: string, code: GitErrorCode = 'unknown'): GitError {
  return new GitError({ message, stderr: '', command: '', code })
}

/** Rejects ref names that git would read as an option. */
export function safeRef(ref: string): string {
  if (!ref || ref.startsWith('-') || /[\0\n]/.test(ref)) throw gitError(`"${ref}" is not a valid name`)
  return ref
}
