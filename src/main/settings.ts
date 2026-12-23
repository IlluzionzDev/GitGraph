import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '../shared/types'

/** Dragging a panel changes a setting many times a second, so wait for a pause before writing. */
const DELAY = 300

export class SettingsStore {
  private value: Settings
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly file: string) {
    let saved: Partial<Settings> = {}
    try {
      saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>
    } catch {
      // First run, or an unreadable file: start from the defaults.
    }
    this.value = merge(DEFAULT_SETTINGS, saved)
  }

  get(): Settings {
    return this.value
  }

  update(patch: Partial<Settings>): void {
    this.value = merge(this.value, patch)
    this.timer ??= setTimeout(() => this.save(), DELAY)
  }

  /** Writes changes that are still waiting. Call this before the app quits. */
  save(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      // Write then rename, so a crash cannot leave a half-written file.
      const temporary = `${this.file}.tmp`
      writeFileSync(temporary, JSON.stringify(this.value, null, 2))
      renameSync(temporary, this.file)
    } catch (error) {
      // The app works without it. They are only forgotten when it closes.
      console.error('The settings could not be saved.', error)
    }
  }
}

/** Applies known keys only, and ignores values of the wrong type. */
function merge(base: Settings, patch: Partial<Settings>): Settings {
  const result: Record<string, unknown> = { ...base }
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const value = (patch as Record<string, unknown>)[key]
    if (value === undefined) continue
    const valid =
      fallback === null
        ? value === null || typeof value === 'string'
        : Array.isArray(fallback)
          ? Array.isArray(value)
          : typeof value === typeof fallback && value !== null
    if (valid) result[key] = value
  }
  return result as unknown as Settings
}
