// Takes the screenshots for the readme: `pnpm run screenshots`.
// Runs the built app out of sight on a made-up project, with settings of its own.
// Set GITGRAPH_APP to the program inside a packaged build to use that instead.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { putOnGitHub, sharedCopy } from './demo-github.mjs'
import { buildConflict, buildDemo, buildSecond } from './demo-repo.mjs'

const ROOT = join(import.meta.dirname, '..')
const OUT = join(ROOT, 'docs', 'screenshots')
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gitgraph-screenshots-')))
const demo = buildDemo(join(dir, 'work'))
const second = buildSecond(join(dir, 'work'))
const conflicted = buildConflict(demo, join(dir, 'conflict'))
const hosted = buildDemo(join(dir, 'hosted'))
const { github, env: onGitHub } = await putOnGitHub(hosted, sharedCopy(hosted))
mkdirSync(OUT, { recursive: true })

/** The top of one part of the window, in the shape all cropped pictures share. */
async function cropTo(page, { selector, margin = 0 }) {
  const box = await page.locator(selector).boundingBox()
  const width = box.width + margin * 2
  return { x: box.x - margin, y: box.y - margin / 2, width, height: width / 1.6 }
}

/**
 * Saves the window, or a part of it, as WebP with rounded corners. The whole window also gets its
 * buttons, which macOS draws on top of the page.
 */
async function save(page, name, crop) {
  const text = (await page.locator('body').innerText()).toLowerCase()
  const computer = hostname().split('.')[0]
  for (const secret of [userInfo().username, computer]) {
    if (text.includes(secret.toLowerCase())) throw new Error(`${name} shows "${secret}", which is about this computer`)
  }
  const clip = crop && (await cropTo(page, crop))
  const png = (await page.screenshot({ clip })).toString('base64')
  const webp = await page.evaluate(async ([data, buttons]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]))
    const scale = window.devicePixelRatio
    const [width, height] = [image.width / scale, image.height / scale]
    const canvas = new OffscreenCanvas(image.width, image.height)
    const draw = canvas.getContext('2d')
    draw.scale(scale, scale)
    draw.beginPath()
    draw.roundRect(0, 0, width, height, 10)
    draw.clip()
    draw.drawImage(image, 0, 0, width, height)
    draw.strokeStyle = 'rgb(128 128 128 / 0.5)'
    draw.stroke()
    if (buttons) {
      for (const [i, colour] of ['#ff5f57', '#febc2e', '#28c840'].entries()) {
        draw.fillStyle = colour
        draw.beginPath()
        draw.arc(20 + i * 20, 20, 6, 0, Math.PI * 2)
        draw.fill()
      }
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })).arrayBuffer())
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  }, [png, !crop && process.platform === 'darwin'])
  writeFileSync(join(OUT, `${name}.webp`), Buffer.from(webp, 'base64'))
  console.log(name)
}

/** Opens the app on these repositories, hands over its page, and closes it again. */
async function withApp({ tabs, size, settings, env }, play) {
  const profile = mkdtempSync(join(dir, 'profile-'))
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ openTabs: tabs, activeTab: tabs[0], autoFetchMinutes: 0, ...settings }))
  const app = await _electron.launch({
    ...(process.env.GITGRAPH_APP ? { executablePath: process.env.GITGRAPH_APP } : { args: [ROOT] }),
    cwd: ROOT,
    // Nothing answers at this address, so that no picture shows a real login.
    env: { ...process.env, GITGRAPH_GITHUB_API: 'http://127.0.0.1:9', GITGRAPH_GITHUB_TOKEN: '', SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: '/dev/null', GITGRAPH_USER_DATA: profile, GITGRAPH_HIDDEN: '1', GITGRAPH_SKIP_SHELL_ENV: '1', ...env }
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), size)
    await page.locator('.commit-row:not(.is-wip)').first().waitFor()
    await play(page)
  } finally {
    await app.close()
  }
}

const commitRow = (page, text) => page.locator('.commit-row', { hasText: text })

const TABS = [demo, second]
const DEFAULTS = { graphColumnWidth: 100, refColumnWidth: 190, sidebarWidth: 220, detailWidth: 310 }
const SPLIT_COMMIT = "Show times in the station's own time zone"

/** Every picture: how to set the app up, what to do before the shot, and which part to show. */
const SCENES = {
  graph: {
    async play(page) {
      await commitRow(page, SPLIT_COMMIT).click()
    }
  },
  'stage-lines': {
    crop: { selector: '.diff' },
    async play(page) {
      await page.getByRole('list', { name: 'Unstaged files' }).getByRole('listitem').filter({ hasText: 'axis.ts' }).click()
      await page.getByLabel('Commit summary').fill('Label every third hour')
      for (const text of ['[0, 6, 12, 18, 24]', '[0, 3, 6, 9', 'every six hours', 'every three hours']) {
        await page.locator('.diff-row', { hasText: text }).locator('.gutter').first().click()
      }
    }
  },
  'split-diff': {
    crop: { selector: '.diff' },
    settings: { diffSplit: true, sidebarWidth: 200, detailWidth: 280 },
    async play(page) {
      await commitRow(page, SPLIT_COMMIT).click()
      await page.getByRole('list', { name: 'Changed files' }).getByRole('listitem').filter({ hasText: 'tides.ts' }).click()
    }
  },
  rebase: {
    size: [1130, 690],
    crop: { selector: '.rebase' },
    async play(page) {
      await page.locator('.cell-refs > .pill', { hasText: /^main$/ }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Interactive rebase feature/tide-chart onto main…' }).click()
      const action = (text) => page.getByLabel(`Action for ${text}`)
      await action('Fix a typo in the labels').selectOption('fixup')
      await action('Try a grid behind the curve').selectOption('drop')
      await action('Label the hours along the bottom').selectOption('reword')
      await page.getByLabel('Commit message').first().fill('Label the hours along the bottom of the chart')
    }
  },
  conflict: {
    size: [1440, 740],
    crop: { selector: '.merge' },
    tabs: [conflicted, second],
    async play(page) {
      await page.locator('.conflicts .file-main').first().click()
      await page.locator('.merge-side.is-ours .merge-line').first().click()
      for (const text of ['const from', 'return [']) await page.locator('.merge-side.is-theirs .merge-line', { hasText: text }).click()
      await page.getByLabel('Merge result').evaluate((result) => result.scrollTo(0, result.scrollHeight))
    }
  },
  'pull-request': {
    size: [1180, 860],
    crop: { selector: '.section' },
    tabs: [hosted, second],
    env: onGitHub,
    async play(page) {
      await page.getByRole('button', { name: 'Pull requests' }).click()
      await page.locator('.pull-row', { hasText: 'Show the tide as a chart' }).click()
      await page.getByRole('tab', { name: /^Files/ }).click()
      await page.locator('.note-box').first().waitFor()
    }
  },
  pipelines: {
    size: [1180, 860],
    crop: { selector: '.section' },
    tabs: [hosted, second],
    env: onGitHub,
    async play(page) {
      await page.getByRole('button', { name: 'Pipelines' }).click()
      await page.locator('.pipeline-row', { hasText: 'Show the tide' }).first().click()
      await page.locator('.log-line').first().waitFor()
    }
  },
  'drag-to-merge': {
    crop: { selector: '.graph' },
    async play(page) {
      const pill = (name) => page.locator('.cell-refs > .pill', { hasText: name })
      await pill('feature/offline').dragTo(pill(/^main$/))
      await page.getByRole('menuitem', { name: 'Merge feature/offline into main', exact: true }).waitFor()
    },
    keepPointer: true
  },
  commands: {
    crop: { selector: '.is-palette', margin: 60 },
    async play(page) {
      await page.keyboard.press(`${MOD}+p`)
      await page.keyboard.type('sta')
    },
    keepPointer: true
  },
  'light-theme': {
    settings: { theme: 'light', terminalHeight: 250 },
    async play(page) {
      await commitRow(page, 'Point out spring tides').click()
      await page.keyboard.press('Control+`')
      await page.locator('.xterm-helper-textarea').waitFor()
      await page.waitForTimeout(500)
      // The usual prompt gives away the names of the computer and its user.
      await page.keyboard.type("PS1='$ ' && clear\n")
      await page.waitForTimeout(300)
      await page.keyboard.type('git status --short --branch\n')
    }
  }
}

async function take(name) {
  const { tabs = TABS, size = [1440, 900], settings, env, crop, play, keepPointer } = SCENES[name]
  await withApp({ tabs, size, env, settings: { ...DEFAULTS, ...settings } }, async (page) => {
    await play(page)
    // Somewhere that highlights nothing.
    if (!keepPointer) await page.mouse.move(500, 4)
    // Time for colours, animations and the last answers from git.
    await page.waitForTimeout(900)
    await save(page, name, crop)
  })
}

try {
  // Names on the command line take only those pictures again.
  const queue = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SCENES)
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) await take(name)
  }
  await Promise.all([worker(), worker(), worker()])
} finally {
  github.stop()
  rmSync(dir, { recursive: true, force: true })
}
