import { userInfo } from 'node:os'
import { spawn, type IPty } from 'node-pty'

/** A busy terminal sends thousands of small pieces. Collect them for about one frame. */
const FRAME = 8

/** Joins text that arrives in quick succession. The first piece after a pause is not held up. */
class Batcher {
  private waiting = ''
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly send: (text: string) => void) {}

  add(text: string): void {
    this.waiting += text
    if (this.timer) return
    this.flush()
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.waiting) this.add('')
    }, FRAME)
  }

  flush(): void {
    if (this.waiting) this.send(this.waiting)
    this.waiting = ''
  }
}

export class Terminals {
  private readonly open = new Map<number, IPty>()
  /** Includes terminals that were closed but have not finished yet. */
  private readonly running = new Set<IPty>()
  private readonly ending = new WeakSet<IPty>()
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
    const output = new Batcher((text) => this.onData(id, text))
    pty.onData((text) => output.add(text))
    pty.onExit(() => {
      output.flush()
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
    const pty = this.open.get(id)
    this.open.delete(id)
    if (pty) this.end(pty)
  }

  /** Asks a terminal to finish, once. On Windows, a second time frees its memory again and crashes the app. */
  private end(pty: IPty): void {
    if (this.ending.has(pty)) return
    this.ending.add(pty)
    pty.kill()
  }

  get anyRunning(): boolean {
    return this.running.size > 0
  }

  /** Ends every terminal and waits for them to finish, but never for long. On Windows that takes over a second. */
  async closeAll(): Promise<void> {
    const ended = [...this.running].map((pty) => new Promise<void>((resolve) => void pty.onExit(() => resolve())))
    this.open.clear()
    for (const pty of this.running) this.end(pty)
    const force = setTimeout(() => {
      // Windows has no signals, and ends the process the first time.
      if (process.platform !== 'win32') for (const pty of this.running) pty.kill('SIGKILL')
    }, 500)
    await Promise.race([Promise.all(ended), new Promise((resolve) => setTimeout(resolve, 5000))])
    clearTimeout(force)
  }
}
