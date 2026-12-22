import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export interface RowWindow {
  ref: RefObject<HTMLDivElement | null>
  start: number
  end: number
  onScroll: () => void
  /** Scrolls the least distance needed to show a row, or centres it. */
  reveal: (row: number, align?: 'nearest' | 'center') => void
}

const OVERSCAN = 8

/** Works out which fixed-height rows are visible, so long lists only render what is on screen. */
export function useRowWindow(count: number, rowHeight: number): RowWindow {
  const ref = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ start: 0, end: 60 })

  const measure = useCallback(() => {
    const element = ref.current
    if (!element) return
    const start = Math.max(0, Math.floor(element.scrollTop / rowHeight) - OVERSCAN)
    const end = Math.min(count, Math.ceil((element.scrollTop + element.clientHeight) / rowHeight) + OVERSCAN)
    setRange((old) => (old.start === start && old.end === end ? old : { start, end }))
  }, [count, rowHeight])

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
      const top = row * rowHeight
      const visible = element.clientHeight
      if (align === 'center') {
        if (top < element.scrollTop || top + rowHeight > element.scrollTop + visible) {
          element.scrollTop = top - visible / 2
        }
      } else if (top < element.scrollTop) element.scrollTop = top
      else if (top + rowHeight > element.scrollTop + visible) element.scrollTop = top + rowHeight - visible
      measure()
    },
    [measure, rowHeight]
  )

  return { ref, ...range, onScroll: measure, reveal }
}
