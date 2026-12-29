import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { rowGeometry, type Gap } from './rowGeometry'

export interface RowWindow {
  ref: RefObject<HTMLDivElement | null>
  start: number
  end: number
  onScroll: () => void
  /** Where a row starts. */
  topOf: (row: number) => number
  /** The height of everything together. */
  height: number
  /** Scrolls the least distance needed to show a row, or centres it. */
  reveal: (row: number, align?: 'nearest' | 'center') => void
}

const OVERSCAN = 8
const NO_GAPS: Gap[] = []

/**
 * Works out which fixed-height rows are visible, so long lists only render what is on screen. Gaps
 * leave room for other things between the rows.
 */
export function useRowWindow(count: number, rowHeight: number, gaps = NO_GAPS): RowWindow {
  const { topOf, rowAt, height } = useMemo(() => rowGeometry(count, rowHeight, gaps), [count, rowHeight, gaps])
  const ref = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ start: 0, end: 60 })

  const measure = useCallback(() => {
    const element = ref.current
    if (!element) return
    const start = Math.max(0, rowAt(element.scrollTop) - OVERSCAN)
    const end = Math.min(count, rowAt(element.scrollTop + element.clientHeight - 1) + 1 + OVERSCAN)
    setRange((old) => (old.start === start && old.end === end ? old : { start, end }))
  }, [count, rowAt])

  useLayoutEffect(() => {
    measure()
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [measure])

  const reveal = useCallback(
    (row: number, align: 'nearest' | 'center' = 'nearest') => {
      const element = ref.current
      if (!element || row < 0) return
      const top = topOf(row)
      const visible = element.clientHeight
      if (align === 'center') {
        if (top < element.scrollTop || top + rowHeight > element.scrollTop + visible) {
          element.scrollTop = top - visible / 2
        }
      } else if (top < element.scrollTop) element.scrollTop = top
      else if (top + rowHeight > element.scrollTop + visible) element.scrollTop = top + rowHeight - visible
      measure()
    },
    [measure, rowHeight, topOf]
  )

  return { ref, ...range, topOf, height, onScroll: measure, reveal }
}
