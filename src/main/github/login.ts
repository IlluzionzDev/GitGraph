import { execFile } from 'node:child_process'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { Account } from '../../shared/provider'

/** Keeps text unreadable for others, with the keychain of the system. */
export interface Vault {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

/** Asks the GitHub command line tool for its token. Null when it is not installed or not signed in. */
export function tokenFromCli(vars: Record<string, string | undefined>): Promise<string | null> {
  return new Promise((resolve) => {
    const options = { env: vars as NodeJS.ProcessEnv, timeout: 10_000, windowsHide: true }
    execFile('gh', ['auth', 'token', '--hostname', 'github.com'], options, (error, stdout) => resolve(error ? null : stdout.trim() || null))
  })
}

/**
 * Finds the token to use: one that was entered in the app, or else the one of the GitHub command
 * line tool. Tokens never leave the main process.
 */
export class Login {
  /** Undefined until it is needed, because reading it can take the keychain a moment. */
  private saved: string | null | undefined
  private fromCli: Promise<string | null> | null = null
  kept = true
  /** Who the token belongs to, once GitHub has said so. */
  user: string | null = null

  constructor(
    private readonly file: string,
    private readonly vault: Vault,
    private readonly askCli: () => Promise<string | null>
  ) {}

  private get entered(): string | null {
    return (this.saved ??= this.read())
  }

  get source(): Account['source'] {
    return this.entered ? 'token' : 'cli'
  }

  async token(): Promise<string | null> {
    if (this.entered) return this.entered
    this.fromCli ??= this.askCli()
    const token = await this.fromCli
    // It may be installed or signed in by the next time.
    if (!token) this.fromCli = null
    return token
  }

  /** Looks for another token after one was refused. Returns whether there is one. */
  async renew(refused: string): Promise<boolean> {
    if (this.entered) return false
    this.fromCli = null
    this.user = null
    const token = await this.token()
    return token !== null && token !== refused
  }

  save(token: string): void {
    this.saved = token
    this.kept = this.vault.isEncryptionAvailable()
    // Without a keychain it is better forgotten than written down where others can read it.
    if (!this.kept) return
    const temporary = `${this.file}.tmp`
    writeFileSync(temporary, this.vault.encryptString(token), { mode: 0o600 })
    renameSync(temporary, this.file)
  }

  forget(): void {
    this.saved = null
    this.fromCli = null
    this.user = null
    this.kept = true
    rmSync(this.file, { force: true })
  }

  private read(): string | null {
    try {
      return this.vault.decryptString(readFileSync(this.file)) || null
    } catch {
      return null
    }
  }
}
