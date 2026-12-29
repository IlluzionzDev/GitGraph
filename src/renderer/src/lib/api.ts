import type { AppApi, AppEvents, Bridge, CallResult, RepoApi } from '../../../shared/ipc'
import type { ProjectRef, ProviderApi } from '../../../shared/provider'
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

/** Makes an object whose methods all go through `call`. */
function client<T extends object>(call: (method: string, args: unknown[]) => Promise<CallResult>): T {
  return new Proxy({} as T, {
    get:
      (_target, method: string) =>
      async (...args: unknown[]) => {
        const result = await call(method, args)
        if (result.ok) return result.value
        throw new CallError(result.error)
      }
  })
}

export const app = client<AppApi>((method, args) => window.gitgraph.app(method, args))

const repos = new Map<string, RepoApi>()

/** Returns the client for one open repository. */
export function git(path: string): RepoApi {
  let repo = repos.get(path)
  if (!repo) repos.set(path, (repo = client((method, args) => window.gitgraph.repo(path, method, args))))
  return repo
}

/** Returns the client for a project on the service that hosts it. The path is that of the repository it is shown for. */
export const hosted = (path: string, { provider, slug }: ProjectRef): ProviderApi =>
  client((method, args) => window.gitgraph.provider(path, { provider, slug }, method, args))

export const forgetClient = (path: string): boolean => repos.delete(path)

type Handler = (payload: never) => void
const handlers = new Map<string, Set<Handler>>()

export function onEvent<K extends keyof AppEvents>(name: K, handler: (payload: AppEvents[K]) => void): () => void {
  if (handlers.size === 0) {
    window.gitgraph.on((event, payload) => {
      for (const listener of handlers.get(event) ?? []) listener(payload as never)
    })
  }
  const listeners = handlers.get(name) ?? new Set()
  handlers.set(name, listeners.add(handler))
  return () => listeners.delete(handler)
}

export function errorInfo(error: unknown): GitErrorInfo {
  if (error instanceof CallError) return error.info
  return { message: error instanceof Error ? error.message : String(error), stderr: '', command: '', code: 'unknown' }
}
