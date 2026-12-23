import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Git and ssh run a helper program when they need a password. Ours connects back to the app, which
 * asks the user. The answer goes straight to git and is not stored here.
 */
const CLIENT = `
const socket = require('net').connect(process.env.GITGRAPH_ASKPASS_SOCKET)
let reply = ''
socket.on('connect', () => socket.write(JSON.stringify({ token: process.env.GITGRAPH_ASKPASS_TOKEN, prompt: process.argv.slice(2).join(' ') }) + '\\n'))
socket.on('data', (chunk) => (reply += chunk))
socket.on('error', () => process.exit(1))
socket.on('close', () => {
  if (!reply) process.exit(1)
  const { answer } = JSON.parse(reply)
  if (answer === null) process.exit(1)
  process.stdout.write(answer + '\\n')
})
`

// Background fetches clear the socket, so that they fail instead of asking.
const SCRIPT = `#!/bin/sh
[ -n "$GITGRAPH_ASKPASS_SOCKET" ] || exit 1
ELECTRON_RUN_AS_NODE=1 exec "$GITGRAPH_ASKPASS_NODE" "$GITGRAPH_ASKPASS_CLIENT" "$@"
`

export interface PromptRequest {
  id: number
  text: string
  secret: boolean
}

export class AskpassServer {
  private readonly token = randomBytes(24).toString('hex')
  private readonly waiting = new Map<number, Socket>()
  private readonly socketPath: string
  private nextId = 1
  private server = createServer((socket) => this.accept(socket))

  constructor(
    private readonly directory: string,
    /** Returns false when there is no window to ask in. */
    private readonly onPrompt: (request: PromptRequest) => boolean
  ) {
    const name = `gitgraph-${process.pid}-${randomBytes(4).toString('hex')}`
    this.socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`)
  }

  start(): Record<string, string> {
    mkdirSync(this.directory, { recursive: true })
    const script = join(this.directory, 'askpass.sh')
    const client = join(this.directory, 'askpass.cjs')
    writeFileSync(script, SCRIPT, { mode: 0o700 })
    chmodSync(script, 0o700)
    writeFileSync(client, CLIENT, { mode: 0o600 })
    this.server.on('error', (error) => console.error('askpass server:', error))
    this.server.listen(this.socketPath)
    return {
      GIT_ASKPASS: script,
      SSH_ASKPASS: script,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY ?? ':0',
      GITGRAPH_ASKPASS_NODE: process.execPath,
      GITGRAPH_ASKPASS_CLIENT: client,
      GITGRAPH_ASKPASS_SOCKET: this.socketPath,
      GITGRAPH_ASKPASS_TOKEN: this.token
    }
  }

  answer(id: number, answer: string | null): void {
    this.waiting.get(id)?.end(JSON.stringify({ answer }))
    this.waiting.delete(id)
  }

  /** Answers every open question with no. Nobody can do it once the window has closed. */
  cancelAll(): void {
    for (const id of this.waiting.keys()) this.answer(id, null)
  }

  stop(): void {
    this.cancelAll()
    this.server.close()
    if (process.platform !== 'win32') rmSync(this.socketPath, { force: true })
  }

  private accept(socket: Socket): void {
    let text = ''
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8')
      if (text.length > 20_000) return void socket.destroy()
      if (!text.includes('\n')) return
      try {
        const { token, prompt } = JSON.parse(text) as { token: string; prompt: string }
        if (token !== this.token) return void socket.destroy()
        const id = this.nextId++
        this.waiting.set(id, socket)
        socket.on('close', () => this.waiting.delete(id))
        // Usernames and host key questions are not secret, so they are shown while typing.
        const shown = this.onPrompt({ id, text: prompt, secret: !/^username|\(yes\/no/i.test(prompt) })
        if (!shown) this.answer(id, null)
      } catch {
        socket.destroy()
      }
    })
  }
}
