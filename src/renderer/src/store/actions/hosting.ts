import type { MergeMethod, NewPull, NewThread, Pipeline, PipelineDetails, ProviderApi, PullDetails, PullSummary, ReviewInput, Thread } from '../../../../shared/provider'
import { app } from '../../lib/api'
import { plural } from '../../lib/format'
import { live } from '../../lib/live'
import type { Head } from '../../lib/newPull'
import { conversation, details, forgetHosted, openPull, patchHosted, pullKey, viewed, type Host } from '../hosting'
import { getRepo } from '../state'
import { ask, confirm, showError, toast } from '../ui'
import { checkoutRef, switchBranch } from './branches'
import { pushTo } from './remotes'
import { run } from './run'

export const openLink = (url: string): void => void app.openLink(url).catch(showError)

/** Makes a change on the provider, and reads what it may have changed. Returns whether it worked. */
async function change(host: Host, keys: string[], work: (api: ProviderApi) => Promise<void>, success?: string): Promise<boolean> {
  let done = true
  try {
    await work(host.api)
  } catch (error) {
    done = false
    showError(error)
  }
  // Also after a failure, which can mean that something else changed first.
  await Promise.all(keys.map((key) => live.refresh(host.key + key)))
  if (done && success) toast('success', success)
  return done
}

/** What depends on one pull request. */
const about = (pull: PullSummary): string[] => [pullKey(pull.number), 'pulls:']

// ---- New pull requests -----------------------------------------------------------------------------

/** Pushes what is not on the provider yet, and opens a pull request for it. `ref` is the full name of the branch. */
export async function createPull(host: Host, ref: string, head: Head, input: Omit<NewPull, 'head' | 'from'>): Promise<void> {
  const { path, api, key } = host
  const { project, branch, published, push } = head
  if (push && !(await pushTo(path, push, { remote: project.remote, name: branch, track: !published }))) return
  let number: number
  try {
    number = await api.createPull({ ...input, head: branch, from: project.slug })
  } catch (error) {
    return showError(error)
  }
  void live.refresh(`${key}pulls:`)
  const repo = getRepo(path)
  // Someone may have gone on with something else in the meantime.
  const waiting = repo?.section === 'pulls' && repo.hosted.newPull?.head === ref
  patchHosted(path, ({ newPull, pullDrafts: { [ref]: _done, ...pullDrafts } }) => ({ pullDrafts, newPull: newPull?.head === ref ? null : newPull }))
  if (waiting) openPull(path, number)
  toast('success', `Opened #${number}`, waiting ? {} : { action: { label: 'Show', run: () => openPull(path, number) } })
}

// ---- Conversations ---------------------------------------------------------------------------------

export const commentOn = (host: Host, pull: PullDetails, body: string): Promise<boolean> =>
  change(host, [conversation(pull.number)], (api) => api.comment(pull, body))

/** Adds a comment to the review that is being written. The next one needs to know about it, so this waits for that. */
export const startThread = (host: Host, pull: PullDetails, thread: NewThread): Promise<boolean> =>
  change(host, [conversation(pull.number), details(pull.number)], (api) => api.startThread(pull, thread))

export const replyTo = (host: Host, pull: PullDetails, thread: Thread, body: string): Promise<boolean> =>
  change(host, [conversation(pull.number), details(pull.number)], (api) => api.reply(pull, thread.id, body, pull.pending?.id ?? null))

export function resolveThread(host: Host, pull: PullDetails, { id }: Thread, resolved: boolean): Promise<boolean> {
  live.patch<{ threads: Thread[] }>(host.key + conversation(pull.number), (talk) => ({
    ...talk,
    threads: talk.threads.map((thread) => (thread.id === id ? { ...thread, resolved } : thread))
  }))
  return change(host, [conversation(pull.number)], (api) => api.resolveThread(pull, id, resolved))
}

export async function deleteComment(host: Host, pull: PullDetails, comment: { id: string; pending: boolean }): Promise<void> {
  if (!comment.pending && !(await confirm('Delete this comment?', 'It is deleted for everyone, and cannot be brought back.', 'Delete', 'danger'))) return
  await change(host, [conversation(pull.number), details(pull.number)], (api) => api.deleteReviewComment(pull, comment.id))
}

// ---- Reviews ---------------------------------------------------------------------------------------

/** The text of a review that was not sent in the end. */
const unsent = new Map<string, string>()

export async function sendReview(host: Host, pull: PullDetails): Promise<void> {
  const { pending, can } = pull
  const key = host.key + pull.number
  const result = await ask({
    title: `Review #${pull.number}`,
    body: pending
      ? `${plural(pending.comments, 'pending comment')} on the code will be sent with it.`
      : 'To comment on lines, drag over their numbers under Files.',
    fields: [
      {
        name: 'verdict',
        label: 'What do you think?',
        type: 'select',
        value: 'comment',
        options: [
          { value: 'comment', label: 'Only comment' },
          ...(can.judge ? [{ value: 'approved', label: 'Approve' }, { value: 'changes', label: 'Ask for changes' }] : [])
        ],
        ...(!can.judge && { hint: 'You cannot approve your own pull request.' })
      },
      {
        name: 'body',
        label: 'Message',
        type: 'textarea',
        value: unsent.get(key) ?? '',
        placeholder: 'Markdown works here',
        validate: (body, { verdict }) => {
          if (body.trim()) return null
          if (verdict === 'changes') return 'Say what should change'
          return verdict === 'comment' && !pending ? 'Write something first' : null
        }
      }
    ],
    actions: [...(pending ? [{ id: 'discard', label: 'Discard review' }] : []), { id: 'send', label: 'Send review', kind: 'primary' }]
  })
  if (!result) return
  if (result.action === 'discard') return discardReview(host, pull)
  const { verdict, body } = result.values
  unsent.set(key, String(body))
  const input: ReviewInput = { verdict: verdict as ReviewInput['verdict'], body: String(body), head: pull.headSha, review: pending?.id ?? null }
  if (await change(host, about(pull), (api) => api.sendReview(pull, input), 'Review sent')) unsent.delete(key)
}

export async function discardReview(host: Host, pull: PullDetails): Promise<void> {
  const { pending } = pull
  if (!pending) return
  const body = `This deletes ${plural(pending.comments, 'comment')} on #${pull.number} that nobody else has seen.`
  if (await confirm('Discard your review?', body, 'Discard review', 'danger')) {
    await change(host, about(pull), (api) => api.discardReview(pull, pending.id), 'Review discarded')
  }
}

/** Marks a file as viewed here at once. */
export async function setViewed(host: Host, pull: PullDetails, path: string, on: boolean): Promise<void> {
  const key = host.key + viewed(pull.number)
  const put = (value: boolean): void =>
    live.patch<string[]>(key, (paths) => (value ? [...paths.filter((one) => one !== path), path] : paths.filter((one) => one !== path)))
  put(on)
  try {
    await host.api.setViewed(pull, path, on)
  } catch (error) {
    put(!on)
    showError(error)
  }
}

// ---- State -----------------------------------------------------------------------------------------

const METHODS: Record<MergeMethod, string> = {
  merge: 'Merge with a merge commit',
  squash: 'Squash into one commit',
  rebase: 'Rebase and add every commit'
}

export async function mergePull(host: Host, pull: PullDetails): Promise<void> {
  const { mergeMethods, number, headSha: head } = pull
  const result = await ask({
    title: `Merge #${number}?`,
    body: `${plural(pull.commits, 'commit')} from ${pull.head} into ${pull.base} on ${host.project.slug}.`,
    fields: [
      {
        name: 'method',
        label: 'How',
        type: 'select',
        value: mergeMethods[0] ?? 'merge',
        options: mergeMethods.map((value) => ({ value, label: METHODS[value] }))
      }
    ],
    actions: [{ id: 'ok', label: 'Merge pull request', kind: 'primary' }]
  })
  if (!result) return
  await change(host, about(pull), (api) => api.mergePull(pull, { method: result.values.method as MergeMethod, head }), `Merged #${number}`)
}

const STATES = {
  closed: { title: 'Close', body: 'It can be opened again later.', done: 'Closed' },
  open: { title: 'Reopen', body: 'People who follow it get a message.', done: 'Reopened' },
  draft: { title: 'Turn into a draft', body: 'It cannot be merged until it is marked as ready.', done: 'Turned into a draft:' },
  ready: { title: 'Mark as ready', body: 'Asks the people who own this code for a review.', done: 'Marked as ready:' }
}

export async function setPullState(host: Host, pull: PullDetails, state: keyof typeof STATES): Promise<void> {
  const { title, body, done } = STATES[state]
  if (!(await confirm(`${title}: #${pull.number}?`, body, title, state === 'closed' ? 'danger' : 'primary'))) return
  await change(host, about(pull), (api) => api.setPullState(pull, state), `${done} #${pull.number}`)
}

/** Checks out the branch of a pull request. One without a branch on the remote gets a branch of its own. */
export async function checkoutPull({ path, project: { remote } }: Host, pull: PullDetails): Promise<void> {
  const { number, head, headSha: sha, ref, fork } = pull
  const find = () => getRepo(path)?.meta.refs.find((one) => one.kind === 'remote' && one.name === `${remote}/${head}`)
  if (!fork && (pull.state === 'open' || pull.state === 'draft')) {
    if (find()?.sha !== sha && !(await run(path, `Fetching ${remote}`, (api) => api.fetch(remote)))) return
    const branch = find()
    if (branch) return checkoutRef(path, branch)
  }
  const branch = `pr/${number}`
  await switchBranch(path, branch, (api, changes) => api.checkoutPull({ remote, ref, sha, branch }, changes))
}

// ---- Pipelines -------------------------------------------------------------------------------------

/** It takes the provider a moment to show that something has started or stopped. */
const SETTLE = 2500

async function changeRun(host: Host, { id }: Pick<Pipeline, 'id'>, work: (api: ProviderApi) => Promise<void>, success: string): Promise<void> {
  const keys = [`pipeline:${id}`, 'pipelines:']
  if (!(await change(host, keys, work, success))) return
  setTimeout(() => {
    for (const key of keys) void live.refresh(host.key + key)
  }, SETTLE)
}

export const rerun = (host: Host, pipeline: PipelineDetails, jobs: 'all' | 'failed'): Promise<void> =>
  changeRun(host, pipeline, (api) => api.rerun(pipeline.id, jobs), jobs === 'all' ? 'Running it again' : 'Running the failed jobs again')

export async function cancelRun(host: Host, pipeline: PipelineDetails): Promise<void> {
  if (!(await confirm('Cancel this pipeline?', `${pipeline.workflow} #${pipeline.number} stops for everyone.`, 'Cancel pipeline', 'danger'))) return
  await changeRun(host, pipeline, (api) => api.cancelRun(pipeline.id), 'Cancelling the pipeline')
}

// ---- Account ---------------------------------------------------------------------------------------

export async function signIn(token: string): Promise<void> {
  const { login, kept } = await app.signIn('github', token)
  forgetHosted()
  toast('success', `Signed in as ${login}`, kept ? {} : { detail: 'This system has no keychain, so you will have to do this again after a restart.' })
}

export async function signOut(): Promise<void> {
  await app.signOut('github').catch(showError)
  forgetHosted()
}
