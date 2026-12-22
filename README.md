# GitGraph

A desktop Git client built around a visual commit graph, for macOS, Windows and Linux.

It runs entirely on your machine. There are no accounts, no telemetry and no hosted services. The
only network traffic is what `git` does when you fetch, pull, push or clone. GitGraph also fetches the
open repository from its own remotes every minute, which you can slow down or turn off in Settings.

## Install

You need [git](https://git-scm.com/downloads). Then get the file for your system from the
[latest release](https://github.com/IlluzionzDev/GitGraph/releases/latest).

The app is not signed with a paid developer certificate, so your system asks you to confirm it the
first time.

- **macOS:** open the `.dmg` and drag GitGraph to Applications. Use `arm64` for Apple silicon and
  `x64` for Intel. When macOS blocks the first launch, go to System Settings > Privacy & Security and
  choose **Open Anyway**.
- **Windows:** run the `.exe`. If SmartScreen appears, choose **More info**, then **Run anyway**.
- **Debian and Ubuntu:** `sudo apt install ./GitGraph-*.deb`
- **Fedora:** `sudo dnf install ./GitGraph-*.rpm`
- **Any other Linux:** make the `.AppImage` executable with `chmod +x`, then run it.

## Run from source

You need [Node.js](https://nodejs.org) 22 or later, [pnpm](https://pnpm.io/installation) and `git` on
your `PATH`.

```sh
pnpm install
pnpm run dev
```

On Linux, `pnpm install` compiles the terminal module, so you also need Python 3, `make` and a C++
compiler.

## What it does

- **Graph:** branches, tags, stashes and uncommitted changes in one view. Hide or solo branches, and
  drag one branch onto another to merge or rebase.
- **Changes:** stage, unstage or discard files, hunks or single lines.
- **Diffs:** unified or split, with syntax highlighting, image comparison, blame and file history.
- **History:** interactive rebase, cherry-pick, revert, reset, amend, patches and reflog.
- **Conflicts:** pick lines from either side and edit the result before saving.
- **Safety:** undo and redo for git actions. Discarded changes can be brought back, and untracked
  files go to the trash.
- **Everything else:** remotes, tags, worktrees, submodules, a built-in terminal, and a log of every
  git command the app runs.

## Shortcuts

`⌘` is `Ctrl` on Windows and Linux. Press `?` in the app for the full list, or `⌘P` to run any
command by name.

| Key | Action |
| --- | --- |
| `⌘P` | Command palette |
| `⌘F` or `/` | Find commits. Also takes `author:`, `file:` and `change:` |
| `↑` `↓` or `K` `J` | Move through commits, or through files in a diff |
| `Enter` / `Esc` | Open the first changed file / go back to the graph |
| `S` | Stage or unstage the open file or the selected lines |
| `N` / `⇧N` | Next / previous change in a file |
| `C`, then `⌘↩` | Write a message, then commit |
| `⌘⇧↩` | Stage everything and commit |
| `⌘B` | Create a branch |
| `⌘L` / `⌘⇧L` / `⌘⇧P` | Fetch / pull / push |
| `⌘Z` / `⌘⇧Z` | Undo / redo the last git action |
| `⌘⇧H` | Stash changes |
| `H` / `W` | Go to the current commit / uncommitted changes |
| `` ⌃` `` | Terminal |

## Develop

| Command | What it does |
| --- | --- |
| `pnpm run dev` | Run with live reload |
| `pnpm run check` | Typecheck, lint, and unit and integration tests |
| `pnpm run test:e2e` | Build, then drive the real app with Playwright |
| `pnpm run package:dir` | Build an unpacked app into `release/` |
| `pnpm run package:mac` | Build an installer into `release/`. Also `:win` and `:linux` |

The code is in four parts:

- `src/main` runs git, watches files, and owns terminals and settings.
- `src/preload` exposes a fixed list of calls to the interface.
- `src/renderer` is the React interface. It has no access to files or the network.
- `src/shared` holds the graph layout, diff and conflict logic, and the types both sides use.

[docs/PLAN.md](docs/PLAN.md) covers the design and the reasons behind it.

### Release

```sh
pnpm version patch
git push --follow-tags
```

This starts the [release workflow](.github/workflows/release.yml), which tests and packages the app
on macOS, Windows and Linux, for both Intel and ARM. It ends with a draft release that holds every
installer. Look it over on the Releases page, then publish it.

To get rid of the first-launch warning on macOS, set `mac.identity` in `electron-builder.yml` to a
Developer ID and turn on `hardenedRuntime`.

## Licence

[MIT](LICENSE)
