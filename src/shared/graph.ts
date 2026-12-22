/**
 * Lane layout for the commit graph.
 *
 * Commits arrive children-first. Every lane remembers the SHA it is waiting for and keeps its column
 * until that commit is reached, so lines never shift sideways between rows.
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
  edges: GraphEdge[]
}

export interface GraphLayout {
  rows: GraphRow[]
  laneCount: number
}

export interface LayoutOptions {
  /** Keeps lane 0 free for the history of this commit. */
  head?: string | null
  /** Draws a dashed line down lane 0 from a working tree row to HEAD. */
  workingTree?: boolean
  /** Commits whose link to their parent is dashed. */
  dashed?: ReadonlySet<string>
}

interface Lane {
  waitingFor: string
  dashed: boolean
  /** Reserved lanes hold a column but draw nothing until their commit is reached. */
  hidden: boolean
}

export function layoutGraph(nodes: readonly GraphNode[], options: LayoutOptions = {}): GraphLayout {
  const lanes: (Lane | null)[] = []
  const rows: GraphRow[] = []
  let laneCount = 1

  const known = new Set<string>()
  for (const node of nodes) known.add(node.sha)

  if (options.head && known.has(options.head)) {
    lanes[0] = { waitingFor: options.head, dashed: true, hidden: !options.workingTree }
  }

  const firstFree = (from: number): number => {
    for (let i = from; i < lanes.length; i++) if (!lanes[i]) return i
    return Math.max(from, lanes.length)
  }

  for (const node of nodes) {
    const edges: GraphEdge[] = []

    let lane = -1
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.waitingFor === node.sha) {
        lane = i
        break
      }
    }
    if (lane === -1) lane = firstFree(0)

    for (let i = 0; i < lanes.length; i++) {
      const current = lanes[i]
      if (!current) continue
      if (current.waitingFor === node.sha) {
        if (!current.hidden) edges.push({ kind: 'in', lane: i, ...(current.dashed && { dashed: true }) })
        lanes[i] = null
      } else if (!current.hidden) {
        edges.push({ kind: 'pass', lane: i, ...(current.dashed && { dashed: true }) })
      }
    }

    const dashed = options.dashed?.has(node.sha) ?? false
    node.parents.forEach((parent, index) => {
      let target: number
      if (index === 0) {
        target = lane
      } else {
        target = lanes.findIndex((l) => l !== null && l !== undefined && !l.hidden && l.waitingFor === parent)
        if (target === -1) target = firstFree(lane + 1)
      }
      if (!lanes[target]) lanes[target] = { waitingFor: parent, dashed, hidden: false }
      edges.push({ kind: 'out', lane: target, ...(dashed && { dashed: true }) })
    })

    while (lanes.length > 0 && !lanes[lanes.length - 1]) lanes.pop()
    laneCount = Math.max(laneCount, lane + 1, lanes.length)
    rows.push({ lane, edges })
  }

  return { rows, laneCount }
}
