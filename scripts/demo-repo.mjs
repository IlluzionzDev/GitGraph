// Builds the made-up project shown in the screenshots. The people in it don't exist.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const HOUR = 3600
/** Keeps this computer's own git settings out of it. */
const QUIET = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const YOU = 'Alex Rivera'
const MIA = 'Mia Chen'
const PRIYA = 'Priya Nair'
const TANE = 'Tane Walker'

const TIDES = `import { readTable, type Row } from './table'
import type { Station } from './stations'

export interface Tide {
  time: Date
  height: number
  kind: 'high' | 'low'
}

const toTide = (row: Row): Tide => ({
  ...row,
  time: new Date(row.time)
})

/** The tides for one day, earliest first. */
export async function tidesFor(at: Station, day: Date) {
  const rows = await readTable(at.id)
  const today = day.toDateString()
  return rows
    .map(toTide)
    .filter((t) => t.time.toDateString() === today)
}

export function describe(tide: Tide) {
  const time = tide.time.toLocaleTimeString()
  const height = tide.height + ' m'
  return [tide.kind, time, height].join(', ')
}
`

const CURVE = `import type { Tide } from '../tides'

export interface Point {
  x: number
  y: number
}

/** Heights between two tides follow half a cosine wave. */
export function heightAt(before: Tide, after: Tide, time: number): number {
  const start = before.time.getTime()
  const progress = (time - start) / (after.time.getTime() - start)
  const middle = (before.height + after.height) / 2
  return middle + ((before.height - after.height) / 2) * Math.cos(progress * Math.PI)
}
`

const AXIS = `import type { Point } from './curve'

const HOURS = [0, 6, 12, 18, 24]

export interface Axis {
  ticks: Point[]
  labels: string[]
}

/** Puts a tick every six hours along the bottom of the chart. */
export function timeAxis(width: number, height: number): Axis {
  const ticks = HOURS.map((hour) => ({ x: (hour / 24) * width, y: height }))
  const labels = HOURS.map((hour) => String(hour) + ':00')
  return { ticks, labels }
}

/** Rounds the highest tide up to the next half metre. */
export function topOf(heights: number[]): number {
  return Math.ceil(Math.max(...heights) * 2) / 2
}

export function toPath(points: Point[]): string {
  return points.map((point, i) => (i === 0 ? 'M' : 'L') + point.x + ' ' + point.y).join(' ')
}
`

/** A repository, and a clock that says how long ago the next commit was made. */
function repository(root) {
  mkdirSync(root, { recursive: true })
  const now = Math.floor(Date.now() / 1000)
  let author = YOU
  let date = now
  const git = (...args) => {
    const who = { NAME: author, EMAIL: `${author.toLowerCase().replace(' ', '.')}@example.com`, DATE: `${date} +0000` }
    const env = Object.fromEntries(Object.entries(who).flatMap(([key, value]) => [[`GIT_AUTHOR_${key}`, value], [`GIT_COMMITTER_${key}`, value]]))
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...env, ...QUIET } })
  }
  const as = (name, hoursAgo) => {
    author = name
    date = now - Math.round(hoursAgo * HOUR)
  }
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const edit = (path, ...changes) => {
    let text = readFileSync(join(root, path), 'utf8')
    for (const [from, to] of changes) {
      if (!text.includes(from)) throw new Error(`${path} has no "${from}"`)
      text = text.replace(from, () => to)
    }
    writeFileSync(join(root, path), text)
  }
  const commit = (name, hoursAgo, message) => {
    as(name, hoursAgo)
    git('add', '-A')
    git('commit', '-q', '-m', message)
  }
  const merge = (name, hoursAgo, branch) => {
    as(name, hoursAgo)
    git('merge', '-q', '--no-ff', '-m', `Merge branch '${branch}'`, branch)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', YOU)
  git('config', 'user.email', 'alex.rivera@example.com')
  return { root, git, as, write, edit, commit, merge }
}

/** Makes `tidepool` in this folder, on a feature branch with work in progress. */
export function buildDemo(dir) {
  const repo = repository(join(dir, 'tidepool'))
  const { git, as, write, edit, commit, merge } = repo

  write('README.md', '# Tidepool\n\nTide times for the coast near you.\n')
  write('package.json', '{\n  "name": "tidepool",\n  "version": "1.0.0",\n  "type": "module"\n}\n')
  commit(MIA, 260, 'Set up the project')
  write('src/table.ts', "export interface Row {\n  time: string\n  height: number\n  kind: 'high' | 'low'\n}\n\nexport async function readTable(id: string): Promise<Row[]> {\n  const response = await fetch(`/tables/${id}.json`)\n  return response.json()\n}\n")
  write('src/stations.ts', 'export interface Station {\n  id: string\n  name: string\n  timeZone: string\n}\n')
  write('src/tides.ts', TIDES)
  commit(MIA, 236, 'Read tide tables')
  write('src/styles.css', ':root {\n  --water: #2f7fd1;\n  --sand: #f3ead7;\n}\n\nbody {\n  margin: 0;\n  background: var(--sand);\n}\n')
  commit(TANE, 214, 'Add base styles')
  git('tag', 'v1.0.0')

  git('checkout', '-q', '-b', 'feature/moon-phases')
  write('src/moon.ts', "const MONTH = 29.530588\n\n/** 0 is a new moon and 0.5 a full one. */\nexport function phase(date: Date): number {\n  const days = date.getTime() / 86_400_000 - 10_962.6\n  return (days % MONTH) / MONTH\n}\n")
  commit(PRIYA, 190, 'Work out the phase of the moon')

  git('checkout', '-q', 'main')
  write('src/cache.ts', 'const tables = new Map<string, unknown>()\n\nexport function remember<T>(key: string, read: () => T): T {\n  if (!tables.has(key)) tables.set(key, read())\n  return tables.get(key) as T\n}\n')
  commit(MIA, 172, 'Remember tables that were already read')

  git('checkout', '-q', '-b', 'fix/time-zones')
  edit(
    'src/tides.ts',
    ["import type { Station } from './stations'\n", "import type { Station } from './stations'\nimport { clock, sameDay } from './time'\n"],
    ['  const today = day.toDateString()\n', ''],
    ['(t) => t.time.toDateString() === today)', '(t) => sameDay(t.time, day, at.timeZone))'],
    ['describe(tide: Tide) {\n  const time = tide.time.toLocaleTimeString()', 'describe(tide: Tide, at: Station) {\n  const time = clock(tide.time, at.timeZone)']
  )
  write('src/time.ts', "/** Whether two moments fall on the same calendar day in a time zone. */\nexport function sameDay(a: Date, b: Date, timeZone: string): boolean {\n  const day = new Intl.DateTimeFormat('en-CA', { timeZone })\n  return day.format(a) === day.format(b)\n}\n\nexport const clock = (time: Date, timeZone: string): string => time.toLocaleTimeString('en-NZ', { timeZone, timeStyle: 'short' })\n")
  write('tests/time.test.ts', "import { expect, test } from 'vitest'\nimport { sameDay } from '../src/time'\n\ntest('counts the day where the station is', () => {\n  const late = new Date('2026-03-01T11:30:00Z')\n  const early = new Date('2026-03-01T10:30:00Z')\n  expect(sameDay(late, early, 'Pacific/Auckland')).toBe(false)\n  expect(sameDay(late, early, 'UTC')).toBe(true)\n})\n")
  commit(TANE, 150, "Show times in the station's own time zone\n\nPeople planning a trip from abroad saw the tides hours off, and some on the wrong day. Days and times now follow the station.")

  git('checkout', '-q', 'feature/moon-phases')
  edit('src/moon.ts', ['export function phase', 'export const isSpring = (date: Date): boolean => Math.abs((phase(date) * 2) % 1) < 0.07\n\nexport function phase'])
  commit(PRIYA, 146, 'Point out spring tides')
  git('checkout', '-q', 'main')
  merge(MIA, 126, 'fix/time-zones')
  merge(MIA, 102, 'feature/moon-phases')
  git('tag', 'v1.1.0')

  git('checkout', '-q', '-b', 'feature/offline')
  write('src/store.ts', "export async function save(id: string, rows: unknown): Promise<void> {\n  const cache = await caches.open('tides')\n  await cache.put(id, Response.json(rows))\n}\n")
  commit(PRIYA, 97, 'Keep the last week of tides on the phone')

  git('checkout', '-q', 'main')
  edit('src/tides.ts', ["tide.height + ' m'", "tide.height.toFixed(1) + ' m'"])
  commit(TANE, 80, 'Round heights to one decimal')

  git('checkout', '-q', 'feature/offline')
  edit(
    'src/tides.ts',
    ["kind: 'high' | 'low'\n}", "kind: 'high' | 'low'\n  saved?: boolean\n}"],
    ["tide.height + ' m'\n  return [tide.kind, time, height]", "tide.height + ' m'\n  const from = tide.saved ? 'saved' : 'live'\n  return [tide.kind, time, height, from]"]
  )
  commit(PRIYA, 74, 'Say when tides come from the phone')

  git('checkout', '-q', 'main')
  git('checkout', '-q', '-b', 'fix/station-search')
  edit('src/stations.ts', ['  timeZone: string\n}\n', "  timeZone: string\n}\n\nexport function search(stations: Station[], text: string): Station[] {\n  const wanted = text.trim().toLocaleLowerCase()\n  return stations.filter((station) => station.name.toLocaleLowerCase().includes(wanted))\n}\n"])
  commit(TANE, 71, 'Find stations by any part of their name')
  git('checkout', '-q', 'main')
  write('src/warnings.ts', 'export const STORM_SURGE = 0.4\n')
  commit(MIA, 55, 'Warn about storm surges')
  merge(MIA, 50, 'fix/station-search')

  git('checkout', '-q', '-b', 'feature/tide-chart')
  write('src/chart/curve.ts', CURVE)
  commit(YOU, 46, 'Draw the day as a curve')
  write('src/chart/axis.ts', AXIS)
  commit(YOU, 30, 'Label the hours along the bottom')
  write('src/chart/marks.ts', "import type { Tide } from '../tides'\n\nexport const marks = (tides: Tide[]) => tides.map((tide) => ({ at: tide.time, high: tide.kind === 'high' }))\n")
  commit(YOU, 27, 'Mark high and low water')

  git('checkout', '-q', 'feature/offline')
  edit('src/store.ts', ['export async function save', '/** Browsers may clear this when space runs out. */\nexport async function save'])
  commit(PRIYA, 25, 'Note that browsers can clear saved tides')

  git('checkout', '-q', 'main')
  edit('src/styles.css', ['--sand: #f3ead7;', '--sand: #f3ead7;\n  --storm: #c2502e;'])
  commit(TANE, 22, 'Make warnings stand out')

  // The team's shared copy. It is ahead of this one on main, and behind on the chart.
  const shared = join(dir, 'shared.git')
  execFileSync('git', ['init', '-q', '--bare', shared])
  git('remote', 'add', 'origin', shared)
  git('checkout', '-q', 'feature/tide-chart')
  git('push', '-q', '-u', 'origin', 'feature/tide-chart', 'feature/offline')
  git('checkout', '-q', 'main')
  write('src/regions/fiordland.ts', "export const FIORDLAND = ['milford-sound', 'doubtful-sound', 'dusky-sound']\n")
  commit(MIA, 5, 'Add stations in Fiordland')
  git('push', '-q', '-u', 'origin', 'main', '--tags')
  git('reset', '-q', '--hard', 'HEAD~1')

  git('checkout', '-q', 'feature/tide-chart')
  write('src/chart/pointer.ts', "import type { Point } from './curve'\n\nexport function nearest(points: Point[], x: number): Point | undefined {\n  return points.toSorted((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]\n}\n")
  commit(YOU, 4, 'Follow the pointer along the curve')
  edit('src/chart/marks.ts', ['export const marks', '/** Where to put the high and low water labels. */\nexport const marks'])
  commit(YOU, 3, 'Fix a typo in the labels')
  write('src/chart/grid.ts', 'export const GRID = 4\n')
  commit(YOU, 2, 'Try a grid behind the curve')
  edit('src/styles.css', ['body {', '.chart {\n  color: var(--water);\n}\n\nbody {'])
  commit(YOU, 1.5, 'Use the water colour for the curve')

  as(YOU, 1)
  write('src/chart/night.ts', 'export const NIGHT = 0.12\n')
  git('stash', 'push', '-q', '-u', '-m', 'Shade the hours after sunset')

  // Work in progress: one file staged, two changed and one new.
  edit('src/chart/curve.ts', ['export interface Point', '/** A position in the chart, in pixels. */\nexport interface Point'])
  git('add', '-A')
  edit(
    'src/chart/axis.ts',
    ['const HOURS = [0, 6, 12, 18, 24]', 'const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24]'],
    ['/** Puts a tick every six hours', '/** Puts a tick every three hours'],
    ["  const labels = HOURS.map((hour) => String(hour) + ':00')", "  const labels = HOURS.map((hour) => `${String(hour).padStart(2, '0')}:00`)"],
    ['/** Rounds the highest tide up to the next half metre. */\nexport function topOf(heights: number[]): number {\n', '/** Rounds the highest tide up to the next half metre. */\nexport function topOf(heights: number[]): number {\n  if (heights.length === 0) return 1\n']
  )
  edit('src/styles.css', ['  color: var(--water);', '  color: var(--water);\n  stroke-width: 2px;'])
  write('src/chart/legend.ts', "export const LEGEND = { high: 'High water', low: 'Low water' }\n")
  return repo.root
}

/** A copy of the project on main, in a merge that stopped at a conflict. */
export function buildConflict(source, dir) {
  const root = join(dir, 'tidepool')
  cpSync(source, root, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env: { ...process.env, ...QUIET } })
  git('reset', '-q', '--hard')
  git('clean', '-fdq')
  git('checkout', '-q', 'main')
  try {
    git('merge', 'feature/offline')
  } catch {
    return root
  }
  throw new Error('The merge was supposed to stop at a conflict')
}

/** A second project, so that there is more than one tab. */
export function buildSecond(dir) {
  const repo = repository(join(dir, 'tide-tables'))
  repo.write('README.md', '# Tide tables\n')
  repo.commit(MIA, 300, 'Add the first tables')
  return repo.root
}
