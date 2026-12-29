/** Reads the log of a job in a pipeline. */

export type LineKind = 'text' | 'group' | 'command' | 'error' | 'warning' | 'notice' | 'debug'

export interface LogLine {
  kind: LineKind
  text: string
  /** When it was written, in seconds. */
  at: number | null
  /** The heading that it is folded under. */
  group: number | null
}

const STAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.\d+Z ?/
const MARK = /^##\[(\w+)\](.*)$/s
const KINDS: Record<string, LineKind> = {
  group: 'group', section: 'group', command: 'command', error: 'error', warning: 'warning', notice: 'notice', debug: 'debug'
}

export function parseLog(text: string): LogLine[] {
  const lines: LogLine[] = []
  let group: number | null = null
  let stamp = ''
  let at: number | null = null
  const rows = text.split('\n')
  if (rows.at(-1) === '') rows.pop()
  for (const row of rows) {
    const found = STAMP.exec(row)
    // Most lines were written in the same second as the one before. Reading a date takes a while.
    if (found && found[1] !== stamp) {
      stamp = found[1]!
      at = Date.parse(`${stamp}Z`) / 1000
    }
    let rest = found ? row.slice(found[0].length) : row
    if (rest.endsWith('\r')) rest = rest.slice(0, -1)
    // A progress bar writes over its own line. Only what it ended with matters.
    const over = rest.lastIndexOf('\r')
    if (over !== -1) rest = rest.slice(over + 1)
    const mark = rest.startsWith('##[') ? MARK.exec(rest) : null
    if (mark?.[1] === 'endgroup') {
      group = null
      continue
    }
    const kind = (mark && KINDS[mark[1]!]) || 'text'
    if (kind === 'group') {
      group = lines.length
      lines.push({ kind, text: mark![2]!, at, group: null })
    } else lines.push({ kind, text: kind === 'text' ? rest : mark![2]!, at, group })
  }
  return lines
}

/** The lines to show, given which groups are open. */
export function visibleLines(lines: LogLine[], open: ReadonlySet<number>): number[] {
  const shown: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const { group } = lines[i]!
    if (group === null || open.has(group)) shown.push(i)
  }
  return shown
}

// eslint-disable-next-line no-control-regex -- this is how terminals mark colours
const ESCAPES = /\u001b\[([\d;]*)([A-Za-z])/g

export const plainText = (text: string): string => (text.includes('\u001b') ? text.replace(ESCAPES, '') : text)

/** Finds the lines that contain a text. */
export function findInLog(lines: LogLine[], query: string): number[] {
  const wanted = query.toLowerCase()
  if (!wanted) return []
  const found: number[] = []
  for (let i = 0; i < lines.length; i++) if (plainText(lines[i]!.text).toLowerCase().includes(wanted)) found.push(i)
  return found
}

export interface Span {
  text: string
  /** One of the sixteen colours of a terminal. */
  color: number | null
  bold: boolean
}

/** Splits a line where a terminal would change colour. */
export function colorSpans(text: string): Span[] {
  if (!text.includes('\u001b')) return [{ text, color: null, bold: false }]
  const spans: Span[] = []
  let color: number | null = null
  let bold = false
  let from = 0
  const add = (to: number): void => {
    if (to > from) spans.push({ text: text.slice(from, to), color, bold })
  }
  for (const match of text.matchAll(ESCAPES)) {
    add(match.index)
    from = match.index + match[0].length
    if (match[2] !== 'm') continue
    const codes = (match[1] || '0').split(';').map(Number)
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!
      if (code === 0) [color, bold] = [null, false]
      else if (code === 1) bold = true
      else if (code === 22) bold = false
      else if (code === 39) color = null
      else if (code >= 30 && code <= 37) color = code - 30
      else if (code >= 90 && code <= 97) color = code - 82
      else if (code === 38 || code === 48) {
        // The first sixteen of a larger palette are the same ones. Others are left as they are.
        if (codes[i + 1] === 5) {
          const index = codes[i + 2] ?? 16
          if (code === 38 && index < 16) color = index
          i += 2
        } else if (codes[i + 1] === 2) i += 4
      }
    }
  }
  add(text.length)
  return spans
}
