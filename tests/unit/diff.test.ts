import { describe, expect, it } from 'vitest'
import { buildPatch, changedRanges, hunkKeys, lineKey, parseDiff } from '../../src/shared/diff'
import { buildModel, lineFinder, rangeBetween } from '../../src/renderer/src/components/diff/model'
import { parseConflicts, resolveConflicts } from '../../src/shared/conflict'

const PATCH = `diff --git a/f.txt b/f.txt
index 111..222 100644
--- a/f.txt
+++ b/f.txt
@@ -1,4 +1,5 @@ section
 one
-two
+TWO
+extra
 three
 four
@@ -10,2 +11,1 @@
 ten
-eleven
\\ No newline at end of file
`

describe('parseDiff', () => {
  it('numbers lines on both sides', () => {
    const diff = parseDiff(PATCH)
    expect(diff.hunks).toHaveLength(2)
    expect(diff.hunks[0]!.section).toBe('section')
    expect(diff.hunks[0]!.lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['context', 1, 1],
      ['del', 2, null],
      ['add', null, 2],
      ['add', null, 3],
      ['context', 3, 4],
      ['context', 4, 5]
    ])
    expect(diff.hunks[1]!.lines.at(-1)).toMatchObject({ kind: 'del', noNewline: true })
  })

  it('does not mistake content for headers', () => {
    const diff = parseDiff('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n--- old\n+++ new\n same\n')
    expect(diff.hunks[0]!.lines.map((l) => l.text)).toEqual(['-- old', '++ new', 'same'])
    expect(diff.oldPath).toBe('x')
  })
})

describe('buildPatch', () => {
  const diff = parseDiff(PATCH)

  it('returns null when nothing is selected', () => {
    expect(buildPatch(diff, 'f.txt', new Set(), false)).toBeNull()
  })

  it('keeps unselected deletions as context when staging', () => {
    const patch = buildPatch(diff, 'f.txt', new Set([lineKey(0, 3)]), false)!
    expect(patch).toContain('@@ -1,4 +1,5 @@\n one\n two\n+extra\n three\n four\n')
  })

  it('keeps unselected additions as context when reversing', () => {
    const patch = buildPatch(diff, 'f.txt', new Set([lineKey(0, 1)]), true)!
    expect(patch).toContain('@@ -1,6 +1,5 @@\n one\n-two\n TWO\n extra\n three\n four\n')
  })

  it('selects a single hunk', () => {
    const patch = buildPatch(diff, 'f.txt', hunkKeys(diff, 1), false)!
    expect(patch).toContain('@@ -10,2 +10,1 @@\n ten\n-eleven\n\\ No newline at end of file\n')
    expect(patch).not.toContain('TWO')
  })
})

describe('changedRanges', () => {
  it('finds the changed word', () => {
    expect(changedRanges('const a = foo(1)', 'const a = bar(1)')).toEqual({ before: [[10, 13]], after: [[10, 13]] })
  })
  it('ignores lines with little in common', () => {
    expect(changedRanges('return value', 'import thing from "x"')).toBeNull()
  })
})

describe('conflicts', () => {
  const m = (c: string): string => c.repeat(24)
  const text = `a\n${m('<')} ours\nx\n${m('|')} base\nb\n${m('=')}\ny\nz\n${m('>')} theirs\nend\n`

  it('splits and rejoins', () => {
    const segments = parseConflicts(text)
    expect(segments.map((s) => s.kind)).toEqual(['common', 'conflict', 'common'])
    expect(segments[1]).toMatchObject({ ours: ['x'], base: ['b'], theirs: ['y', 'z'] })
    expect(resolveConflicts(segments, { 0: [{ side: 'theirs', line: 1 }, { side: 'ours', line: 0 }] })).toBe('a\nz\nx\nend\n')
    expect(resolveConflicts(segments, {})).toBe('a\nend\n')
  })
})

describe('commenting on lines', () => {
  const text = `@@ -1,9 +1,9 @@\n one\n two\n three\n four\n-five\n+FIVE\n six\n seven\n eight\n nine\n@@ -20,1 +20,2 @@\n twenty\n+more\n`
  const diff = parseDiff(text)

  it('finds lines by their number on each side', () => {
    const { rows } = buildModel(diff, false, false, 4)
    const { find, rowOf, canComment } = lineFinder(diff, rows)
    expect(find('old', 5)).toEqual({ hunk: 0, index: 4, side: 'old' })
    expect(find('new', 5)).toEqual({ hunk: 0, index: 5, side: 'new' })
    expect(rows[rowOf('new', 21)]).toMatchObject({ kind: 'line', hunk: 1, index: 1 })
    expect([find('new', 12), rowOf('new', 12), rowOf('new', null)]).toEqual([null, -1, -1])
    // GitHub refuses comments further than three lines from a change.
    expect(diff.hunks[0]!.lines.map((_, i) => canComment(0, i))).toEqual([false, true, true, true, true, true, true, true, true, false])
  })

  it('puts a range in order, and keeps it in one piece', () => {
    const { find } = lineFinder(diff, buildModel(diff, true, false, 4).rows)
    const [two, old, late] = [find('new', 2)!, find('old', 5)!, find('new', 21)!]
    const range = { startSide: 'new', startLine: 2, side: 'old', line: 5 }
    expect(rangeBetween(diff, two, old)).toEqual(range)
    expect(rangeBetween(diff, old, two)).toEqual(range)
    expect(rangeBetween(diff, two, late)).toBeNull()
  })
})
