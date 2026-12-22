import { userInfo } from 'node:os'
import { spawn, type IPty } from 'node-pty'

export class Terminals {
  private readonly open = new Map<number, IPty>()
  /** Includes terminals that were closed but have not finished yet. */
  private readonly running = new Set<IPty>()
  private nextId = 1

  constructor(
    private readonly env: Record<string, string | undefined>,
    private readonly onData: (id: number, data: string) => void,
    private readonly onExit: (id: number) => void
  ) {}

  create(cwd: string, cols: number, rows: number): number {
    const windows = process.platform === 'win32'
    const shell = windows ? 'powershell.exe' : this.env.SHELL || userInfo().shell || '/bin/sh'
    const env = Object.fromEntries(
      Object.entries(this.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
    const pty = spawn(shell, windows ? [] : ['-l'], {
      name: 'xterm-256color',
      cwd,
      cols: Math.max(2, cols),
      rows: Math.max(2, rows),
      env: { ...env, TERM_PROGRAM: 'GitGraph', COLORTERM: 'truecolor' }
    })
    const id = this.nextId++
    this.open.set(id, pty)
    this.running.add(pty)
    pty.onData((data) => this.onData(id, data))
    pty.onExit(() => {
      this.running.delete(pty)
      this.open.delete(id)
      this.onExit(id)
    })
    return id
  }

  write(id: number, data: string): void {
    this.open.get(id)?.write(data)
  }

  resize(id: number, cols: number, rows: number): void {
    if (cols > 1 && rows > 1) this.open.get(id)?.resize(cols, rows)
  }

  close(id: number): void {
    this.open.get(id)?.kill()
    this.open.delete(id)
  }

  get anyRunning(): boolean {
    return this.running.size > 0
  }

  /** Ends every terminal and waits for them to finish, but never for long. */
  async closeAll(): Promise<void> {
    const ended = [...this.running].map((pty) => new Promise<void>((resolve) => void pty.onExit(() => resolve())))
    for (const pty of this.running) pty.kill()
    const force = setTimeout(() => {
      // Windows has no signals, and ends the process the first time.
      if (process.platform !== 'win32') for (const pty of this.running) pty.kill('SIGKILL')
    }, 500)
    await Promise.race([Promise.all(ended), new Promise((resolve) => setTimeout(resolve, 1500))])
    clearTimeout(force)
  }
}
