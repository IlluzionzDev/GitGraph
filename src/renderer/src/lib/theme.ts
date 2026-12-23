import { useSyncExternalStore } from 'react'
import { useApp } from '../store/state'

const query = matchMedia('(prefers-color-scheme: dark)')

function subscribe(changed: () => void): () => void {
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

/** Whether the dark theme is showing. */
export function useDark(): boolean {
  const theme = useApp((s) => s.settings.theme)
  const system = useSyncExternalStore(subscribe, () => query.matches)
  return theme === 'system' ? system : theme === 'dark'
}
