import { memo } from 'react'
import type { GraphEdge, GraphRow } from '../../../../shared/graph'
import { laneColor } from '../../lib/format'

/** Height of a row in the graph. */
export const ROW = 28
const LANE = 16
const PAD = 16
const MID = ROW / 2

function edgePath(edge: GraphEdge, node: number, x: (lane: number) => number): string {
  const lane = x(edge.lane)
  if (edge.kind === 'pass') return `M${lane} 0V${ROW}`
  const from = x(node)
  const down = edge.kind === 'out'
  if (lane === from) return down ? `M${lane} ${MID}V${ROW}` : `M${lane} 0V${MID}`
  const radius = Math.min(9, Math.abs(lane - from))
  const side = lane > from ? 1 : -1
  return down
    ? `M${from} ${MID}H${lane - side * radius}Q${lane} ${MID} ${lane} ${MID + radius}V${ROW}`
    : `M${lane} 0V${MID - radius}Q${lane} ${MID} ${lane - side * radius} ${MID}H${from}`
}

interface LinesProps {
  row: GraphRow
  width: number
  labelled?: boolean
  node: 'commit' | 'merge' | 'stash' | 'wip'
  text?: string
}

/** The part of the graph that belongs to one row. */
export const Lines = memo(function Lines({ row, width, labelled, node, text }: LinesProps) {
  // Lanes that do not fit are drawn on top of each other at the right edge.
  const x = (lane: number): number => Math.min(PAD + lane * LANE, width - PAD)
  const cx = x(row.lane)
  const color = laneColor(row.lane)
  return (
    <svg className="lines" width={width} height={ROW} aria-hidden="true">
      {labelled && <path d={`M0 ${MID}H${cx}`} stroke={color} className="label-line" />}
      {row.edges.map((edge) => (
        <path
          key={`${edge.kind}${edge.lane}`}
          d={edgePath(edge, row.lane, x)}
          stroke={laneColor(edge.kind === 'pass' ? edge.lane : Math.max(edge.lane, row.lane))}
          strokeDasharray={edge.dashed ? '3 3' : undefined}
        />
      ))}
      {node === 'commit' && (
        <>
          <circle cx={cx} cy={MID} r={9.5} className="node" stroke={color} style={{ fill: `color-mix(in oklab, ${color} 26%, var(--bg))` }} />
          <text x={cx} y={MID + 3} textAnchor="middle">
            {text}
          </text>
        </>
      )}
      {node === 'merge' && <circle cx={cx} cy={MID} r={4.5} fill={color} stroke="var(--bg)" strokeWidth={1.5} />}
      {node === 'stash' && <rect x={cx - 7} y={MID - 7} width={14} height={14} rx={3} className="node" stroke={color} strokeDasharray="3 2" />}
      {node === 'wip' && <circle cx={cx} cy={MID} r={8} className="node" stroke={color} strokeDasharray="3 3" />}
    </svg>
  )
})
