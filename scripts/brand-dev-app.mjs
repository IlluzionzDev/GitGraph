// Gives the app GitGraph's name and icon in the Dock and menu bar during development.
// macOS reads both from the program's bundle, which in development is the stock Electron.app.
// Packaged apps get theirs from electron-builder instead.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const bundle = join(root, 'node_modules', 'electron', 'dist', 'Electron.app')

if (process.platform === 'darwin' && existsSync(bundle)) {
  const { productName } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const plist = join(bundle, 'Contents', 'Info.plist')
  const icon = join(bundle, 'Contents', 'Resources', 'electron.icns')
  const ourIcon = join(root, 'build', 'icon.icns')

  const plutil = (...args) => spawnSync('plutil', [...args, plist], { encoding: 'utf8' })
  const named = plutil('-extract', 'CFBundleName', 'raw', '-o', '-').stdout?.trim() === productName
  if (!named || !readFileSync(icon).equals(readFileSync(ourIcon))) {
    for (const key of ['CFBundleName', 'CFBundleDisplayName']) plutil('-replace', key, '-string', productName)
    copyFileSync(ourIcon, icon)
    // macOS remembers names and icons until the bundle's date changes.
    utimesSync(bundle, new Date(), new Date())
  }
}
