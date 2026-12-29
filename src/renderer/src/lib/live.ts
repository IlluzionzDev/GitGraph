import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { LiveStore, type Live, type Source } from './liveStore'

export type { Live } from './liveStore'

export const live = new LiveStore()

const isVisible = (): boolean => document.visibilityState === 'visible'
live.setVisible(isVisible())
document.addEventListener('visibilitychange', () => live.setVisible(isVisible()))

/** Shows a value and keeps it fresh for as long as this is on screen. The key stands for everything `load` depends on. */
export function useLive<T>(key: string, load: Source<T>['load'], every: Source<T>['every']): Live<T> {
  const current = useRef<Source<T>>({ load, every })
  useEffect(() => {
    current.current = { load, every }
  })
  const subscribe = useCallback(
    (changed: () => void) => {
      const source: Source<T> = { load: (known) => current.current.load(known), every: (value) => current.current.every(value) }
      return live.watch(key, source, changed)
    },
    [key]
  )
  return useSyncExternalStore(subscribe, () => live.get<T>(key))
}

// ---- Time ------------------------------------------------------------------------------------------

const listeners = new Map<number, Set<() => void>>()

function onTick(every: number, listener: () => void): () => void {
  let group = listeners.get(every)
  if (!group) listeners.set(every, (group = new Set()))
  const ticking = group
  ticking.add(listener)
  if (ticking.size === 1) {
    const timer = setInterval(() => {
      if (ticking.size === 0) clearInterval(timer)
      else if (isVisible()) for (const tick of ticking) tick()
    }, every)
  }
  return () => ticking.delete(listener)
}

const STILL = (): (() => void) => () => {}

/** The time in seconds, which changes this often. All texts that show the time share one timer. */
export function useNow(every: number, running = true): number {
  const subscribe = useCallback((changed: () => void) => onTick(every, changed), [every])
  const ticks = useSyncExternalStore(running ? subscribe : STILL, () => (running ? Math.floor(Date.now() / every) : 0))
  return running ? (ticks * every) / 1000 : 0
}
