import { Suspense, lazy, useState, type ComponentType } from 'react'

/**
 * Parts that many sessions never open. Their code loads when they are first shown, or a moment
 * after the app has started, so they do not hold up the first screen.
 */
const loaders: (() => Promise<unknown>)[] = []

function onDemand<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  let loaded: ComponentType<P> | null = null
  const loadOnce = async (): Promise<{ default: ComponentType<P> }> => {
    const part = await load()
    loaded = part.default
    return part
  }
  loaders.push(loadOnce)
  const Part = lazy(loadOnce)
  return function OnDemand(props: P) {
    // React waits 300 ms before it replaces a fallback, and `lazy` shows one even when the code is
    // there. This is decided once, because changing it later would start the part over.
    const [Ready] = useState(() => loaded)
    if (Ready) return <Ready {...props} />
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
export const Pulls = onDemand(() => import('./hosting/Pulls'))
export const Pipelines = onDemand(() => import('./hosting/Pipelines'))
export const TerminalPane = onDemand(() => import('./TerminalPane'))

export function loadTheRest(): void {
  for (const load of loaders) void load()
}
