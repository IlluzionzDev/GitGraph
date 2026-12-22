import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

/**
 * Apps started from the Dock or a launcher get a minimal PATH, which hides Homebrew's git, git-lfs
 * and the tools used by hooks. Ask the user's login shell for its environment instead.
 */
export async function loadShellEnv(): Promise<Record<string, string | undefined>> {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (process.platform === 'win32' || process.env.TERM_PROGRAM || process.env.GITGRAPH_SKIP_SHELL_ENV) return env

  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
  const marker = randomUUID()
  const output = await new Promise<string>((resolve) => {
    const child = spawn(shell, ['-ilc', `printf '%s' ${marker}; env -0 2>/dev/null || env; printf '%s' ${marker}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true
    })
    let text = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve('')
    }, 5000)
    child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
    child.on('error', () => resolve(''))
    child.on('close', () => {
      clearTimeout(timer)
      resolve(text)
    })
  })

  const body = output.split(marker)[1]
  if (!body) return env
  for (const line of body.split(body.includes('\0') ? '\0' : '\n')) {
    const equals = line.indexOf('=')
    if (equals > 0 && /^\w+$/.test(line.slice(0, equals))) env[line.slice(0, equals)] = line.slice(equals + 1)
  }
  return env
}
