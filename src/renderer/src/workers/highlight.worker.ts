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

let highlighter: Promise<HighlighterCore> | null = null

async function highlight({ id, text, path, dark }: HighlightRequest): Promise<HighlightResponse> {
  const none: HighlightResponse = { id, lines: null, colors: [] }
  const lang = languageFor(path)
  if (!lang || text.length > 600_000) return none
  highlighter ??= createHighlighterCore({
    themes: [bundledThemes[THEMES.dark], bundledThemes[THEMES.light]],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true })
  })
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

self.onmessage = async (event: MessageEvent<HighlightRequest>) => {
  try {
    self.postMessage(await highlight(event.data))
  } catch {
    self.postMessage({ id: event.data.id, lines: null, colors: [] } satisfies HighlightResponse)
  }
}
