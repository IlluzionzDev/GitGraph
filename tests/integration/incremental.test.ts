import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Repo } from '../../src/main/git/repo'
import { appendHistory, applyHistory, openEnds, visibleTips, type LoadedHistory } from '../../src/shared/history'
import type { RepoMeta, Versions } from '../../src/shared/types'
import { Sandbox, load } from './helpers'

/** Repeatable random numbers from 0 to 1. */
function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}

let box: Sandbox
let repo: Repo
beforeEach(async () => {
  box = new Sandbox()
  box.commit('root')
  repo = await box.open()
})
afterEach(() => box.destroy())

/** Adds commits with random parents and dates, and points random branches at them. */
function grow(random: () => number, shas: string[], count: number, skewed: boolean): void {
  const marks: string[] = []
  const commands: string[] = []
  for (let i = 0; i < count; i++) {
    const pick = (): string => {
      const all = [...shas, ...marks]
      return all[Math.max(0, all.length - 1 - Math.floor(random() ** 2 * 25))]!
    }
    const parents = [...new Set([pick(), ...(random() < 0.3 ? [pick()] : []), ...(random() < 0.05 ? [pick()] : [])])]
    // Clocks that are wrong put commits above their own children.
    const date = 1_700_000_000 + (shas.length + i) * 60 + (skewed && random() < 0.2 ? Math.floor((random() - 0.5) * 9000) : 0)
    commands.push(
      `commit refs/heads/b${Math.floor(random() * 12)}\nmark :${i + 1}\ncommitter T <t@t> ${date} +0000\ndata 1\nx\n` +
        `from ${parents[0]}\n${parents.slice(1).map((parent) => `merge ${parent}\n`).join('')}\n`
    )
    marks.push(`:${i + 1}`)
  }
  const gets = marks.map((mark) => `get-mark ${mark}\n`).join('')
  const output = execFileSync('git', ['fast-import', '--quiet', '--force', '--cat-blob-fd=1'], {
    cwd: box.root,
    input: commands.join('') + gets,
    encoding: 'utf8'
  })
  shas.push(...output.trim().split('\n'))
}

/** A tab that has the repository open, the way the interface keeps it. */
class Tab {
  history: LoadedHistory = { commits: [], rowOf: new Map(), hasMore: false }
  versions: Versions | null = null
  meta!: RepoMeta
  added = 0
  hidden: string[] = []

  private get shown(): { hidden: string[]; solo: string[] } {
    return { hidden: this.hidden, solo: [] }
  }

  async refresh(limit: number): Promise<void> {
    const snapshot = await repo.snapshot({ limit, ...this.shown }, this.versions)
    this.versions = snapshot.versions
    this.meta = snapshot.meta ?? this.meta
    if (!snapshot.history) return
    if (snapshot.history.kind === 'add') this.added++
    this.history = applyHistory(this.history, snapshot.history, visibleTips(this.meta, this.shown))
  }

  async loadMore(limit: number): Promise<void> {
    const ends = openEnds(this.history, visibleTips(this.meta, this.shown))
    const page = await repo.commitsFrom(ends, limit)
    const found = page.commits.filter((commit) => !this.history.rowOf.has(commit.sha))
    this.history = appendHistory(this.history, found, page.hasMore)
  }

  /** Every commit once, children first, and numbered by where it is. */
  check(): void {
    const { commits, rowOf } = this.history
    expect(rowOf.size).toBe(commits.length)
    commits.forEach((commit, row) => {
      expect(rowOf.get(commit.sha)).toBe(row)
      for (const parent of commit.parents) expect(rowOf.get(parent) ?? Infinity).toBeGreaterThan(row)
    })
  }

  /** What git says should be there once everything is loaded. */
  expected(): string[] {
    const tips = [...visibleTips(this.meta, this.shown)]
    return box.git('rev-list', ...tips).split('\n').toSorted()
  }
}

it.each([1, 2, 3, 4, 5, 6])('keeps a random history the same as git reads it (%i)', async (seed) => {
  const random = randomFrom(seed * 7919)
  const shas = [box.sha('HEAD')]
  grow(random, shas, 80, seed % 2 === 0)
  const tab = new Tab()
  for (let step = 0; step < 7; step++) {
    await tab.refresh(30)
    tab.check()
    if (random() < 0.5 && tab.history.hasMore) {
      await tab.loadMore(20)
      tab.check()
    }
    const branch = `refs/heads/b${Math.floor(random() * 12)}`
    const any = (): string => shas[Math.floor(random() * shas.length)]!
    const change = random()
    if (change < 0.4) grow(random, shas, 1 + Math.floor(random() * 6), seed % 2 === 0)
    else if (change < 0.6) box.git('update-ref', branch, any())
    else if (change < 0.8) box.git('update-ref', '-d', branch)
    else tab.hidden = tab.hidden.length > 0 ? [] : [branch]
  }
  await tab.refresh(30)
  while (tab.history.hasMore) await tab.loadMore(40)
  tab.check()
  expect(tab.history.commits.map((commit) => commit.sha).toSorted()).toEqual(tab.expected())
  expect(tab.added).toBeGreaterThan(0)

  // With everything loaded, changes are merged into it.
  grow(random, shas, 5, seed % 2 === 0)
  box.git('update-ref', '-d', 'refs/heads/b1')
  await tab.refresh(tab.history.commits.length)
  tab.check()
  expect(tab.history.commits.map((commit) => commit.sha).toSorted()).toEqual(tab.expected())
})

it('reads only the refs that changed, with the same result', async () => {
  const [root, second] = [box.sha('HEAD'), box.commit('second')]
  box.addOrigin()
  const update = (lines: string[]): void => void execFileSync('git', ['update-ref', '--stdin'], { cwd: box.root, input: `${lines.join('\n')}\n` })
  update(Array.from({ length: 400 }, (_, i) => `create refs/${i % 2 ? 'tags' : 'heads'}/n${i} ${i % 3 ? root : second}`))
  const same = async (): Promise<void> => expect((await load(repo)).meta.refs).toEqual((await load(await box.open())).meta.refs)
  await same()
  box.commit('third')
  await same()
  expect((await load(repo)).meta.refs.find((ref) => ref.name === 'main')).toMatchObject({ ahead: 1, behind: 0 })
  // Moving the upstream changes a branch that did not move itself.
  box.git('update-ref', 'refs/remotes/origin/main', root)
  await same()
  expect((await load(repo)).meta.refs.find((ref) => ref.name === 'main')).toMatchObject({ ahead: 2 })
  box.git('update-ref', '-d', 'refs/remotes/origin/main')
  await same()
  update(['delete refs/heads/n0', `update refs/tags/n1 ${second}`, `create refs/heads/a-new-one ${root}`])
  box.git('tag', '-a', 'annotated', '-m', 'x')
  await same()
})
