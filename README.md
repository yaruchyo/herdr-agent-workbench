# Agent Workbench for Herdr

Manage several projects, coding agents, Git worktrees and local development
servers in one [Herdr](https://herdr.dev/) window on macOS. Review a change,
edit it in the diff, then return to the agent that made it.

![Atlas demo: Python and JSON in split editors above a full-width OpenCode terminal, with agents, services and conversation history on the right](preview.png)

The screenshots use fictional projects and sample conversations in an isolated
Herdr installation. [Review a split diff](docs/screenshots/commit.png) ·
[Browse Git history](docs/screenshots/git-history.png)

[Install](#install) · [First project](#first-project) · [Shortcuts](#shortcuts) · [Layout recipe](RECIPE.md) · [Troubleshooting](#troubleshooting)

| Panel | What you can do |
| --- | --- |
| **Project** | Search names and contents, create and select multiple items, edit in split tabs, and preview Markdown, images and PDFs. |
| **Commit** | Compare files side by side, edit the working copy, stage changes, roll back checked files and commit across repositories. |
| **Git and Worktrees** | Browse history and branches. Select a checkout for review without moving existing shell or agent sessions. |
| **Terminal** | Open tabs and split panes. Switch projects without restarting your shells. |
| **Agents** | Group conversations by project, mark a chat for later, and optionally navigate OpenCode message history. |
| **Services** | See local listeners and manage registered servers. Switch the affected servers to a feature checkout. |

## Install

**Platform:** macOS, tested on Apple Silicon. Install [Herdr](https://herdr.dev/download/),
open it once, finish the welcome screen and leave it running. You need `herdr-app`,
`hc`, Git, Python 3.9+ and the Swift compiler on your `PATH`. If needed, install
Apple's Command Line Tools using `xcode-select --install`. OpenCode is optional.

```sh
git clone https://github.com/yaruchyo/herdr-agent-workbench.git
cd herdr-agent-workbench
./install.sh
herdr-app do layout.switch --name agent-workbench
```

You can also choose **agent-workbench** in Herdr Settings. The installer builds
the native file helper, installs seven mods, a layout and a theme, and merges
[shortcuts](keys.json). Existing conflicting shortcuts win. It links `herdr-run`
in `~/.local/bin`; add that folder to `PATH` to use the command. If another
file or symlink already occupies that path, the installer keeps it and prints
the path to this installation's runner instead.

The default app home is `~/.config/herdr-app`. `HERDR_APP_HOME` takes precedence
over `XDG_CONFIG_HOME/herdr-app`. Back up existing customizations with the same
names and your `keys.json` before installing. Reinstalling replaces packaged files.

### Optional: OpenCode message history

For local OpenCode V2 terminals, run this instead of the plain installer or add it later:

```sh
./install.sh --with-opencode-history
```

This installs a TUI plugin and adds it to your OpenCode `cli.json` plugins list.
Select a conversation to see your messages, newest first. Click the title to
rename it, click a message to jump to it, or right-click to add a local reaction.
Click the reaction to remove it. Use **Load earlier messages** at the bottom
to fetch older messages without losing your place. History remains readable
when the terminal does not support jumping.

## First project

1. Use **+** in the top bar to open a folder containing a Git repository.
2. Choose **Project** on the left. Open a text file and make an edit. Local
   edits autosave. Use the **+** at the right end of the file toolbar to create files.
3. Choose **Commit** or press **Cmd+Shift+G**. Click a file to review the diff.
   Checkboxes stage changes in Git; highlighting a row does not stage it.
4. Press **Cmd+T** for a terminal in the opened project. Start your coding agent
   there and use the right rail to open **Agents**.
5. To manage development servers, start with `herdr-run --help`. Registration is
   optional. Closing a project stops its managed services and preserves terminal
   sessions. Closing a terminal or chat ends that session.

### Working with files and Git

- **Project:** Shift-click a range or Cmd-click individual files and folders.
  Right-click to copy items, copy paths or move them to Trash. Click empty space
  before using **+** to create an item at the project root. [File actions](mods/workbench-files/FILE-ACTIONS.md)
- **Editor:** Local text files up to 1 MiB autosave after a pause. External edits
  that conflict with your changes leave a recovery draft. Remote files are read-only.
  Use the editor toolbar for Markdown modes, PDF pages and image zoom.
- **Commit:** Edit local files on the right of a split working diff. Edits do not
  automatically stage. **Commit** uses the staged index, including partially staged
  changes. **Rollback** acts on fully checked files after confirmation, skipping
  rows marked with a dash. **Delete** moves highlighted files to Trash instead.
  A failed push leaves the local commit intact.
- **Worktrees:** Selecting a checkout updates the files, diffs and running services
  of its repositories. Ordinary new terminals still start in the opened project.
  Use **New Terminal Here** to start a shell in a particular checkout.

### Services

Register each server once under the opened project, then use `herdr-run up NAME`.
For example, from a project with a `public/` folder containing a static site:

```sh
herdr-run register site --project "$PWD" --repo . --port 8080 \
  --health http://127.0.0.1:8080/ -- python3 -m http.server 8080 --bind 127.0.0.1 --directory public
herdr-run up site
herdr-run status
herdr-run down site
```

Use `--group APP` when registering related servers, then `herdr-run up --group APP`
to start them together. Drag Services from the right rail to dock it beside your
agent list and history. Stopped services stay stopped when switching worktrees.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| Cmd+T | New terminal in the opened project |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous terminal or focused editor tab |
| Ctrl+1…5 / Cmd+1…9 | Select project / terminal |
| Cmd+Shift+G / Option+F12 | Show Commit / Terminal |
| Cmd+Shift+V | Cycle Markdown modes in the editor |
| F7 / Shift+F7 | Next / previous change in Commit |

## What runs on your machine

Herdr runs these mods as your user. They read project files and Git metadata,
write local edits and recovery drafts, use the clipboard and macOS Trash, and
invoke Git, Python, the compiled Swift helper and `hc`. Git network operations
use your configured remotes and credentials. Markdown can load web images.
Services inspects local listeners with `lsof`, runs registered commands and
checks their HTTP health. Feature worktrees can share ignored environments
such as `.env`, `.venv` and `node_modules` with the primary checkout.

The optional history companion uses local sockets and OpenCode's connected
client. Renaming updates the OpenCode session. Reactions are local to Herdr.
The companion stores connection metadata in `~/.cache/herdr-history/` and
fetches messages on demand. Local PDF and image previews use a Swift helper.
Review submission can send comments to an agent through `hc`.

## Update

From a clean checkout, run `git pull --ff-only`, then rerun `./install.sh`.
Use `./install.sh --with-opencode-history` to update the companion too.
Check `herdr-app status` for errors.

## Uninstall

1. Stop any managed servers you want to shut down with `herdr-run down --project /absolute/project/path`.
   Resolve unsaved edits and switch to the built-in layout with `herdr-app do layout.switch --name main`.
2. If you enabled history, remove only the `integrations/opencode-history`
   entry from the plugins array in `~/.config/opencode/cli.json` (or your XDG config home).
3. Quit Herdr. In the app home, remove `layouts/agent-workbench.json`,
   `layouts/agent-workbench.svg`, `themes/workbench-jetbrains-dark.json`, the
   seven folders [listed in the recipe](RECIPE.md#built-from) under `mods/`,
   and `integrations/opencode-history` if installed. Restore any previous copies.
4. Remove `~/.local/bin/herdr-run` only if it links to this installation.
   Compare `keys.json` with your backup and remove only bindings added by this
   package. Keep unrelated shortcuts, app state and recovery drafts.

These steps retain local server registrations in `~/.local/state/herdr-run/`.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Installer cannot find Herdr | Open Herdr once. Run `command -v herdr-app hc` and verify the app home above. |
| Swift helper fails to build | Run `xcode-select -p` and `swiftc --version`. Install the Command Line Tools if missing. |
| A shortcut does something else | Check the installer's **Kept existing shortcut** messages and compare `keys.json`. |
| Git authentication fails | Check the remote and unlock your SSH key in the project terminal, then use **Reload Git environment**. Git uses your existing agent and credential helpers. |
| No messages appear | Select a local OpenCode chat and check the optional companion installation. Other agents still work without history. |
| A server is missing | Run `herdr-run status`. Stopped services disappear from the panel. Use `herdr-run logs NAME` to investigate failed starts. |

## Contribute

[GitLab](https://gitlab.com/gl-demo-ultimate-oyaruchyk/personal-productivity/herdr-modern-layout)
is the development repository. Report issues and submit merge requests there.
GitHub is a distribution mirror. Include reproduction steps and test results.
See [shared UI sources](ui/README.md) and [component notices](NOTICE.md).

Run these checks from the repository root with Node.js 22.18+ and Python 3:

```sh
python3 -B scripts/sync-workbench-ui.py --check
node --test tests/*.test.mjs
python3 -B -m unittest discover -s tests
```

On macOS, `python3 -B tests/fresh_install.py` opens a separate Herdr window and
core in a temporary home. It checks installation, project switching, Git refresh,
a local HTTP service, worktrees, updates and removal. With OpenCode installed,
it also checks the companion using a blank standalone session.
