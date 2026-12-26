# Agent Workbench for Herdr

A Herdr workspace with project tabs, an editable file browser,
Git changes and history, worktrees, terminals, and a project-grouped Agents panel.

![Agent Workbench layout](layouts/agent-workbench.svg)

## Install

Tested with **Herdr 0.1.18 on macOS Apple Silicon**.

You need:

- [Herdr](https://herdr.dev/download/), opened at least once, with `herdr-app`
  and `hc` available in your terminal.
- Python 3.9+ and Git.
- Xcode Command Line Tools for the Swift file helper: `xcode-select --install`.

Download or clone this folder, open a terminal in it, and run:

```sh
./install.sh
herdr-app do layout.switch --name agent-workbench
```

The installer builds the helper, copies the workbench into Herdr's app home,
merges its shortcuts, and checks all seven mods. Run it again after changing or
updating the source. Existing conflicting shortcuts keep their current actions;
the installer prints which ones it kept.

The default destination is `~/.config/herdr-app`. `XDG_CONFIG_HOME` and
`HERDR_APP_HOME` are also supported. Installation updates the files named in this
package. Personal settings, open-project data, and editor recovery data stay in
Herdr's app home.

## Use it

- Open a project with the **+** in the top bar. Closing its project tab hides
  the project while its terminals keep running.
- Use **Project** or **Commit** on the upper left rail.
- Use **Git**, **Worktrees**, or **Terminal** on the lower left rail.
- Git history loads while the Git panel is visible. Large branch/search results
  use 150-row pages; Previous/Next and arrow-key navigation keep all rows reachable.
- Commit uses 150-row pages for large change trees too. Filtering, Shift-selection,
  folder checkboxes, staged counts and commits still use the full change set.
- Toggle the Agents panel with the chat-bubbles icon on the right.
- Drag agent rows vertically within a project: neighboring rows move aside with
  the terminal tabs' magnetic spring motion. Release to save the shared tab order.
  Split-tab agents and helpers move together. Right-click offers **Close**.
- Startup waits for live machine/session data before showing agent rows. Closed
  projects are filtered even before pane mapping arrives; unavailable machines
  keep their project metadata and show a connection notice.
- **Your messages** below Agents follows the selected OpenCode chat. Drag the
  horizontal divider up/down to allocate space; Herdr remembers the sizing.
  Each compact row shows the message on the left and its time on the right.
  Click anywhere on the row to jump to it, hover for its text, or load earlier messages.
- Drag the Services icon off the rail into the Agents panel to keep Services there:
  above Agents, between Agents and Your messages, or below the messages. The drag
  moves blocks exactly like agent rows and tabs: the Services block follows the
  pointer and Agents/messages glide apart to open its slot (the panel opens if
  needed). Its icon then leaves the rail; drag the section's header to
  another slot, or onto the rail, where the block shrinks back into the icon.
  Escape or a release elsewhere springs everything back. The position is saved
  (`agent-workbench.services-placement`); `workbench-agents.services-dock-top`,
  `-middle`, `-bottom` and `-rail` do the same from commands or keys.
  Agents and Your messages always stay together.
- Toggle the Services panel with the icon below it. It lists local processes
  listening on TCP ports whose working folder is inside an open project, its
  worktrees or nested repositories, grouped by project. Click a row or port to
  open `http://localhost:<port>` in Google Chrome (default browser fallback).
  Processes sharing one socket (a reload supervisor and its worker) show once.
  Ports 49152–65535 (system-assigned, used by agents and helpers) are hidden.
- Agents read `herdr-run --help` to inspect a project and register its existing
  servers. `herdr-run register --help` explains commands, health checks, login
  metadata and optional dependency validation/preparation. Registrations live
  locally outside the project; no application edits or Herdr recipe are required.
  A JSON import is optional and uses the same registration schema.
  Agents edit separate worktrees. Selecting a worktree switches only the running
  services whose Git repository it contains (nested registrations included);
  services of other repositories keep their current checkout and process, and a
  stopped stack stays stopped. The switch validates/prepares while the current
  stack stays available, then launches changed services together and checks HTTP
  health and process ownership. Re-selecting what already runs restarts nothing.
  Preparation receipts also stay outside the repository. An explicit check can
  adopt existing dependencies without reinstall; changed inputs run the recorded
  package-manager command. Shared live environments are never modified by preflight.
  A failed switch attempts recovery. Services shows actual checkout, port with
  Copy (`http://localhost:PORT`), credentials (masked), logs, and per-server
  Stop/Restart. Application startup costs remain application costs; this runner
  does not patch them away.
- Server groups: `herdr-run register NAME --update --group APP` puts the servers
  of one application (e.g. Cronvy's backend, apps catalog and frontend) into one
  foldable Services block with a running count and Start/Restart/Stop for all of
  them; `herdr-run up|down|restart|status --group APP` does the same from a
  terminal. `--update --group ""` decouples a server: it becomes a plain row,
  like any ungrouped server (single-server apps need no group). Changing a
  group restarts nothing. Services lists running, starting and failed servers
  only: a stopped server disappears until it starts again. A ready server's
  name opens its URL; the chevron unfolds its details.
- Reorder Services by dragging the existing title or row area. Servers move
  within their group; whole groups and standalone servers move within their
  project. Expanded details travel with the item. This uses the same magnetic
  targets and springs as agent rows and terminal tabs; Escape or an outside drop
  cancels. Order is saved across docking and restarts, including positions of
  temporarily stopped servers. A drag suppresses the click; ordinary clicks
  still open URLs or unfold details. This changes display order only.
- Agents follow one workflow from `herdr-run --help`: register each server once
  under the opened project (nested repositories included), with a shared
  `--group` for multi-server apps, `herdr-run up --group APP` (one server: `up NAME`),
  `herdr-run worktree create BRANCH --repo PATH`, `herdr-run switch BRANCH` /
  `switch main`. A command-line switch also selects the worktree in Herdr, so
  Worktrees, Project and Commit always match what the servers run.
- Feature worktrees: `herdr-run worktree create NAME [--repo PATH ...]` (or the
  Branches panel) creates branch NAME and its checkout together at
  `PROJECT/.worktrees/NAME/<repo path>`. Ignored local files of the primary
  checkout (`.env`, `.env.*`, `.venv`, `node_modules`, plus `--link PATH`) are
  symlinked into it, so a feature's servers read the primary configuration and
  packages installed from a feature land in the one shared environment. Replace
  a feature's `.env` symlink with a file to give it its own configuration.
  Worktrees made elsewhere (older ones, agents, plain `git worktree add`) get the
  same links when selected in Worktrees or started by herdr-run, or explicitly
  with `herdr-run worktree link [PATH]`; existing files are never replaced.
  `herdr-run worktree list` and `remove NAME [--discard]` complete the cycle;
  remove deletes the worktree and local branch, never the remote branch.
- Selecting a worktree changes what Project, Commit and previews show. The
  Project tree stays rooted at the opened project: folders of the selected
  feature's repositories show the feature's files, all others stay on primary,
  and `.worktrees/` is hidden. Each feature keeps its own editor tabs. New
  terminals start in the opened project; right-click a worktree for **New
  Terminal Here** to start an agent inside it.
- Drag the divider to resize the editor and terminal regions.

The Project editor saves local edits automatically. Markdown files support source,
preview, and split view. Remote files are read-only. In Commit, clicking a file
opens its diff; checkboxes stage changes. Commit uses the staged index.

### Git authentication and push destinations

Branch actions live in the Git panel. The checked-out branch has a green icon and
a bold name. Right-click a remote branch for **Delete Remote Branch…**; confirmation
lists its repository, remote and branch. A changed remote tip is refused, and local
branches/worktrees are retained. The Push destination dialog lets you select a configured remote when
several exist. Commit and Push uses ordinary `git push`; only repositories with
multiple remotes get a destination choice before committing. Its **Git default**
option preserves Git's configured remote, refspecs and push policy; choosing a
remote passes only that remote to Git. The workbench does not add `-u` or a forced
same-name refspec to Commit and Push. A failed push keeps the local commit.

Network Git actions use native Git/SSH and your existing SSH configuration and
credential helpers. A working inherited SSH agent is reused. Otherwise, the
workbench reads `SSH_AUTH_SOCK` from your login/interactive shell in the background,
with a timeout, and caches it in memory per panel and execution machine. Supported
shells are sh, bash, zsh, dash, ksh and fish. Shell startup scripts run as your user
and should reuse an agent rather than starting a new one on each shell launch.
`HERDR_ENVIRONMENT_READER=1` identifies these background shell reads.

Use **Reload Git environment** in the Git error bar after
changing your agent, then retry the operation. An authentication failure also
invalidates that panel's cache for the next attempt. Git writes are never retried
automatically. Keys/passphrases remain with SSH or your password manager; the
workbench does not store them or provide its own passphrase prompt. If unlocking
requires a terminal, unlock your key through your normal agent setup first.
Remote projects resolve their environment on the remote machine. The installation
is tested on macOS; this does not add Windows installation support.

| Shortcut | Action |
| --- | --- |
| F2 / Shift-F2 in a terminal | Pass through to the program; OpenCode cycles recent models forward / backward |
| Cmd-T | New terminal in the opened project |
| Ctrl-Tab / Ctrl-Shift-Tab | Next / previous terminal; file tab when the editor has focus |
| Cmd-1…9 | Select project terminal |
| Ctrl-1…5 | Select project |
| Cmd-Option-] / [ | Next / previous project |
| Cmd-Shift-G | Open Commit |
| Option-F12 | Show Terminal |
| Cmd-Shift-V in the editor | Cycle Markdown display mode |

See [keys.json](keys.json) for the complete shortcut snippet. Herdr's theme picker
can override the bundled dark theme.

### OpenCode message history

Install the local OpenCode V2 companion with:

```sh
./install.sh --with-opencode-history
```

This copies the companion to `<Herdr home>/integrations/opencode-history` and
adds its path to your global `opencode/cli.json` plugins array. Existing settings
are retained; the first change saves `cli.json.before-workbench-history` beside
the configuration. OpenCode reloads the plugin while running. Use this flag
again when updating the companion; a plain installation updates only the mods.

The integration supports local Herdr terminals. History uses the TUI's own
authenticated OpenCode client. Message jumping uses OpenCode's Timeline and
checks the available plugin APIs and commands rather than a fixed version.
History remains readable without navigation. Close any OpenCode dialog before
clicking a history entry.

Click the conversation title above your messages or right-click an Agents row
and choose **Rename**. Press Enter to save or Escape to cancel.

Right-click a row in **Your messages** to mark it with ❤️, ⭐, ✅ or ❗. Use ⊕
to search or browse all emoji. Click the attached emoji to remove it.
Herdr stores reactions locally by session and message ID. The offline picker uses
fully qualified emoji and components from [Unicode Emoji 17.0](https://www.unicode.org/Public/17.0.0/emoji/emoji-test.txt)
([Unicode license](mods/workbench-agents/LICENSE-UNICODE.txt)).

The bridge binds each terminal to its current chat, including session changes
inside OpenCode. Live events refresh delivered user messages; pending prompts
appear after delivery. Pages contain up to 50 user messages. The list follows
new messages when already at its bottom and retains the reading position while
browsing. Reverted history is refreshed authoritatively. An unavailable agent
or disconnected companion shows a message and retries automatically while the
panel is open. The compact header shows only **Your messages**; history updates
through the companion's existing event watch.

Runtime registration metadata and local sockets live in `~/.cache/herdr-history`;
transcripts are fetched on demand and are not saved in Herdr shared state. The
plugin publishes a `workbench.history` terminal label through `hc`. Disabling
the companion removes its sockets and registration; a stale label alone cannot
make a connection. Remove the companion's entry from `cli.json` to disable it.

## Change the UI and contribute

**Edit this folder, then run `./install.sh`.** Herdr loads the installed copy.
Keep source changes here so they can be shared in a pull request.

| Change | Source |
| --- | --- |
| Colors | `themes/workbench-jetbrains-dark.json`; rules in `COLORS.md` |
| Spacing, corners, tab dimensions | `ui/geometry.json` |
| Shared panels, tabs, selected-control styling | `ui/panel.js`, `ui/tabs.js`, `ui/selection.js` |
| Window structure | `layouts/agent-workbench.json` |
| Panel behavior | The corresponding `mods/workbench-*/` folder |

`install.sh` runs `scripts/sync-workbench-ui.py` first. Files marked `GENERATED`
come from shared sources; edit those sources instead. Herdr requires each mod's
imports to stay within its own folder, so generated copies are included here.

To check generated files without installing:

```sh
python3 -B scripts/sync-workbench-ui.py --check
```

Before submitting a change, install it, exercise the affected panel, and check
`herdr-app status` for errors. Include the Herdr version and a screenshot for a
visual change. Update [RECIPE.md](RECIPE.md) when behavior changes.

Older component notes mention dated `data/` fixtures from the original development
machine. Those are historical verification records, not dependencies of this folder.

Portable behavior checks use Node.js 22.18+ and Python's built-in test runners:
`node --test tests/*.test.mjs` and `python3 -B -m unittest discover -s tests`.
Git tests use disposable repositories and an isolated home; they do not use your remotes.
With Herdr installed, `python3 -B tests/native_check.py` checks twelve populated
Commit states using memory-only targets. Its optional `--live <screenshot-folder>`
opens a temporary fixture overlay, captures those states, and removes the fixture.
`python3 -B tests/native_branches.py` checks populated first/middle/last pages of
a 35,000-branch tree using the native renderer.
`python3 -B tests/history-native.py` checks seven history descriptions, the
Agents states and thirteen Services states (groups folded/busy, copied port). The Node
history-view test separately invokes deferred rows to catch handler registration
errors that an initial native check cannot catch. Exercise real scrolling,
selection, message jumping and divider resizing in the app after installing.

Services follow one direction: `workbench-agents/main.js` handles the rail,
commands and rendering; `services.js` is the factory the view uses;
`services-discovery.js` reads `lsof` through an injected `exec` and opens URLs;
`services-model.js` holds the pure parsing, project-matching and worktree rules.

`herdr-run` (`herdr_run.py` → `herdr_services/`) owns preview stacks; the panel
only reads `herdr-run status --json` and calls `up`/`down`/`restart`.
`recipe.py` validates and atomically stores local registrations in
`~/.local/state/herdr-run/registrations/`, discovers projects through their
registered roots/Git common directories, and resolves a
worktree set; `stack.py` prepares, switches, restores and records state (one
private `0600` file per project in `~/.local/state/herdr-run/stacks/`, with a
 short state lock for every update and a long operation lock). Stop invalidates
 pending work, captured request generations reject stale selections, and
 switch/restart/recovery share one launch/health implementation. Status batches
 process inspection once for all services and checks HTTP health concurrently;
`system.py` is the only code touching `hc`, ports, HTTP and subprocesses;
`cli.py` is the command and its help. Services get only a toolchain `PATH`:
the one saved when `herdr-run` last ran from a terminal (Herdr's own is minimal),
without checkout-specific entries. `ui/workspaces.js:selectWorkspace` captures
the selected checkout set in `agent-workbench.preview-requests` and runs
`workbench-agents.follow-worktree`; the always-present rail passes each new
request to `herdr-run follow --generation ... --checkout GIT_COMMON_DIR=CHECKOUT`.
`follow` matches services to the selection by repository identity across all
registrations and keeps every other service on its current checkout.
`herdr-run switch` builds the same members from Git, then writes
`selection.json` and runs `workbench-nav.sync-selection`, which selects the
feature in Herdr. `previews.py` owns per-server start/stop and the per-service
`selected` checkout; `stack.py` performs the transitions.
`herdr_services/worktree.py` implements `herdr-run worktree` on top of the
Branches/Worktrees helpers (`create_workspace.py`, `delete_worktree.py`). Transition state
includes preparation, shutdown and readiness timings. `prepared/` holds local
receipts keyed by project/service/checkout and dependency inputs; no stamps are
written into project folders. A warm switch does not install packages.

Commit's message sizing, change-edit operations and review delivery live in
`commit-message.js`, `change-edits.js` and `review-comments.js`. They retain the
same view-owned state; `main.js` explicitly attaches their methods to `GitUi`.

## What the workbench runs

Mods use Herdr's native UI APIs, Git, Python helpers, and a locally compiled Swift
helper for Finder-style file operations. Git fetch/push use your configured remotes
and credentials. Review submission can send text to an agent through `hc`.
The Project editor previews local PDFs and images in tabs. Use ‹ and › to change
PDF pages, − and + to zoom, Fit to reset and ↻ to reload. Animated images show
their first frame. SVG tabs also offer source editing. The macOS helper renders
PDF pages and raster images into temporary PNGs in the Herdr app home.
The editor reads and saves local project files; its Markdown viewer can load web
images and open links. Worktree and branch actions operate on the selected project.

Herdr supplies the status bar, terminal context menu, pane icons, and program
icons. Your installed `AGENTS.md` and API declarations describe the supported APIs.

## Sources

See [NOTICE.md](NOTICE.md) for component origins and retained license notices.
Public licensing for the combined package is still to be decided.
