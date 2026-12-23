/**
 * Lane layout for the commit graph.
 *
 * Commits arrive children-first. Every lane remembers the commit it is waiting for and keeps its
 * column until that commit is reached, so lines never shift sideways between rows.
 *
 * One quick pass over all commits finds the number of lanes and saves the state of the lanes every
 * few rows. The lines of a row are worked out from the nearest saved state when they are needed,
 * which is only for the rows on screen.
 */

export interface GraphNode {
  sha: string
  parents: string[]
}

export type EdgeKind =
  /** Runs straight through the row. */
  | 'pass'
  /** Comes from the row above and ends at this row's commit. */
  | 'in'
  /** Leaves this row's commit for the row below. */
  | 'out'

export interface GraphEdge {
  kind: EdgeKind
  /** Lane the line occupies above (`in`), below (`out`) or both (`pass`). */
  lane: number
  /** Dashed lines lead to the working tree row or to stashes. */
  dashed?: boolean
}

export interface GraphRow {
  lane: number
  /** In drawing order: lines that only pass through are at the back. */
  edges: GraphEdge[]
}

export interface GraphLayout {
  laneCount: number
  rowAt: (index: number) => GraphRow | undefined
}

export interface LayoutOptions {
  /** Keeps lane 0 free for the history of this commit. */
  head?: string | null
  /** Draws a dashed line down lane 0 from a working tree row to HEAD. */
  workingTree?: boolean
  /** Commits whose link to their parent is dashed. */
  dashed?: ReadonlySet<string>
  /** The row of each commit, if the caller has it already. */
  rowOf?: ReadonlyMap<string, number>
}

/** Rows between two saved states. */
const BLOCK = 128
/** Blocks of finished rows to keep. A screen needs one or two. */
const KEEP = 12

/** A lane is null when it is free. Lanes are replaced and never changed, so saved states can share them. */
interface Lane {
  /** Row of the commit this lane leads to. Commits that are not loaded have a negative number. */
  target: number
  dashed: boolean
  /** Reserved lanes hold a column but draw nothing until their commit is reached. */
  hidden: boolean
}
type Lanes = (Lane | null)[]

function firstFree(lanes: Lanes, from: number): number {
  for (let i = from; i < lanes.length; i++) if (!lanes[i]) return i
  return Math.max(from, lanes.length)
}

/** Moves the lanes past one commit. Adds its lines to `edges` when given. Returns the commit's lane. */
function advance(lanes: Lanes, row: number, parents: readonly number[], dashed: boolean, edges: GraphEdge[] | null): number {
  const edge = (kind: EdgeKind, lane: number, isDashed: boolean): void => {
    edges?.push(isDashed ? { kind, lane, dashed: true } : { kind, lane })
  }
  let lane = -1
  for (let i = 0; i < lanes.length; i++) {
    const current = lanes[i]
    if (!current) continue
    if (current.target === row) {
      if (lane === -1) lane = i
      if (!current.hidden) edge('in', i, current.dashed)
      lanes[i] = null
    } else if (edges && !current.hidden) edge('pass', i, current.dashed)
  }
  if (lane === -1) lane = firstFree(lanes, 0)

  for (let index = 0; index < parents.length; index++) {
    const parent = parents[index]!
    let target = lane
    if (index > 0) {
      target = lanes.findIndex((l) => l !== null && l !== undefined && !l.hidden && l.target === parent)
      if (target === -1) target = firstFree(lanes, lane + 1)
    }
    while (lanes.length < target) lanes.push(null)
    lanes[target] ??= { target: parent, dashed, hidden: false }
    edge('out', target, dashed)
  }
  while (lanes.length > 0 && !lanes[lanes.length - 1]) lanes.pop()
  return lane
}

const DRAW_ORDER = { pass: 0, in: 1, out: 2 }

export function layoutGraph(nodes: readonly GraphNode[], options: LayoutOptions = {}): GraphLayout {
  const rowOf = options.rowOf ?? new Map(nodes.map((node, row) => [node.sha, row]))
  const missing = new Map<string, number>()
  const targetOf = (sha: string): number => {
    const known = rowOf.get(sha) ?? missing.get(sha)
    if (known !== undefined) return known
    const id = -1 - missing.size
    missing.set(sha, id)
    return id
  }
  const isDashed = (node: GraphNode): boolean => options.dashed?.has(node.sha) ?? false

  const lanes: Lanes = []
  const head = options.head ? rowOf.get(options.head) : undefined
  if (head !== undefined) lanes[0] = { target: head, dashed: true, hidden: !options.workingTree }

  const saved: Lanes[] = []
  let laneCount = 1
  for (let row = 0; row < nodes.length; row++) {
    if (row % BLOCK === 0) saved.push(lanes.slice())
    const node = nodes[row]!
    const lane = advance(lanes, row, node.parents.map(targetOf), isDashed(node), null)
    laneCount = Math.max(laneCount, lane + 1, lanes.length)
  }

  const blocks = new Map<number, GraphRow[]>()
  const drawBlock = (block: number): GraphRow[] => {
    const state = saved[block]!.slice()
    const first = block * BLOCK
    return nodes.slice(first, first + BLOCK).map((node, i) => {
      const edges: GraphEdge[] = []
      const lane = advance(state, first + i, node.parents.map(targetOf), isDashed(node), edges)
      edges.sort((a, b) => DRAW_ORDER[a.kind] - DRAW_ORDER[b.kind] || b.lane - a.lane)
      return { lane, edges }
    })
  }

  return {
    laneCount,
    rowAt(index) {
      if (index < 0 || index >= nodes.length) return undefined
      const block = Math.floor(index / BLOCK)
      let rows = blocks.get(block)
      if (!rows) {
        rows = drawBlock(block)
        blocks.set(block, rows)
        if (blocks.size > KEEP) blocks.delete(blocks.keys().next().value!)
      }
      return rows[index % BLOCK]
    }
  }
}
