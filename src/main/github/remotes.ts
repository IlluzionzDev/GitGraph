import { execFile } from 'node:child_process'
import type { Project } from '../../shared/provider'
import type { RemoteInfo } from '../../shared/types'

const HOSTS = new Set(['github.com', 'www.github.com', 'ssh.github.com'])
/** People who work on a fork call the original this. That is where the pull requests are. */
const FIRST = ['upstream', 'origin']

interface Address {
  host: string
  slug: string
  ssh: boolean
}

/** Reads the host and the project out of the URL of a remote. */
export function parseRemote(url: string): Address | null {
  const match =
    /^(?<scheme>https?|ssh|git):\/\/(?:[^/@]*@)?(?<host>[^/:]+)(?::\d+)?\/(?<path>.+)$/i.exec(url) ??
    /^(?:[^/@:]+@)?(?<host>[^/:]{2,}):(?!\/\/)(?<path>.+)$/.exec(url)
  if (!match?.groups) return null
  const { scheme, host, path } = match.groups
  const slug = path!.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return { host: host!.toLowerCase(), slug, ssh: !scheme || scheme.toLowerCase() === 'ssh' }
}

/** Whether this is the name of a repository, and safe to use in an address. */
export const isSlug = (text: string): boolean => /^[\w.-]+\/[\w.-]+$/.test(text) && !text.split('/').some((part) => /^\.+$/.test(part))

/** Looks up what a name in the user's ssh settings stands for. Those are common with more than one account. */
function resolveAlias(host: string, vars: Record<string, string | undefined>): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ssh', ['-G', '--', host], { env: vars as NodeJS.ProcessEnv, timeout: 5000, windowsHide: true }, (error, stdout) =>
      resolve(error ? null : (/^hostname (.+)$/m.exec(stdout)?.[1]?.toLowerCase() ?? null))
    )
  })
}

/** Finds the projects on GitHub that a repository's remotes lead to. */
export class ProjectFinder {
  private readonly aliases = new Map<string, Promise<string | null>>()

  constructor(
    private readonly vars: Record<string, string | undefined>,
    private readonly resolve = resolveAlias
  ) {}

  async find(remotes: RemoteInfo[]): Promise<Project[]> {
    const rank = ({ name }: RemoteInfo): number => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length)
    const ordered = remotes.toSorted((a, b) => rank(a) - rank(b))
    const found = await Promise.all(ordered.map((remote) => this.projectOf(remote)))
    const seen = new Set<string>()
    return found.filter((project) => {
      const slug = project?.slug.toLowerCase()
      if (!slug || seen.has(slug)) return false
      seen.add(slug)
      return true
    }) as Project[]
  }

  private async projectOf({ name, fetchUrl }: RemoteInfo): Promise<Project | null> {
    const address = parseRemote(fetchUrl)
    if (!address || !isSlug(address.slug) || !(await this.isGitHub(address))) return null
    return { provider: 'github', slug: address.slug, remote: name, url: `https://github.com/${address.slug}` }
  }

  private async isGitHub({ host, ssh }: Address): Promise<boolean> {
    if (HOSTS.has(host)) return true
    if (!ssh) return false
    let real = this.aliases.get(host)
    if (!real) this.aliases.set(host, (real = this.resolve(host, this.vars)))
    return HOSTS.has((await real) ?? '')
  }
}
