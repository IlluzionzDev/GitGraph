/** Room between two rows. */
export interface Gap {
  /** The row above it. -1 is above the first one. */
  after: number
  height: number
}

export interface RowGeometry {
  /** Where a row starts. */
  topOf: (row: number) => number
  /** The row at a position. In a gap, that is the row above it. */
  rowAt: (y: number) => number
  height: number
}

/** Works out where rows of the same height are when there are some gaps between them. */
export function rowGeometry(count: number, rowHeight: number, gaps: Gap[]): RowGeometry {
  if (gaps.length === 0) {
    return { topOf: (row) => row * rowHeight, rowAt: (y) => Math.floor(y / rowHeight), height: count * rowHeight }
  }
  const ordered = gaps.toSorted((a, b) => a.after - b.after)
  /** The height of all gaps up to and including each one. */
  const sums: number[] = []
  let total = 0
  for (const { height } of ordered) sums.push((total += height))
  /** How many of the gaps meet a condition that holds for the first ones only. */
  const countWhile = (test: (index: number) => boolean): number => {
    let [low, high] = [0, ordered.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (test(middle)) low = middle + 1
      else high = middle
    }
    return low
  }
  const topOf = (row: number): number => row * rowHeight + (sums[countWhile((i) => ordered[i]!.after < row) - 1] ?? 0)
  const rowAt = (y: number): number => {
    // The gaps that end above this position.
    const above = countWhile((i) => (ordered[i]!.after + 1) * rowHeight + sums[i]! <= y)
    const row = Math.floor((y - (sums[above - 1] ?? 0)) / rowHeight)
    const next = ordered[above]
    return next ? Math.min(row, Math.max(next.after, 0)) : row
  }
  return { topOf, rowAt, height: count * rowHeight + total }
}
