import { execFileSync } from 'node:child_process'
import { delimiter, dirname } from 'node:path'
import { defineConfig } from 'vitest/config'

/** On a Mac without another git, `git` is a launcher that takes longer than the commands the tests run with it. */
function pathWithRealGit(): string {
  const path = process.env.PATH ?? ''
  if (process.platform !== 'darwin') return path
  try {
    if (execFileSync('which', ['git'], { encoding: 'utf8' }).trim() !== '/usr/bin/git') return path
    const git = execFileSync('xcrun', ['-f', 'git'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return `${dirname(git)}${delimiter}${path}`
  } catch {
    return path
  }
}

export default defineConfig({
  test: {
    include: ['tests/{unit,integration}/**/*.test.ts'],
    env: { PATH: pathWithRealGit() },
    testTimeout: 20_000
  }
})
