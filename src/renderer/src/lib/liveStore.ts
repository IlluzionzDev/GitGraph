import type { Versioned } from '../../../shared/provider'
import type { GitErrorInfo } from '../../../shared/types'
import { errorInfo } from './api'

/** Something that changes elsewhere, as it was when last asked for. */
export interface Live<T> {
  value: T | null
  /** Why the last attempt failed. The value is then the one from before. */
  error: GitErrorInfo | null
}

export interface Source<T> {
  load: (known: string | null) => Promise<Versioned<T>>
  /** How long a value is good for, in milliseconds. */
  every: (value: T | null) => number
}

interface Entry {
  state: Live<unknown>
  version: string | null
  source: Source<unknown>
  watchers: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
  loading: Promise<void> | null
  /** Goes up when the value changes here, or has to be read again. An answer to an older question is then dropped. */
  epoch: number
  /** When it was last asked for. */
  askedAt: number
  failures: number
}

/** How many values are kept that nothing on screen needs, so that going back is instant. */
const KEPT = 60
/** The longest pause after repeated failures. */
const MAX_PAUSE = 5 * 60_000

const NEVER = -Infinity
const EMPTY: Live<never> = { value: null, error: null }
/** Trying again does not help with these until someone does something. */
const FINAL: ReadonlySet<string> = new Set(['signed-out'])

/**
 * Keeps values fresh for as long as something on screen shows them. Nothing is asked for otherwise,
 * also when the window cannot be seen. A value that was shown before is there at once, and is then
 * read again if it has become old.
 */
export class LiveStore {
  private readonly entries = new Map<string, Entry>()
  private visible = true

  /** Pauses while the window cannot be seen. */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    for (const entry of this.entries.values()) {
      if (visible) this.schedule(entry)
      else this.pause(entry)
    }
  }

  get<T>(key: string): Live<T> {
    return (this.entries.get(key)?.state ?? EMPTY) as Live<T>
  }

  watch<T>(key: string, source: Source<T>, onChange: () => void): () => void {
    // One key always stands for values of the same type.
    const known = source as Source<unknown>
    const entry: Entry = this.entries.get(key) ?? {
      state: EMPTY, version: null, source: known, watchers: new Set(), timer: null, loading: null, epoch: 0, askedAt: NEVER, failures: 0
    }
    // Moves it to the end, where the ones in use are.
    this.entries.delete(key)
    this.entries.set(key, entry)
    entry.source = known
    entry.watchers.add(onChange)
    this.schedule(entry)
    return () => {
      entry.watchers.delete(onChange)
      if (entry.watchers.size > 0) return
      this.pause(entry)
      this.dropOld()
    }
  }

  /** Reads everything whose key starts like this again: now if it is on screen, or else when it is next. */
  refresh(prefix: string): Promise<void> {
    const reading: Promise<void>[] = []
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue
      entry.epoch++
      entry.askedAt = NEVER
      entry.failures = 0
      if (entry.state.error) this.update(entry, { ...entry.state, error: null })
      if (entry.watchers.size > 0) reading.push(this.load(entry))
    }
    return Promise.all(reading).then(() => {})
  }

  /** Changes a value here first. What the service says replaces it once it is read again. */
  patch<T>(key: string, change: (value: T) => T): void {
    const entry = this.entries.get(key)
    if (!entry || entry.state.value === null) return
    entry.epoch++
    entry.version = null
    this.update(entry, { ...entry.state, value: change(entry.state.value as T) })
  }

  /** Forgets values. Those on screen are read again. */
  clear(prefix = ''): void {
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue
      this.pause(entry)
      if (entry.watchers.size === 0) this.entries.delete(key)
      else {
        entry.version = null
        this.update(entry, EMPTY)
      }
    }
    void this.refresh(prefix)
  }

  private dropOld(): void {
    let unused = 0
    for (const { watchers } of this.entries.values()) if (watchers.size === 0) unused++
    for (const [key, { watchers }] of this.entries) {
      if (unused <= KEPT) return
      if (watchers.size > 0) continue
      this.entries.delete(key)
      unused--
    }
  }

  private pause(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
  }

  private schedule(entry: Entry): void {
    this.pause(entry)
    if (!this.visible || entry.watchers.size === 0 || entry.loading) return
    const { state, failures, askedAt } = entry
    if (askedAt === NEVER) return void this.load(entry)
    if (failures > 0 && FINAL.has(state.error?.code ?? '')) return
    const every = entry.source.every(state.value)
    const pause = failures ? Math.min(MAX_PAUSE, Math.max(every, 5000) * 2 ** (failures - 1)) : every
    if (pause === Infinity) return
    const wait = askedAt + pause - Date.now()
    if (wait <= 0) void this.load(entry)
    else entry.timer = setTimeout(() => void this.load(entry), wait)
  }

  private load(entry: Entry): Promise<void> {
    this.pause(entry)
    // One at a time. If it is out of date by the time it is there, it is read again.
    entry.loading ??= this.read(entry).finally(() => {
      entry.loading = null
      this.schedule(entry)
    })
    return entry.loading
  }

  private async read(entry: Entry): Promise<void> {
    for (;;) {
      const { epoch, version: known } = entry
      entry.askedAt = Date.now()
      try {
        const { version, value } = await entry.source.load(known)
        if (entry.epoch !== epoch) continue
        entry.failures = 0
        entry.version = version
        if (value !== undefined) this.update(entry, { value, error: null })
        else if (entry.state.error) this.update(entry, { ...entry.state, error: null })
      } catch (error) {
        if (entry.epoch !== epoch) continue
        entry.failures++
        const info = errorInfo(error)
        if (entry.state.error?.message !== info.message) this.update(entry, { ...entry.state, error: info })
      }
      return
    }
  }

  private update(entry: Entry, state: Live<unknown>): void {
    entry.state = state
    for (const notify of entry.watchers) notify()
  }
}
