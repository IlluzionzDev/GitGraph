import { setTimeout as sleep } from 'node:timers/promises'
import type { OperationKind } from '../../shared/types'
import { runGit, type RunOptions, type RunResult } from './exec'
import { Journal, sameRefs, type HeadMode, type RefState } from './journal'
import { operationId, operationInProgress } from './operation'
import type { RepoPaths } from './paths'

/** How long the user's own network commands wait for a background fetch. */
const BACKGROUND_WAIT = 5_000

interface Step {
  label: string
  mode: HeadMode
  /** Whether undoing this step also takes back changes to tags. */
  tags: boolean
}

/** A merge, rebase or pick that has stopped part way, and what things were like before it. */
interface Pending extends Step {
  before: RefState
  /** Tells it apart from an operation that is started later outside the app. */
  id: string
}

/** Runs the commands that change a repository one after another, and records how to undo them. */
export abstract class Writer {
  protected readonly journal: Journal
  protected background: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private pending: Pending | null = null

  constructor(
    readonly paths: RepoPaths,
    private readonly onProgress: (text: string) => void
  ) {
    this.journal = new Journal(paths.root)
  }

  /** Resolves once every change that was asked for has finished. */
  async idle(): Promise<void> {
    let last: Promise<unknown>
    do {
      last = this.queue
      await last
    } while (last !== this.queue)
  }

  protected get cwd(): string {
    return this.paths.root
  }

  protected get operation(): OperationKind | null {
    return operationInProgress(this.paths.gitDir)
  }

  /** Runs a command that changes the repository. */
  protected git(args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> {
    return runGit(args, { cwd: this.cwd, write: true, ...options })
  }

  /** Runs a command that only reads, and returns its output without spaces around it. */
  protected async ask(args: string[], okCodes = [0]): Promise<string> {
    return (await runGit(args, { cwd: this.cwd, okCodes })).stdout.trim()
  }

  protected config(key: string): Promise<string> {
    return this.ask(['config', '--get', key], [0, 1])
  }

  /** Runs a command that uses the network. */
  protected async remote(args: string[]): Promise<RunResult> {
    // When two fetches update the same branch at once, one of them fails.
    if (this.background) await Promise.race([this.background, sleep(BACKGROUND_WAIT, undefined, { ref: false })])
    return this.git(args, { onProgress: this.onProgress })
  }

  protected enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => {})
    return run
  }

  /** Runs a change to branches or commits, and records how to undo it. */
  protected track(label: string, mode: HeadMode, work: () => Promise<unknown>, { tags = false } = {}): Promise<void> {
    return this.enqueue(async () => {
      const before = await this.journal.capture()
      await this.checkPending(before)
      try {
        await work()
      } finally {
        await this.settle(before, { label, mode, tags })
      }
    })
  }

  /** Runs the next part of an operation that had stopped. Undo takes back all of it. */
  protected carryOn(work: () => Promise<unknown>): Promise<void> {
    return this.enqueue(async () => {
      const before = await this.journal.capture()
      await this.checkPending(before)
      try {
        await work()
      } finally {
        await this.settle(before, null)
      }
    })
  }

  /** Ends an operation, and goes back to the branch it was started from. */
  protected cancel(work: () => Promise<unknown>): Promise<void> {
    return this.enqueue(async () => {
      await this.checkPending(await this.journal.capture())
      const start = this.pending?.before
      await work()
      this.pending = null
      const { branch } = await this.journal.capture()
      if (!start?.branch || !start.sha || start.branch === branch) return
      // The operation itself is over, so a branch that cannot be switched to is no reason to fail.
      await this.git(['checkout', start.branch.replace('refs/heads/', ''), '--']).catch(() => {})
    })
  }

  /** Forgets an operation that was finished or replaced outside the app. */
  private async checkPending({ sha }: RefState): Promise<void> {
    if (this.pending && this.pending.id !== (await operationId(this.paths.gitDir, sha))) this.pending = null
  }

  private async settle(before: RefState, step: Step | null): Promise<void> {
    const after = await this.journal.capture()
    const id = await operationId(this.paths.gitDir, after.sha)
    if (id) {
      if (this.pending) {
        // Something else was done while the operation waits. Undoing the operation leaves that alone.
        const { refs } = this.pending.before
        for (const ref of new Set([...before.refs.keys(), ...after.refs.keys()])) {
          const sha = after.refs.get(ref)
          if (before.refs.get(ref) === sha || ref === after.branch) continue
          if (sha) refs.set(ref, sha)
          else refs.delete(ref)
        }
        this.pending.id = id
      } else if (step) this.pending = { ...step, mode: 'keep', before, id }
      return
    }
    const done = this.pending ?? (step && { ...step, before })
    this.pending = null
    if (!done) return
    // A fetch in the background can add tags at any time. They are not part of this step.
    const from = done.tags ? done.before : { ...done.before, refs: withTagsOf(after, done.before) }
    if (!sameRefs(from, after)) this.journal.push(this.journal.refEntry(done.label, from, after, done.mode))
  }
}

function withTagsOf(tags: RefState, rest: RefState): Map<string, string> {
  const isTag = ([ref]: [string, string]): boolean => ref.startsWith('refs/tags/')
  return new Map([...[...rest.refs].filter((entry) => !isTag(entry)), ...[...tags.refs].filter(isTag)])
}
