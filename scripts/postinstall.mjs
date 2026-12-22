// Finishes what pnpm leaves undone after an install.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const modules = join(import.meta.dirname, '..', 'node_modules')

// node-pty's prebuilt `spawn-helper` can arrive without its executable bit, which makes every
// terminal launch fail with "posix_spawnp failed" on macOS.
const prebuilds = join(modules, 'node-pty', 'prebuilds')
if (process.platform !== 'win32' && existsSync(prebuilds)) {
  for (const dir of readdirSync(prebuilds)) {
    const helper = join(prebuilds, dir, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}

// Electron no longer downloads its program when it is installed. Do it now, so the first
// `pnpm run dev` just starts. Without a connection, the first run tries again.
const electron = join(modules, 'electron')
if (existsSync(join(electron, 'install.js')) && !existsSync(join(electron, 'path.txt')) && !process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  const { status } = spawnSync(process.execPath, [join(electron, 'install.js')], { stdio: 'inherit' })
  if (status !== 0) console.warn('Electron was not downloaded. Run "pnpm exec install-electron" when you are online.')
}
