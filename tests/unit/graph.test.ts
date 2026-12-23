import { describe, expect, it } from 'vitest'
import { layoutGraph, type GraphNode, type GraphRow } from '../../src/shared/graph'

const graph = (text: string): GraphNode[] =>
  text
    .trim()
    .split('\n')
    .map((line) => {
      const [sha, ...parents] = line.trim().split(/\s+/)
      return { sha: sha!, parents }
    })

/** Lays out a whole history. The app only asks for the rows on screen. */
function layout(nodes: GraphNode[], options?: Parameters<typeof layoutGraph>[1]): { rows: GraphRow[]; laneCount: number } {
  const { laneCount, rowAt } = layoutGraph(nodes, options)
  return { rows: nodes.map((_, i) => rowAt(i)!), laneCount }
}

describe('layoutGraph', () => {
  it('keeps a linear history in one lane', () => {
    const { rows, laneCount } = layout(graph('c b\nb a\na'))
    expect(laneCount).toBe(1)
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0])
    expect(rows[0]!.edges).toEqual([{ kind: 'out', lane: 0 }])
    expect(rows[1]!.edges).toEqual([
      { kind: 'in', lane: 0 },
      { kind: 'out', lane: 0 }
    ])
    expect(rows[2]!.edges).toEqual([{ kind: 'in', lane: 0 }])
  })

  it('opens a lane for a merged branch and closes it where the branch started', () => {
    const { rows, laneCount } = layout(graph('m b f\nf a\nb a\na'))
    expect(laneCount).toBe(2)
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0, 0])
    expect(rows[0]!.edges).toContainEqual({ kind: 'out', lane: 1 })
    // Outer lines come first, so that the ones further left are drawn on top.
    expect(rows[3]!.edges).toEqual([
      { kind: 'in', lane: 1 },
      { kind: 'in', lane: 0 }
    ])
  })

  it('reserves lane 0 for HEAD without drawing it', () => {
    const { rows } = layout(graph('x a\nh a\na'), { head: 'h' })
    expect(rows.map((r) => r.lane)).toEqual([1, 0, 0])
    expect(rows[0]!.edges).toEqual([{ kind: 'out', lane: 1 }])
  })

  it('draws a dashed line from the working tree to HEAD', () => {
    const { rows } = layout(graph('x a\nh a\na'), { head: 'h', workingTree: true })
    expect(rows[0]!.edges).toContainEqual({ kind: 'pass', lane: 0, dashed: true })
    expect(rows[1]!.edges).toContainEqual({ kind: 'in', lane: 0, dashed: true })
  })

  it('handles octopus merges and unrelated roots', () => {
    const { rows, laneCount } = layout(graph('m a b c\na\nb\nc'))
    expect(laneCount).toBe(3)
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 1, 2])
  })

  it('connects every line to a line in the next row', () => {
    // A pseudo-random history: each commit links to one or two later ones.
    let seed = 7
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const nodes = Array.from({ length: 2000 }, (_, i) => {
      const parents = new Set<string>()
      if (i < 1999) parents.add(`c${Math.min(1999, i + 1 + random(12))}`)
      if (random(4) === 0 && i < 1990) parents.add(`c${Math.min(1999, i + 1 + random(40))}`)
      return { sha: `c${i}`, parents: [...parents] }
    })
    const { rows } = layout(nodes, { head: 'c5' })
    const below = (i: number): number[] =>
      [...new Set(rows[i]!.edges.filter((e) => e.kind !== 'in').map((e) => e.lane))].toSorted((a, b) => a - b)
    const above = (i: number): number[] =>
      [...new Set(rows[i]!.edges.filter((e) => e.kind !== 'out').map((e) => e.lane))].toSorted((a, b) => a - b)
    for (let i = 0; i < rows.length - 1; i++) expect(above(i + 1)).toEqual(below(i))
  })
})
