import { describe, expect, it } from 'vitest'
import { colorSpans, findInLog, parseLog, visibleLines } from '../../src/renderer/src/lib/log'

const at = (second: number, text: string): string => `2026-12-29T04:26:0${second}.9196176Z ${text}`
const LOG = [
  `\uFEFF${at(1, 'Current runner version')}`,
  at(1, '##[group]Run pnpm test'),
  at(1, '\u001b[36;1mpnpm test\u001b[0m'),
  at(1, '##[endgroup]'),
  at(2, 'a\rb\rdone'),
  at(3, '\u001b[31mFAIL\u001b[39m x.test.ts'),
  at(3, '##[error]Process completed with exit code 1.'),
  ''
].join('\n')

describe('parseLog', () => {
  const lines = parseLog(LOG)

  it('reads times, headings and problems', () => {
    expect(lines.map(({ kind, text, group }) => [kind, text, group])).toEqual([
      ['text', 'Current runner version', null],
      ['group', 'Run pnpm test', null],
      ['text', '\u001b[36;1mpnpm test\u001b[0m', 1],
      ['text', 'done', null],
      ['text', '\u001b[31mFAIL\u001b[39m x.test.ts', null],
      ['error', 'Process completed with exit code 1.', null]
    ])
    expect(lines[3]!.at! - lines[0]!.at!).toBe(1)
  })

  it('folds what is under a heading', () => {
    expect(visibleLines(lines, new Set())).toEqual([0, 1, 3, 4, 5])
    expect(visibleLines(lines, new Set([1]))).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('finds text also when its colour changes half way', () => {
    expect(findInLog(lines, 'fail X.')).toEqual([4])
    expect(findInLog(lines, '')).toEqual([])
  })

  it('reads a large log quickly', () => {
    const many = Array.from({ length: 200_000 }, (_, i) => at(i % 10 > 8 ? 9 : i % 10, `line ${i}`)).join('\n')
    const start = performance.now()
    expect(parseLog(many)).toHaveLength(200_000)
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('colorSpans', () => {
  it('follows the colours of a terminal', () => {
    expect(colorSpans('a\u001b[1;32mb\u001b[0mc\u001b[91md\u001b[2K')).toEqual([
      { text: 'a', color: null, bold: false },
      { text: 'b', color: 2, bold: true },
      { text: 'c', color: null, bold: false },
      { text: 'd', color: 9, bold: false }
    ])
    expect(colorSpans('\u001b[38;5;1mx\u001b[38;2;1;2;3my')).toEqual([
      { text: 'x', color: 1, bold: false },
      { text: 'y', color: 1, bold: false }
    ])
  })
})
