import { Suspense, lazy, type ComponentType } from 'react'

/**
 * Parts that many sessions never open. Their code loads when they are first shown, or a moment
 * after the app has started, so they do not hold up the first screen.
 */
const loaders: (() => Promise<unknown>)[] = []

function onDemand<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  loaders.push(load)
  const Part = lazy(load)
  return function OnDemand(props: P) {
    return (
      <Suspense fallback={<div className="empty" />}>
        <Part {...props} />
      </Suspense>
    )
  }
}

export const BlameView = onDemand(() => import('./BlameView'))
export const HistoryView = onDemand(() => import('./HistoryView'))
export const MergeView = onDemand(() => import('./MergeView'))
export const RebaseView = onDemand(() => import('./RebaseView'))
export const TerminalPane = onDemand(() => import('./TerminalPane'))

export function loadTheRest(): void {
  for (const load of loaders) void load()
}
