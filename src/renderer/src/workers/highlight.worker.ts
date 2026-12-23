import { createHighlighterCore, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import { bundledLanguages, bundledLanguagesInfo } from 'shiki/langs'
import { bundledThemes } from 'shiki/themes'

export interface HighlightRequest {
  id: number
  text: string
  path: string
  dark: boolean
}

/** Flat triples per line: start, end, index into `colors`. */
export interface HighlightResponse {
  id: number
  lines: number[][] | null
  colors: string[]
}

const THEMES = { dark: 'github-dark-default', light: 'github-light-default' } as const
const FILE_NAMES: Record<string, string> = {
  dockerfile: 'docker',
  makefile: 'make',
  'cmakelists.txt': 'cmake',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.gitignore': 'ini',
  '.env': 'dotenv',
  'go.mod': 'go',
  'cargo.lock': 'toml',
  jenkinsfile: 'groovy'
}
const EXTENSIONS: Record<string, string> = {
  h: 'c',
  hpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  m: 'objective-c',
  mm: 'objective-cpp',
  pyi: 'python',
  mts: 'typescript',
  cts: 'typescript',
  htm: 'html',
  svg: 'xml',
  plist: 'xml',
  csproj: 'xml',
  gradle: 'groovy',
  tfvars: 'terraform',
  tf: 'terraform',
  lock: 'yaml',
  zsh: 'shellscript',
  bash: 'shellscript'
}

const languages = new Map<string, string>()
for (const info of bundledLanguagesInfo) {
  languages.set(info.id, info.id)
  for (const alias of info.aliases ?? []) languages.set(alias, info.id)
}

function languageFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (FILE_NAMES[name]) return FILE_NAMES[name]
  if (name.startsWith('dockerfile')) return 'docker'
  const extension = name.slice(name.lastIndexOf('.') + 1)
  return EXTENSIONS[extension] ?? languages.get(extension) ?? null
}

const highlighter: Promise<HighlighterCore> = createHighlighterCore({
  themes: [bundledThemes[THEMES.dark], bundledThemes[THEMES.light]],
  langs: [],
  engine: createJavaScriptRegexEngine({ forgiving: true })
})

async function highlight({ id, text, path, dark }: HighlightRequest): Promise<HighlightResponse> {
  const none: HighlightResponse = { id, lines: null, colors: [] }
  const lang = languageFor(path)
  if (!lang || text.length > 600_000) return none
  prepared.add(lang)
  const shiki = await highlighter
  await shiki.loadLanguage(bundledLanguages[lang as keyof typeof bundledLanguages])
  const { tokens } = shiki.codeToTokens(text.replace(/\r\n/g, '\n'), {
    lang,
    theme: dark ? THEMES.dark : THEMES.light,
    tokenizeMaxLineLength: 2000
  })
  const colors: string[] = []
  const indexes = new Map<string, number>()
  const lines = tokens.map((line) => {
    const flat: number[] = []
    let position = 0
    for (const token of line) {
      const end = position + token.content.length
      const color = token.color ?? ''
      let index = indexes.get(color)
      if (index === undefined) {
        index = colors.push(color) - 1
        indexes.set(color, index)
      }
      if (token.content.trim()) flat.push(position, end, index)
      position = end
    }
    return flat
  })
  return { id, lines, colors }
}

/** Uses a bit of everything, so that most of a language's patterns are ready for the first real file. */
const SAMPLE = `import { a } from 'b'
// note
/* note */
export class A<T> extends B { private c: string = "d"; get e() { return this.f(1.5, [2], { g: true }) } }
export async function h(i: number, ...j: K[]): Promise<void> {
  const l = (m) => \`n \${m}\`
  if (i === 0 && !j) { for (const o of j) { await p(o) } } else throw new Error('q')
}
const q = ({ r }: S) => <div className="t" onClick={() => u(r)}>{r && <V w={1} />} x</div>
interface R { s?: string; t(): void }
type U = keyof V | null
def w(x, y=None):
    return x
# note
key: value
.z { color: #fff; margin: 0 }
`
/** The languages worth preparing for one list of files. */
const PREPARE_LIMIT = 2
const prepared = new Set<string>()

/** The most common languages in a list of files that have not been used yet. */
function languagesToPrepare(paths: string[]): string[] {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const lang = languageFor(path)
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  const common = [...counts].toSorted((a, b) => b[1] - a[1]).slice(0, PREPARE_LIMIT)
  return common.map(([lang]) => lang).filter((lang) => !prepared.has(lang))
}

async function prepare(lang: string): Promise<void> {
  if (prepared.has(lang)) return
  prepared.add(lang)
  const shiki = await highlighter
  await shiki.loadLanguage(bundledLanguages[lang as keyof typeof bundledLanguages])
  shiki.codeToTokens(SAMPLE, { lang, theme: THEMES.dark })
}

const queue: HighlightRequest[] = []
/** Languages to get ready once there is nothing else to do. */
let upcoming: string[] = []
let working = false

async function work(): Promise<void> {
  if (working) return
  working = true
  while (queue.length > 0 || upcoming.length > 0) {
    const next = queue.shift()
    if (next) {
      const result = await highlight(next).catch((): HighlightResponse => ({ id: next.id, lines: null, colors: [] }))
      self.postMessage(result)
    } else await prepare(upcoming.shift()!).catch(() => {})
    // Let messages in, which may cancel files that are still waiting.
    await new Promise((resolve) => setTimeout(resolve))
  }
  working = false
}

self.onmessage = ({ data }: MessageEvent<HighlightRequest | { cancel: number } | { prepare: string[] }>) => {
  if ('prepare' in data) {
    upcoming = languagesToPrepare(data.prepare)
    void work()
    return
  }
  if ('cancel' in data) {
    const position = queue.findIndex(({ id }) => id === data.cancel)
    if (position !== -1) queue.splice(position, 1)
    return
  }
  queue.push(data)
  void work()
}
