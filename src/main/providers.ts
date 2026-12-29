import { join } from 'node:path'
import { safeStorage, session, type Session } from 'electron'
import { isImageAllowed, type Account, type Project, type ProjectRef, type ProviderApi } from '../shared/provider'
import type { RemoteInfo } from '../shared/types'
import type { Environment } from './environment'
import { gitError } from './git/exec'
import { GitHubClient } from './github/client'
import { Login, tokenFromCli } from './github/login'
import { GitHubProject } from './github/project'
import { ProjectFinder, isSlug } from './github/remotes'

const GITHUB = 'https://api.github.com'
/** Where GitHub sends requests for images and logs on to. */
const STORAGE = [
  /^https:\/\/github\.com\/user-attachments\/assets\//,
  /^https:\/\/(?:[\w-]+\.)*githubusercontent\.com\//,
  /^https:\/\/github-production-[\w-]+\.s3(?:\.[\w-]+)*\.amazonaws\.com\//,
  /^https:\/\/[\w-]+\.blob\.core\.windows\.net\//
]

const IMAGE_LIMIT = 20_000_000
/** How much of the images is kept in memory. */
const IMAGES_KEPT = 30_000_000

interface Image {
  type: string
  data: ArrayBuffer
}

/** The services that host repositories, and what the app knows about the user on them. */
export class Providers {
  private readonly github: GitHubClient
  private readonly finder: ProjectFinder
  private readonly open = new Map<string, ProviderApi>()
  private readonly images = new Map<string, Image>()
  private readonly loading = new Map<string, Promise<Image | null>>()
  private imagesSize = 0
  private network: Session | null = null

  constructor(
    environment: Environment,
    userData: string,
    /** Another address to use instead of GitHub's, for tests. It never gets a real login, saved or from `gh`. */
    private readonly testServer: string | undefined
  ) {
    const askCli = testServer ? async () => process.env.GITGRAPH_GITHUB_TOKEN || null : () => tokenFromCli(environment.vars)
    const login = new Login(join(userData, testServer ? 'github-test' : 'github'), safeStorage, askCli)
    this.github = new GitHubClient((url, init) => this.fetch(url, init), testServer ?? GITHUB, login)
    this.finder = new ProjectFinder(environment.vars)
  }

  projects(remotes: RemoteInfo[]): Promise<Project[]> {
    return this.finder.find(remotes)
  }

  /** The project that a call from the interface is about. */
  project(path: string, { provider, slug }: ProjectRef): ProviderApi {
    if (provider !== 'github' || !isSlug(slug)) throw new Error(`Unknown project: ${provider} ${slug}`)
    const key = `${path}\0${slug}`
    let project = this.open.get(key)
    if (!project) this.open.set(key, (project = new GitHubProject(this.github, slug, path)))
    return project
  }

  /** Forgets what was read for a repository. */
  close(path: string): void {
    for (const key of this.open.keys()) if (key.startsWith(`${path}\0`)) this.open.delete(key)
  }

  /** Says what is known about the login here. This never asks GitHub. */
  async account(): Promise<Account | null> {
    const { login } = this.github
    if (!(await login.token())) return null
    const { user, source, kept } = login
    return { login: user, source, kept }
  }

  async signIn(token: string): Promise<Account> {
    const { login } = this.github
    const text = token.trim()
    // Anything else cannot be sent, and would only give a strange message.
    if (!/^[\w-]+$/.test(text)) throw gitError('This does not look like a token')
    const user = await this.github.identify(text)
    login.save(text)
    login.user = user
    this.forget()
    return { login: user, source: 'token', kept: login.kept }
  }

  async signOut(): Promise<void> {
    this.github.login.forget()
    this.forget()
  }

  private forget(): void {
    this.github.reset()
    this.open.clear()
    this.images.clear()
    this.imagesSize = 0
  }

  // ---- Images ------------------------------------------------------------------------------------

  /** Loads an image for the interface, which has no network of its own. */
  async image(address: string): Promise<Response> {
    if (!isImageAllowed(address)) return new Response(null, { status: 403 })
    // The same image in a private repository has another signature every time.
    const key = address.replace(/([?&])jwt=[^&]+/, '$1')
    const image = this.images.get(key) ?? (await this.loadImage(key, address))
    if (!image) return new Response(null, { status: 404 })
    this.keepImage(key, image)
    // An SVG can hold scripts. An image never runs them, and this makes sure that nothing else does.
    const headers = { 'content-type': image.type, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
    return new Response(image.data, { headers })
  }

  /** Loads an image once, also when many rows ask for the same face together. */
  private loadImage(key: string, address: string): Promise<Image | null> {
    let loading = this.loading.get(key)
    if (!loading) {
      loading = this.fetchImage(address).catch(() => null)
      this.loading.set(key, loading)
      void loading.then(() => this.loading.delete(key))
    }
    return loading
  }

  private async fetchImage(address: string): Promise<Image | null> {
    const response = await this.fetch(address, { credentials: 'omit', signal: AbortSignal.timeout(30_000) })
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !type.startsWith('image/') || Number(response.headers.get('content-length')) > IMAGE_LIMIT) return null
    const data = await response.arrayBuffer()
    return data.byteLength > IMAGE_LIMIT ? null : { type, data }
  }

  /** Puts an image last in the line of those to forget. */
  private keepImage(key: string, image: Image): void {
    if (!this.images.delete(key)) this.imagesSize += image.data.byteLength
    this.images.set(key, image)
    for (const [oldest, { data }] of this.images) {
      if (this.imagesSize <= IMAGES_KEPT) break
      this.images.delete(oldest)
      this.imagesSize -= data.byteLength
    }
  }

  // ---- Network -----------------------------------------------------------------------------------

  /** Uses Chromium's network, so that proxies and certificates of the system work. Has no cookies or cache on disk. */
  private fetch(url: string, init: RequestInit): Promise<Response> {
    this.network ??= this.createNetwork()
    return this.network.fetch(url, init)
  }

  private createNetwork(): Session {
    const network = session.fromPartition('github')
    const api = `${this.testServer ?? GITHUB}/`
    network.webRequest.onBeforeRequest(({ url }, callback) => {
      callback({ cancel: !url.startsWith(api) && (this.testServer !== undefined || !STORAGE.some((place) => place.test(url))) })
    })
    network.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, callback) => {
      if (url.startsWith(api)) return callback({ requestHeaders })
      // Logs are kept by another company. Chromium would send the token along when GitHub refers to it.
      const rest = Object.entries(requestHeaders).filter(([name]) => name.toLowerCase() !== 'authorization')
      callback({ requestHeaders: Object.fromEntries(rest) })
    })
    return network
  }
}
