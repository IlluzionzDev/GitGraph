# GitGraph: application plan

A cross-platform desktop Git client built around a visual commit graph, in the style of GitKraken.
It runs entirely on the user's machine: no accounts, no telemetry, no hosted services.

## 1. Principles

1. **Local only.** The app never makes a network request of its own. The only traffic is what `git`
   does when the user fetches, pulls, pushes or clones, and a background `git fetch` of the open
   repository. That runs every minute by default, never asks for a password and can be turned off.
   The renderer is blocked from the network in code, not just by convention.
2. **Real git.** Every operation runs the system `git`. Hooks, SSH config, credential helpers, commit
   signing and LFS behave exactly as they do in a terminal.
3. **Nothing hidden.** Every command the app runs is listed in an activity log with its output.
4. **Hard to lose work.** Undo/redo for history operations, trash instead of delete for untracked
   files, `--force-with-lease --force-if-includes` instead of `--force`, and a confirmation before
   anything destructive.
5. **Keyboard first.** Every action is in the command palette and the common ones have shortcuts.
6. **Explained in place.** Tooltips appear almost at once. They say what a button will do in the
   current state of the repository, or why it is disabled, and show its shortcut.

## 2. Scope

| Area | Included |
| --- | --- |
| Repositories | Open, clone (with progress), init, recent list, tabs, drag a folder in |
| Graph | Coloured lanes, WIP row, stash nodes, ref labels, virtualised rows, load-more on scroll, resizable columns, hide/solo branches |
| Search | Message, `author:`, `file:`, `change:` (pickaxe), SHA |
| Branches | Create, checkout, rename, delete (local and remote), upstream, merge (default/no-ff/ff-only/squash), rebase, fast-forward, drag one branch onto another |
| Commits | Commit, amend, cherry-pick, revert, reset (soft/mixed/hard), tag, compare two commits, export and apply patches |
| Interactive rebase | Reorder, pick, reword, edit, squash, fixup, drop |
| Working tree | Stage/unstage/discard by file, hunk or line; stash (including untracked); ignore |
| Diff | Unified and split, hunks or full file, syntax highlighting, intra-line changes, whitespace toggle, image diff |
| Files | Blame, file history |
| Conflicts | Three-way merge view with per-conflict and per-line picks, editable result, continue/skip/abort |
| Remotes | Add/edit/remove, fetch, pull (ff/merge/rebase), push, force-with-lease, publish, tags |
| Other | Worktrees, submodules, reflog, integrated terminal, undo/redo, themes, activity log |

**Out of scope** because they need a hosted service: pull requests, issues, avatars from Gravatar,
cloud workspaces, AI features, sign-in, telemetry and auto-update.

## 3. Architecture

```
┌──────────────── renderer (sandboxed) ────────────────┐
│ React UI · Zustand store · graph layout · highlighter │
└───────────────▲──────────────────────────────────────┘
                │ typed IPC (contextBridge, allow-listed)
┌───────────────▼──────────────── main ────────────────┐
│ git runner · parsers · write queue · undo journal     │
│ fs watcher · askpass server · pty terminals · settings│
└───────────────▲──────────────────────────────────────┘
                │ spawn (argument arrays, never a shell)
             system git
```

| Decision | Choice | Reason |
| --- | --- | --- |
| Shell | Electron | One rendering engine on all three platforms |
| Git access | System `git` | libgit2 has gaps in hooks, credentials, signing, LFS and rebase |
| Graph rendering | One small SVG per visible row | No scroll lag between graph and text, unlike a synced canvas |
| Diff view | Custom, virtualised | Line-level staging is awkward to add to an editor component |
| Highlighting | Shiki in a web worker | VS Code grammars without blocking the UI |
| State | Zustand | Small, and works outside React for commands and shortcuts |

### Where things are

| Folder | Holds |
| --- | --- |
| `src/shared` | Types, the IPC contract, and logic without side effects: diffs, conflicts, graph layout, history updates |
| `src/main/git` | One repository. `state` and `refs` read it, `writer` queues changes and records undo steps in `journal`, `repo` has the operations |
| `src/main` | The window, settings, terminals, credential prompts, file watching and the environment that git runs in |
| `src/renderer/src/store` | State per tab, refreshing, navigation, commands, menus, and one file of actions per subject |
| `src/renderer/src/components` | The views. Merge, rebase, blame, history and the terminal are loaded when they are first needed |

### Speed

The rule is to do nothing twice, and never to wait for something that is not needed yet.

- **Reading.** Every part of a repository's state has a version. The interface sends the versions it
  has, and only gets the parts that changed. In repositories with many refs, only refs that moved are
  read in full.
- **History.** It is read in pages, and each page starts where the last one ended. After a commit or a
  fetch, only the new commits are read and merged into the list, however long that is.
- **Graph.** The layout works out rows as they come into view.
- **Starting.** The login shell can take a second to give its `PATH`. Reading starts with the one from
  the last time, while anything that can run a hook waits for the real one. The first repository is
  read while the window loads. On a Mac, Apple's `git` launcher is skipped after the first run.
- **Highlighting.** The worker prepares the languages in a file list before a file is opened, and only
  colours a file as far down as the diff goes.

### Processes and safety

- `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP, and an `app://` protocol.
- All web requests outside the app's own origin are cancelled.
- Paths are passed after `--`. Ref names starting with `-` are rejected.
- Writes to a repository are queued one at a time. Reads run with `GIT_OPTIONAL_LOCKS=0`, so a
  background refresh never holds `index.lock` against the user's terminal.
- Credentials are requested through `GIT_ASKPASS`/`SSH_ASKPASS`, shown in the app, handed straight to
  git and never stored by GitGraph.

### Graph layout

Commits arrive children-first. Each lane holds the SHA it is waiting for:

1. A commit sits in the leftmost lane waiting for it, or the first free lane.
2. Other lanes waiting for the same commit end there (branch points).
3. The first parent keeps the lane. Extra parents join a lane already waiting for them or open a new
   one (merges).

Lane 0 is reserved for the history of `HEAD`, so the current branch is always a straight line on the
left. Lanes never shift sideways, which keeps lines straight and easy to follow.

### Undo

Before and after each history operation the app records `HEAD` and all branch and tag positions.
Undo restores the earlier positions, and refuses if the repository has moved since. Discarded file
contents are saved as blobs first, so a discard can be undone too. Files are put back with a rename,
so they are never missing or half written.

Each step has a number. The Undo button on a message only takes back the step it came with.

### Unfinished work

Things that someone has typed or chosen belong to their repository, not to the view that shows them:
commit messages, merge choices and rebase plans survive a look at another tab. They are tied to what
they were made for. A rebase plan starts again when the branch moves, an amend is cancelled when there
is a newer commit, and merge choices are dropped when the file has other conflicts.

## 4. Layout

```
┌ tabs ────────────────────────────────────────────────────────────┐
├ repo ▸ branch │ undo redo │ fetch pull push │ branch stash pop … ┤
├ refs ─────┬ graph / diff / blame / merge / rebase ┬ commit panel ┤
│ local     │                                       │ details, or  │
│ remotes   │                                       │ staging      │
│ stashes … ├ terminal ─────────────────────────────┤              │
└ status bar ──────────────────────────────────────────────────────┘
```

## 5. Build order

1. Project setup, typed IPC, git runner
2. Parsers, graph layout, patch builder, with unit tests
3. Read and write operations, undo journal, interactive rebase, with tests on real repositories
4. Shell UI: tabs, toolbar, sidebar, graph, commit panel
5. Diff viewer and line staging
6. Merge view, rebase view, blame, history
7. Palette, shortcuts, settings, terminal, activity log
8. End-to-end tests against the real app, then packaging

## 6. Testing

- **Unit:** parsers, graph layout, diff parsing, patch building, conflict parsing, tooltips.
- **Integration:** every repository operation against temporary repositories with a real `git`, and
  random histories that must stay the same as what `git` reads.
- **End-to-end:** Playwright drives the built Electron app. Set `GITGRAPH_APP` to the program inside
  a packaged build to run the same tests against that.

## 7. Packaging

electron-builder makes a dmg for macOS, an installer for Windows, and an AppImage, deb and rpm for
Linux, each for Intel and ARM. Everything except `node-pty` is bundled, so it is the only runtime
dependency. Its binaries are kept outside the archive because the system has to run them as files.

The release workflow builds each version on the kind of machine it is for, and runs the end-to-end
tests against the packaged app there. The result is a draft release, published by hand.

macOS builds are signed ad hoc. The build never looks for a certificate in the keychain; signing for
distribution is an explicit choice in `electron-builder.yml`.
