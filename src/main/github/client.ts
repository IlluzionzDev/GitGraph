import { gitError } from '../git/exec'
import type { Login } from './login'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

const TIME_LIMIT = 30_000
/** How many answers are kept to compare the next one with. */
const REMEMBERED = 150
/** The most of a log that is read. The end of it is what matters, and is what is kept. */
const MAX_LOG = 30_000_000

interface GraphqlAnswer<T> {
  data?: T | null
  errors?: { message: string; type?: string }[]
}

/** How GitHub says no to a change. */
interface Refusal {
  message?: string
  errors?: { message?: string; field?: string; code?: string }[]
}

/** Makes requests to GitHub, and says what went wrong in words that help. */
export class GitHubClient {
  /** Answers by path. GitHub says when they are still right, and does not count those requests. */
  private readonly answers = new Map<string, { etag: string; value: unknown }>()
  /** When requests of each kind are allowed again. */
  private readonly blocked = new Map<string, number>()

  constructor(
    private readonly fetch: Fetch,
    private readonly base: string,
    readonly login: Login
  ) {}

  /** Forgets everything that was read with the last login. */
  reset(): void {
    this.answers.clear()
    this.blocked.clear()
  }

  async get<T>(path: string): Promise<T> {
    const known = this.answers.get(path)
    const response = await this.send(path, { headers: known ? { 'if-none-match': known.etag } : {} })
    if (response.status === 304 && known) {
      // Moves it to the end, so that the ones in use stay.
      this.answers.delete(path)
      this.answers.set(path, known)
      return known.value as T
    }
    const value = (await response.json()) as T
    const etag = response.headers.get('etag')
    this.answers.delete(path)
    if (etag) this.answers.set(path, { etag, value })
    if (this.answers.size > REMEMBERED) this.answers.delete(this.answers.keys().next().value!)
    return value
  }

  async post(path: string): Promise<void> {
    await this.send(path, { method: 'POST' })
  }

  /** Makes something new, and returns what GitHub made of it. */
  async create<T>(path: string, input: Record<string, unknown>): Promise<T> {
    return (await (await this.send(path, { method: 'POST', body: JSON.stringify(input) })).json()) as T
  }

  async text(path: string): Promise<string> {
    const text = await (await this.send(path, {})).text()
    return text.length > MAX_LOG ? text.slice(text.indexOf('\n', text.length - MAX_LOG) + 1) : text
  }

  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.send('graphql', { method: 'POST', body: JSON.stringify({ query, variables }) })
    const { data, errors } = (await response.json()) as GraphqlAnswer<T>
    // Some fields can be out of bounds for a login, such as the names of teams. The rest is still good.
    if (data && Object.values(data).every((value) => value !== null)) {
      this.login.user = (data as { viewer?: { login: string } }).viewer?.login ?? this.login.user
      return data
    }
    const error = errors?.[0]
    if (error?.type === 'RATE_LIMITED') throw this.limited('graphql', response)
    throw gitError(error?.message ?? 'GitHub gave no answer')
  }

  /** Who a token belongs to. Used to try one out before it is saved. */
  async identify(token: string): Promise<string> {
    const response = await this.request('user', token, {})
    if (response.status === 401) throw gitError('GitHub does not accept this token', 'signed-out')
    if (!response.ok) throw await this.problem('user', response)
    return ((await response.json()) as { login: string }).login
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    const kind = path === 'graphql' ? 'graphql' : 'core'
    // Asking again before then would only make the wait longer.
    if ((this.blocked.get(kind) ?? 0) > Date.now()) throw this.limited(kind)
    for (let attempt = 0; ; attempt++) {
      const token = await this.login.token()
      if (!token) throw gitError('Sign in to GitHub first', 'signed-out')
      const response = await this.request(path, token, init)
      if (response.ok || response.status === 304) return response
      // The command line tool may have a new token by now.
      if (response.status === 401 && attempt === 0 && (await this.login.renew(token))) continue
      throw await this.problem(path, response)
    }
  }

  private async request(path: string, token: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetch(`${this.base}/${path}`, {
        ...init,
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${token}`
        },
        credentials: 'omit',
        // GitHub lets its answers be reused for a minute. That is too long to watch a pipeline.
        cache: 'no-store',
        signal: AbortSignal.timeout(TIME_LIMIT)
      })
    } catch (error) {
      const slow = error instanceof Error && error.name === 'TimeoutError'
      throw gitError(slow ? 'GitHub took too long to answer' : 'GitHub could not be reached. Check your connection.', 'offline')
    }
  }

  private async problem(path: string, response: Response): Promise<Error> {
    const { status, headers } = response
    if (status === 401) return gitError('GitHub no longer accepts your login', 'signed-out')
    if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
      return this.limited(path === 'graphql' ? 'graphql' : 'core', response)
    }
    if (headers.get('x-github-sso')?.startsWith('required')) {
      return gitError('This organisation uses single sign-on. Allow your token for it on GitHub, under Settings > Developer settings.')
    }
    const { message, errors } = (await response.json().catch(() => ({}))) as Refusal
    if (status === 404) return gitError('GitHub cannot find this, or your login is not allowed to see it')
    if (status >= 500) return gitError(`GitHub is having problems (${status})`, 'offline')
    // The message on its own is only "Validation Failed" then.
    const reasons = (errors ?? []).flatMap(({ message: reason, field, code }) => reason ?? (field ? `The ${field} is ${code}` : []))
    return gitError(reasons.join('. ') || (message ?? `GitHub answered with an error (${status})`))
  }

  private limited(kind: string, response?: Response): Error {
    if (response) {
      const wait = Number(response.headers.get('retry-after')) * 1000
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now()
      this.blocked.set(kind, Date.now() + (wait || (reset > 0 ? reset : 60_000)))
    }
    const minutes = Math.max(1, Math.ceil(((this.blocked.get(kind) ?? 0) - Date.now()) / 60_000))
    return gitError(`GitHub wants fewer requests. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`, 'rate-limited')
  }
}
