import { userInfo } from 'node:os'
import { spawn, type IPty } from 'node-pty'

export class Terminals {
  private readonly open = new Map<number, IPty>()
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
    pty.onData((data) => this.onData(id, data))
    pty.onExit(() => {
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

  closeAll(): void {
    for (const id of this.open.keys()) this.close(id)
  }
}
