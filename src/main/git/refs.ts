import { runGit } from './exec'
import { REF_FORMAT, REF_LIST_FORMAT } from './parsers'

const ALL = ['refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash']
/** With fewer refs than this, reading all of them takes no longer than finding out which changed. */
const FEW = 300
/** With more changes than this, naming each one is no quicker than reading everything. */
const MANY_CHANGED = 200

/** The first field of a line: the full name of the ref. */
const nameOf = (line: string): string => line.slice(0, line.indexOf('\0'))

/**
 * Reads branches, remote branches and tags. Their dates, and how far each branch is ahead and
 * behind, make git open many objects. In a repository with thousands of refs, those are only read
 * again for the refs that changed.
 */
export class RefReader {
  private lines = new Map<string, string>()
  private text = ''

  constructor(private readonly cwd: string) {}

  static hasStash = (text: string): boolean => /^refs\/stash\0/m.test(text)

  /** Returns lines in `REF_FORMAT`. */
  async read(): Promise<string> {
    if (this.lines.size < FEW) return this.remember(await this.details(ALL))

    const listing = (await this.run(REF_LIST_FORMAT, ALL)).split('\n').filter(Boolean)
    const stale = this.staleRefs(listing)
    if (stale.size === 0 && listing.length === this.lines.size) return this.text
    if (stale.size > MANY_CHANGED) return this.remember(await this.details(ALL))
    const fresh = new Map<string, string>()
    if (stale.size > 0) {
      const output = await this.details([...stale])
      for (const line of output.split('\n')) if (line) fresh.set(nameOf(line), line)
    }
    const lines = listing.map(nameOf).flatMap((name) => fresh.get(name) ?? (stale.has(name) ? [] : this.lines.get(name)!))
    return this.remember(lines.join('\n'))
  }

  private async run(format: string, patterns: string[]): Promise<string> {
    return (await runGit(['for-each-ref', `--format=${format}`, ...patterns], { cwd: this.cwd })).stdout
  }

  private async details(patterns: string[]): Promise<string> {
    const text = await this.run(REF_FORMAT, patterns)
    return text.includes('\0tag\0tag\0') ? this.peel(text) : text
  }

  /** Older versions of git look through one tag only. Finds the commits behind tags of tags. */
  private async peel(text: string): Promise<string> {
    const lines = text.split('\n')
    const nested = lines.filter((line) => line.includes('\0tag\0tag\0'))
    const input = nested.map((line) => `${nameOf(line)}^{}\n`).join('')
    const { stdout } = await runGit(['cat-file', '--batch-check=%(objecttype) %(objectname)'], { cwd: this.cwd, input })
    const targets = new Map(stdout.split('\n').map((found, i) => [nested[i], found.split(' ')]))
    return lines
      .map((line) => {
        const [type, object] = targets.get(line) ?? []
        return type === 'commit' ? line.replace(/\0tag\0tag\0[0-9a-f]+/, `\0tag\0commit\0${object}`) : line
      })
      .join('\n')
  }

  private remember(text: string): string {
    this.text = text
    this.lines = new Map(text.split('\n').filter(Boolean).map((line) => [nameOf(line), line]))
    return text
  }

  /** Finds refs that are new or have moved, and branches whose upstream has. */
  private staleRefs(listing: string[]): Set<string> {
    const stale = new Set<string>()
    const present = new Set<string>()
    for (const line of listing) {
      const name = nameOf(line)
      present.add(name)
      // The short format is the start of the long one.
      if (!this.lines.get(name)?.startsWith(`${line}\0`)) stale.add(name)
    }
    const moved = new Set(stale)
    for (const name of this.lines.keys()) if (!present.has(name)) moved.add(name)
    if (moved.size === 0) return stale
    for (const line of listing) {
      const upstream = line.split('\0', 3)[2]
      if (upstream && moved.has(upstream)) stale.add(nameOf(line))
    }
    return stale
  }
}
