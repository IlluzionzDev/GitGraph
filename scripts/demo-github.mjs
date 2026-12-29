// Puts the made-up project of the screenshots on a made-up GitHub, which runs on this computer.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { FakeGitHub, TOKEN, actor, remoteConfig } from '../tests/fake-github.ts'

const SLUG = 'tidepool/tidepool'
const at = (minutes, seconds = 0) => new Date(Date.now() - minutes * 60_000 + seconds * 1000).toISOString()
const list = (...nodes) => ({ nodes })
const LABELS = {
  chart: { name: 'chart', color: '1d76db' },
  offline: { name: 'offline', color: '5319e7' },
  bug: { name: 'bug', color: 'd73a4a' },
  docs: { name: 'docs', color: '0e8a16' }
}

function step(number, name, conclusion, from, took) {
  return {
    number,
    name,
    status: conclusion ? 'completed' : took === null ? 'in_progress' : 'queued',
    conclusion,
    started_at: conclusion || took === null ? at(from) : null,
    completed_at: conclusion ? at(from, took) : null
  }
}

function job(id, name, conclusion, minutes, seconds, steps = []) {
  return {
    id,
    name,
    status: conclusion ? 'completed' : steps.length ? 'in_progress' : 'queued',
    conclusion,
    started_at: at(minutes),
    completed_at: conclusion ? at(minutes, seconds) : null,
    html_url: `https://github.com/${SLUG}/actions/runs/1/job/${id}`,
    steps
  }
}

const check = (name, group, status, conclusion, minutes, seconds, run, id) => ({
  type: 'CheckRun',
  id: `CHECK_${id}`,
  databaseId: id,
  name,
  status,
  conclusion,
  title: null,
  startedAt: at(minutes),
  completedAt: conclusion ? at(minutes, seconds) : null,
  detailsUrl: null,
  checkSuite: { app: { name: 'GitHub Actions' }, workflowRun: { databaseId: run, workflow: { name: group } } }
})

function testLog(minutes) {
  const lines = []
  let seconds = 0
  const add = (text, pause = 0.2) => lines.push(`${at(minutes, (seconds += pause)).replace('Z', '0000Z')} ${text}`)
  add('Current runner version: \'2.338.2\'')
  add('##[group]Runner Image')
  add('Image: ubuntu-24.04')
  add('##[endgroup]')
  add('##[group]Run actions/checkout@v5')
  add('with:')
  add('  repository: tidepool/tidepool')
  add('##[endgroup]')
  add('##[group]Run pnpm install --frozen-lockfile', 3)
  add('\u001b[36;1mpnpm install --frozen-lockfile\u001b[0m')
  add('##[endgroup]')
  add('Lockfile is up to date, resolution step is skipped')
  add('Packages: \u001b[32m+214\u001b[39m')
  add('Done in 6.1s using pnpm v11.2.0', 6)
  add('##[group]Run pnpm test', 1)
  add('\u001b[36;1mpnpm test\u001b[0m')
  add('##[endgroup]')
  add('')
  for (const [file, count] of [['tides', 14], ['stations', 9], ['table', 11], ['store', 7], ['chart/curve', 6]]) {
    add(` \u001b[32m✓\u001b[39m src/${file}.test.ts \u001b[2m(${count} tests)\u001b[22m`, 0.9)
  }
  add(' \u001b[31m❯\u001b[39m src/chart/axis.test.ts \u001b[2m(5 tests | \u001b[31m1 failed\u001b[39m)', 0.8)
  add('   \u001b[31m×\u001b[39m rounds the highest tide up to the next half metre')
  add('')
  add('\u001b[31mAssertionError: expected 3 to be 3.5\u001b[39m')
  add('  at src/chart/axis.test.ts:31:24')
  add('')
  add(' Test Files  \u001b[31m1 failed\u001b[39m | \u001b[32m5 passed\u001b[39m (6)')
  add('      Tests  \u001b[31m1 failed\u001b[39m | \u001b[32m51 passed\u001b[39m (52)')
  add('##[error]Process completed with exit code 1.', 0.5)
  return `${lines.join('\n')}\n`
}

/** Returns the made-up GitHub, and the settings that make the app use it. */
export async function putOnGitHub(root, shared) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git(shared, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  for (const [key, value] of remoteConfig(SLUG, shared)) git(root, 'config', key, value)
  const tip = (branch) => git(shared, 'rev-parse', branch)
  const [main, chart, offline] = ['main', 'feature/tide-chart', 'feature/offline'].map(tip)
  const history = (branch) =>
    git(shared, 'log', '--reverse', '--format=%H%x00%s%x00%an', `main..${branch}`).split('\n').map((line) => line.split('\0'))
  const stats = (from, to) => git(shared, 'diff', '--numstat', `${from}...${to}`).split('\n').map((line) => line.split('\t'))
  /** The lines above a comment, in a file that is new. */
  const hunk = (path, line) => {
    const lines = git(shared, 'show', `${chart}:${path}`).split('\n').slice(0, line)
    return [`@@ -0,0 +1,${line} @@`, ...lines.map((text) => `+${text}`)].join('\n')
  }

  const github = new FakeGitHub(SLUG)
  github.tipOf = (branch) => {
    try {
      return tip(`refs/heads/${branch}`)
    } catch {
      return null
    }
  }
  github.workflows.push({ id: 1, name: 'CI' }, { id: 2, name: 'Deploy preview' }, { id: 3, name: 'Update tide tables' })

  const addCommits = (pull, branch) => {
    const commits = history(branch)
    pull.raw.commits = { totalCount: commits.length }
    for (const [oid, messageHeadline, name] of commits) {
      const committedDate = at(400)
      pull.commits.push({ commit: { oid, messageHeadline, committedDate, author: { name, avatarUrl: '' }, statusCheckRollup: { state: 'SUCCESS' } } })
      pull.timeline.push({ type: 'PullRequestCommit', id: oid, commit: { oid, messageHeadline, committedDate, author: { name, user: null } } })
    }
  }

  const changes = stats(main, chart)
  const total = (column) => changes.reduce((sum, line) => sum + Number(line[column]), 0)
  const tide = github.addPull(48, 'Show the tide as a chart', 6, {
    headRefName: 'feature/tide-chart',
    baseRefOid: main,
    headRefOid: chart,
    author: actor('priya'),
    labels: list(LABELS.chart),
    additions: total(0),
    deletions: total(1),
    changedFiles: changes.length,
    totalCommentsCount: 5,
    statusCheckRollup: { state: 'FAILURE' },
    mergeStateStatus: 'BLOCKED',
    reviewDecision: 'REVIEW_REQUIRED',
    milestone: { title: 'Summer release' },
    assignees: list(actor('priya')),
    latestReviews: list({ state: 'COMMENTED', author: actor('tane') }),
    reviewRequests: list({ requestedReviewer: actor('alex') }, { requestedReviewer: actor('mia') }),
    checks: {
      contexts: list(
        check('test', 'CI', 'COMPLETED', 'FAILURE', 12, 74, 903, 9032),
        check('lint', 'CI', 'COMPLETED', 'SUCCESS', 12, 31, 903, 9031),
        check('build', 'CI', 'COMPLETED', 'SUCCESS', 12, 58, 903, 9033),
        check('preview', 'Deploy preview', 'COMPLETED', 'SUCCESS', 11, 96, 902, 9021)
      )
    },
    bodyHTML: `<p>Draws the height of the water through the day, instead of only a list of high and low tides.</p>
<h3>What is in it</h3>
<ul class="contains-task-list">
<li class="task-list-item"><input type="checkbox" checked disabled> A curve between the tides, half a cosine wave each</li>
<li class="task-list-item"><input type="checkbox" checked disabled> Hours along the bottom</li>
<li class="task-list-item"><input type="checkbox" disabled> Follow the pointer</li>
</ul>
<p>The heights come from <code>heightAt</code>:</p>
<div class="highlight highlight-source-ts"><pre><span class="pl-k">const</span> <span class="pl-c1">middle</span> <span class="pl-k">=</span> (before.height <span class="pl-k">+</span> after.height) <span class="pl-k">/</span> <span class="pl-c1">2</span></pre></div>`
  })
  tide.files.push(...changes.map(([, , path]) => path))
  addCommits(tide, 'feature/tide-chart')
  tide.viewed.add(tide.files[0])
  tide.timeline.push(
    { type: 'ReviewRequestedEvent', id: 'E1', createdAt: at(300), actor: actor('priya'), requestedReviewer: { login: 'mia' } },
    { type: 'IssueComment', id: 'C1', createdAt: at(210), author: actor('mia'), bodyHTML: '<p>This is lovely. Could the preview use <em>Milford Sound</em>? The range there is easier to see.</p>' },
    { type: 'PullRequestReview', id: 'R1', state: 'COMMENTED', submittedAt: at(150), author: actor('tane'), bodyHTML: '<p>Reads well. Two small things below.</p>' }
  )
  github.addThread(tide, { path: 'src/chart/axis.ts', line: 7 }, [
    { by: 'tane', html: '<p>Every six hours leaves a lot of room on a wide screen. Would every three fit?</p>', minutes: 150, hunk: hunk('src/chart/axis.ts', 7), review: 'R1' },
    { by: 'priya', html: '<p>It does from about 480 px. I will make it depend on the width.</p>', minutes: 40, review: 'R9' }
  ])
  github.addThread(tide, { path: 'src/chart/curve.ts', line: 10, startLine: 9, startDiffSide: 'RIGHT', isResolved: true }, [
    { by: 'tane', html: '<p>Could two tides ever be at the same time? This would divide by zero.</p>', minutes: 150, hunk: hunk('src/chart/curve.ts', 10), review: 'R1' },
    { by: 'priya', html: '<p>No, the tables never have that.</p>', minutes: 60, review: 'R9' }
  ])

  const saved = github.addPull(46, 'Keep tide tables on the device', 95, {
    headRefName: 'feature/offline', baseRefOid: main, headRefOid: offline, author: actor('mia'), labels: list(LABELS.offline),
    statusCheckRollup: { state: 'PENDING' }, totalCommentsCount: 2, latestOpinionatedReviews: list({ state: 'APPROVED', author: actor('tane') })
  })
  addCommits(saved, 'feature/offline')
  const more = [
    [49, 'Point out spring tides in the list', 18, 'tane', { isDraft: true, headRefName: 'feature/spring-tides', labels: list(LABELS.chart) }],
    [45, 'Heights are off by an hour when daylight saving ends', 260, 'mia', { headRefName: 'fix/daylight-saving', labels: list(LABELS.bug), statusCheckRollup: { state: 'SUCCESS' }, latestOpinionatedReviews: list({ state: 'CHANGES_REQUESTED', author: actor('priya') }), totalCommentsCount: 8 }],
    [41, 'Explain where the tables come from', 1500, 'alex', { headRefName: 'docs/sources', labels: list(LABELS.docs), statusCheckRollup: { state: 'SUCCESS' }, viewerDidAuthor: true, latestOpinionatedReviews: list({ state: 'APPROVED', author: actor('mia') }) }],
    [38, 'Add stations around Stewart Island', 4300, 'huia', { headRefName: 'stewart-island', isCrossRepository: true, headRepositoryOwner: { login: 'huia' }, statusCheckRollup: { state: 'SUCCESS' }, totalCommentsCount: 3 }],
    [37, 'Read tables in the new format', 6100, 'priya', { headRefName: 'feature/new-format', statusCheckRollup: { state: 'FAILURE' }, totalCommentsCount: 1 }]
  ]
  for (const [number, title, minutes, by, raw] of more) github.addPull(number, title, minutes, { baseRefOid: main, headRefOid: main, author: actor(by), ...raw })

  const run = (id, title, minutes, raw, jobs) => github.addRun(id, title, minutes, { head_sha: main, actor: { login: 'priya', avatar_url: '' }, ...raw }, jobs)
  run(905, 'Point out spring tides in the list', 1.6, { status: 'in_progress', conclusion: null, head_branch: 'feature/spring-tides', actor: { login: 'tane', avatar_url: '' } }, [
    job(9051, 'lint', 'success', 1.6, 34, [step(1, 'Set up job', 'success', 1.6, 3), step(2, 'Lint', 'success', 1.5, 30)]),
    job(9052, 'test', null, 1.5, 0, [step(1, 'Set up job', 'success', 1.5, 3), step(2, 'Check out the code', 'success', 1.4, 2), step(3, 'Install packages', 'success', 1.3, 14), step(4, 'Run tests', null, 1, null), step(5, 'Upload coverage', null, 0, 0)]),
    job(9053, 'build', null, 1, 0)
  ])
  run(904, 'Keep tide tables on the device', 3, { status: 'queued', conclusion: null, name: 'Deploy preview', head_branch: 'feature/offline', actor: { login: 'mia', avatar_url: '' } }, [job(9041, 'preview', null, 3, 0)])
  run(903, 'Show the tide as a chart', 12, { conclusion: 'failure', head_branch: 'feature/tide-chart', head_sha: chart, event: 'pull_request' }, [
    job(9031, 'lint', 'success', 12, 31, [step(1, 'Set up job', 'success', 12, 3), step(2, 'Lint', 'success', 11.9, 28)]),
    job(9032, 'test', 'failure', 12, 74, [step(1, 'Set up job', 'success', 12, 2), step(2, 'Check out the code', 'success', 11.9, 2), step(3, 'Install packages', 'success', 11.8, 11), step(4, 'Run tests', 'failure', 11.7, 9), step(5, 'Upload coverage', 'skipped', 11.5, 0)]),
    job(9033, 'build', 'success', 12, 58, [step(1, 'Set up job', 'success', 12, 3), step(2, 'Build', 'success', 11.9, 55)])
  ])
  github.logs.set(9032, testLog(12))
  github.logs.set(9031, testLog(12).split('\n').slice(0, 12).join('\n'))
  run(902, 'Show the tide as a chart', 13, { name: 'Deploy preview', head_branch: 'feature/tide-chart', head_sha: chart, event: 'pull_request' }, [job(9021, 'preview', 'success', 11, 96)])
  run(901, 'Add stations in Fiordland', 60, {}, [])
  run(900, 'Update tide tables', 200, { name: 'Update tide tables', event: 'schedule' }, [])
  run(899, 'Make warnings stand out', 420, { actor: { login: 'tane', avatar_url: '' } }, [])
  run(898, 'Read tables in the new format', 900, { conclusion: 'cancelled', head_branch: 'feature/new-format' }, [])
  run(897, 'Explain where the tables come from', 1500, { head_branch: 'docs/sources', actor: { login: 'alex', avatar_url: '' } }, [])

  const address = await github.start()
  return { github, env: { GITGRAPH_GITHUB_API: address, GITGRAPH_GITHUB_TOKEN: TOKEN } }
}

/** The team's shared copy of the demo project. */
export const sharedCopy = (root) => join(root, '..', 'shared.git')
