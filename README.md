# GitGraph

A desktop Git client built around a visual commit graph, for macOS, Windows and Linux.

It runs entirely on your machine, with no GitGraph account, no telemetry and no servers of its own.
The network is only used for two things:

- What `git` does when you fetch, pull, push or clone. GitGraph also fetches the open repository from
  its own remotes every minute, which you can slow down or turn off in Settings.
- GitHub, if you open the pull requests or pipelines of a repository. It is only asked while you are
  looking at them.

## Showcase

See every branch, tag, stash and uncommitted change in one graph. Click a commit to see what changed.

<img src="docs/screenshots/graph.webp" alt="GitGraph showing a commit graph with three lanes of branches, and the details of the selected commit">

<table>
<tr>
<td width="50%" valign="top">

**Commit exactly what you mean**<br>
Stage or discard files, hunks or single lines.

<img src="docs/screenshots/stage-lines.webp" alt="A diff with four lines selected and buttons to stage or discard just those lines">

</td>
<td width="50%" valign="top">

**Read changes side by side**<br>
Or in one column, with the changed words marked.

<img src="docs/screenshots/split-diff.webp" alt="Old and new versions of a TypeScript file next to each other">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Tidy up before you push**<br>
Reorder, reword, squash or drop commits in an interactive rebase.

<img src="docs/screenshots/rebase.webp" alt="Seven commits in a rebase, with one dropped, one folded into another and one being reworded">

</td>
<td width="50%" valign="top">

**Resolve conflicts line by line**<br>
Tick what to keep from each side and watch the result build up.

<img src="docs/screenshots/conflict.webp" alt="A merge conflict with lines ticked on both sides and the merged result below">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Drag a branch onto another**<br>
Then choose to merge, squash, fast-forward or rebase.

<img src="docs/screenshots/drag-to-merge.webp" alt="A menu of ways to combine two branches, opened by dropping one on the other">

</td>
<td width="50%" valign="top">

**Keep your hands on the keyboard**<br>
<kbd>⌘P</kbd> or <kbd>Ctrl</kbd>+<kbd>P</kbd> finds commands and branches by name.

<img src="docs/screenshots/commands.webp" alt="The command palette listing commands with their shortcuts">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Review pull requests**<br>
Read the changes, comment on lines, then approve and merge.

<img src="docs/screenshots/pull-request.webp" alt="The files of a pull request, with a conversation between two people under one of the lines">

</td>
<td width="50%" valign="top">

**Watch your pipelines**<br>
See which step each one is on, and why it failed.

<img src="docs/screenshots/pipelines.webp" alt="A list of pipelines, and the jobs, steps and log of one that failed">

</td>
</tr>
</table>

It comes with a light theme too, and a terminal that opens in your repository.

<img src="docs/screenshots/light-theme.webp" alt="The commit graph in the light theme, with a terminal open below it">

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
- **Pull requests:** list, filter and search them. Read the conversation, checks and changes, comment
  on lines, send a review, check out and merge. Open new ones, and look through the changes before
  you do.
- **Pipelines:** GitHub Actions with live jobs and steps, and logs you can search. Cancel a run, or
  run it again.
- **Safety:** undo and redo for git actions. Discarded changes can be brought back, and untracked
  files go to the trash.
- **Everything else:** remotes, tags, worktrees, submodules, a built-in terminal, and a log of every
  git command the app runs.

## Connect to GitHub

Open **PRs** or **Pipelines** on the left of a repository that has a remote on github.com. If you use
the [GitHub command line tool](https://cli.github.com), GitGraph uses its login and there is nothing to
set up. Otherwise it asks for a personal access token, which is encrypted with the keychain of your
system.

GitHub Enterprise Server and other hosts are not supported yet.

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
| `⌘N` | New pull request |
| `⌘L` / `⌘⇧L` / `⌘⇧P` | Fetch / pull / push |
| `⌘Z` / `⌘⇧Z` | Undo / redo the last git action |
| `⌘⇧H` | Stash changes |
| `H` / `W` | Go to the current commit / uncommitted changes |
| `` ⌃` `` | Terminal |
| `Alt+1` / `Alt+2` / `Alt+3` | Code / pull requests / pipelines |
| `O` / `F` / `C` | Overview or description, files or commits of a pull request |
| `M` | Mark a file of a pull request as viewed and go on to the next |

## Develop

| Command | What it does |
| --- | --- |
| `pnpm run dev` | Run with live reload |
| `pnpm run check` | Typecheck, lint, and unit and integration tests |
| `pnpm run test:e2e` | Build, then drive the real app with Playwright |
| `pnpm run screenshots` | Build, then retake the pictures in this readme on a made-up project |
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
