import type { AppApi, AppEvents, Bridge, CallResult, RepoApi } from '../../../shared/ipc'
import type { GitErrorInfo } from '../../../shared/types'

declare global {
  interface Window {
    gitgraph: Bridge
  }
}

export class CallError extends Error {
  constructor(readonly info: GitErrorInfo) {
    super(info.message)
    this.name = 'CallError'
  }
}

function unwrap(result: CallResult): unknown {
  if (result.ok) return result.value
  throw new CallError(result.error)
}

export const app = new Proxy({} as AppApi, {
  get:
    (_target, method: string) =>
    async (...args: unknown[]) =>
      unwrap(await window.gitgraph.app(method, args))
})

const clients = new Map<string, RepoApi>()

/** Returns the client for one open repository. */
export function git(path: string): RepoApi {
  let client = clients.get(path)
  if (!client) {
    client = new Proxy({} as RepoApi, {
      get:
        (_target, method: string) =>
        async (...args: unknown[]) =>
          unwrap(await window.gitgraph.repo(path, method, args))
    })
    clients.set(path, client)
  }
  return client
}

export function onEvent<K extends keyof AppEvents>(name: K, handler: (payload: AppEvents[K]) => void): () => void {
  return window.gitgraph.on((event, payload) => {
    if (event === name) handler(payload as AppEvents[K])
  })
}

export function errorInfo(error: unknown): GitErrorInfo {
  if (error instanceof CallError) return error.info
  return { message: error instanceof Error ? error.message : String(error), stderr: '', command: '', code: 'unknown' }
}
