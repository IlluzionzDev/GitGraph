export const shortSha = (sha: string): string => sha.slice(0, 7)

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'always', style: 'long' })
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60]
]

/** Commits can hold dates that do not exist. */
function write(format: Intl.DateTimeFormat, seconds: number): string {
  const date = new Date(seconds * 1000)
  return Number.isNaN(date.getTime()) ? 'unknown date' : format.format(date)
}

/** Recent times read best as an age. After four weeks the date itself says more. */
export function timeAgo(seconds: number): string {
  const age = seconds - Date.now() / 1000
  if (Math.abs(age) > 28 * 86_400) return write(dateOnly, seconds)
  for (const [unit, size] of UNITS) {
    if (Math.abs(age) >= size) return relative.format(Math.trunc(age / size), unit)
  }
  return 'just now'
}

export const fullDate = (seconds: number): string => write(absolute, seconds)

export const formatDate = (seconds: number, useRelative: boolean): string =>
  useRelative ? timeAgo(seconds) : fullDate(seconds)

/** How long something took, or has been going on. Whole seconds are precise enough. */
export function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const [hours, minutes, rest] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
  if (hours) return `${hours}h ${minutes}m`
  return minutes ? `${minutes}m ${rest}s` : `${rest}s`
}

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/)
  const letters = words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : (words[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}

export function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/')
  return { dir: slash === -1 ? '' : path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

/** Applies git's rules for branch and tag names. Returns the problem, or null. */
export function refNameProblem(name: string, taken: ReadonlySet<string> = new Set()): string | null {
  if (!name) return 'Enter a name'
  if (taken.has(name)) return `${name} already exists`
  if (/\s/.test(name)) return 'Names cannot contain spaces'
  // eslint-disable-next-line no-control-regex -- git forbids control characters
  if (/[~^:?*[\\\u0000-\u001f\u007f]|\.\.|@\{|\/\/|\.lock(\/|$)|(^|\/)\.|^[-/]|[/.]$|^@$/.test(name)) {
    return 'That name is not allowed by git'
  }
  return null
}

export interface MessageParts {
  summary: string
  body: string
}

export function splitMessage(message: string): MessageParts {
  const [summary = '', ...body] = message.split('\n')
  return { summary, body: body.join('\n').trim() }
}

export const joinMessage = ({ summary, body }: MessageParts): string =>
  [summary.trim(), body.trim()].filter(Boolean).join('\n\n')

/** Writes a path for .gitignore, where some characters would otherwise make it a pattern. */
export const ignorePattern = (path: string): string => path.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')

/** Orders names the way people do, with v2 before v10. Making a comparer is slow, so there is one. */
export const byName = new Intl.Collator(undefined, { numeric: true }).compare

export const laneColor = (lane: number): string => `var(--lane-${lane % 10})`
