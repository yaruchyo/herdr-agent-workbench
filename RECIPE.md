# Agent Workbench

Build a dark, native macOS workspace where a developer can switch between
projects, edit and review files, and follow coding agents without losing terminal
sessions. Use Herdr's layout and mod APIs, the system Git client, Python helpers
and a small Swift bridge. OpenCode history is optional.

![Agent Workbench running the Atlas demo](preview.png)

## What you see

- In full screen, a 36 px bar holds window controls, draggable project tabs,
  Open/Reopen Project, and Settings. Windowed mode has a 30 px title/control row
  with a wide draggable center, a 4 px gap, and a separate 36 px project row.
- A 42 px left rail selects Project or Commit above the horizontal divider.
  The lower rail selects Git, Worktrees, or Terminal.
- Project has a file tree and tabbed editor with nested split groups. Place the
  search input, filter dropdown, Collapse All and **+** in that order. Give the
  two dropdowns the same selected styling, size them to their labels, and close
  them on a second click, outside press or Escape. Commit has
  a grouped changes tree, checkboxes, a resizable message field, and a diff view.
- Terminal tabs sit in a 36 px header above native Herdr terminals. Split panes
  have compact headers with split, zoom, and close controls.
- Git shows branches, a colored commit graph, and commit details in resizable
  columns. Worktrees lists physical checkouts, including the original project.
- The right rail toggles a resizable Agents panel. Rows are grouped by open
  project, with a small status indicator beside each agent.
- Agents sits above conversation history in a native resizable column, initially 3:2.
  Minimum heights are 120/140 px; history rows are 30 px with a truncated preview
  and right-aligned time on the same line. A 13 px bold conversation title and
  thin divider separate the header from the messages. Use **Your messages**
  when there is no conversation.
  The Services icon selects the other child of the same outer right-panel stack.
  Dragging that icon into the Agents panel docks Services in one of three hidden
  layout blocks (`services-top`, `services-middle`, `services-bottom`) around the
  joined Agents/messages pair and removes the icon; dragging the docked header
  moves it again or back onto the rail.
  Locally registered servers (`herdr-run register`) show state, branch and
  phase with Stop all. Inside each project, servers sit in foldable blocks per
  registered `--group` (count, Start/Restart/Stop for the whole group);
  ungrouped servers are plain rows; detected listeners come last. A ready
  server's name opens its URL; the chevron unfolds. Rows expand to checkout, port
  (opens it) with Copy (`http://localhost:PORT`), logins (masked passwords),
  Stop, Logs and Restart. Stopped servers leave the list. Selecting a worktree
  moves the running servers of its repositories there; others keep running.
  Drag the row or title to reorder servers inside a group, or whole groups and standalone servers
  within the project. Expanded contents travel with the item. Use the existing
  TabDrag/tabSlots/tabMotion and natural measured heights. Save order on release;
  Escape or an outside release cancels. Stopped servers retain their saved slots.
- The shipped Herdr status bar sits at the bottom.

The theme uses charcoal `canvas` (#24262a), dark content (#191a1c), muted labels,
and gray selected controls (#2c2e33). Selected tabs/tools have a subtle native
gradient. Panels use 10 px corners; controls use 13 px corners. Shared UI labels
use 12 px type. Center 28 px highlights in project tabs and 26 px highlights in
editor tabs, terminal tabs, chats and message rows, with 30 px click targets.
Keep chat and message selection flat. Terminal defaults are 12 px and weight 100.

Exact geometry lives in `ui/geometry.json`; semantic color roles are in `COLORS.md`.

## How it behaves

- Open Folder resolves a project's real directory and Git identity. Reopening
  reuses its sessions. Closing a project hides it and runs `herdr-run down` for
  that project's local registration. Keep agent and shell sessions. Merely
  switching projects must not stop their services.
- Startup resolves saved tab ownership and core labels before showing projects or
  agents. Only confirmed live agents on ready machines appear; closed-project
  agents/helpers and missing/ended sessions stay hidden. Unknown projects wait for
  identity discovery; known sessions are available before Git scans finish.
- Project and terminal tabs reorder by dragging, with native spring motion.
  Mirror the project order in Agents while dragging and restore it on cancel.
  The + next to terminals starts a shell in the opened project. **New Terminal
  Here** in Worktrees explicitly targets a checkout. Keep Project rooted at the
  opened folder and map each repository to its selected physical checkout.
  Use physical paths for editing, autosave, recovery and filesystem actions.
- Drag an agent row vertically within its project. The same `TabDrag` magnetic
  targets and shared `tabMotion` springs move the dragged row and its neighbors;
  a muted vertical line marks the destination. Release uses Navigation's existing
  move/save operation. Split-tab agents and background helpers move together.
  Shell-only tabs occupy no sidebar space. Both lists share the saved tab order.
- The editor retains open files, supports split groups and Markdown modes, and
  saves local edits automatically. External edit conflicts retain the buffer.
- Search names, folders and optionally file contents across selected checkouts,
  including collapsed folders. Render matching paths with their parents. Use
  the same full-color file icons in Project, search, tabs and Commit.
- **+** creates a file or folder inside a selected folder, beside a selected
  file or at the project root after a blank click. Right-click blank space for
  root actions. Reject name collisions, reveal the result and open new files.
- Shift-click selects a visible range, Cmd-click toggles rows and Cmd+A selects
  all visible rows. Join adjacent highlights. Preserve selection on right-click.
  Copy paths in tree order; copy or Trash physical descendants only once.
  Also support rename, paste and duplicate. Coordinate changes with open editors.
- Render local PDF pages and images in editor tabs with zoom, fit and reload.
  Use macOS PDFKit and ImageIO for temporary PNGs. Keep SVG source editable.
- Clicking a changed file browses its diff. Checkboxes and Space stage/unstage.
  Commit uses the staged index. Edit local working text on the right side of the
  split diff; leave the original and staged views read-only. Save independently
  of staging. Rollback confirms fully checked files and skips partial staging;
  Delete moves highlighted files to Trash. Keep block restore and undo separate.
  Refresh after external edits, commits and workspace changes. Reject stale scans.
- Branch context menus expose star, checkout, create, update, push, rename, and
  local deletion. Remote branches offer Delete Remote Branch, confirming each
  repository/remote/branch before deleting the captured tip on the server.
  Local branches and worktrees are retained. Worktree deletion has its own confirmation.
- Working agents show a spinner; blocked agents show that input is needed;
  completed agents show completion until viewed; idle/unknown states remain
  distinct. Status changes keep the project/terminal ordering stable.
- Agent clicks focus the existing terminal; background agents can open in peek.
  Closed projects are excluded from the workbench's Agents list.
- Follow the selected OpenCode session. List delivered user messages newest
  first. Click to jump by message ID when supported. Put **Load earlier messages**
  at the end and keep the reading position when adding older messages. Right-click
  to choose ❤️, ⭐, ✅, ❗ or search the emoji library. Store reactions locally by
  session and message ID. Float each badge beside the time without moving the
  next row. Clicking the badge removes it instead of navigating.
- Click the conversation title to rename it inline. Enter saves through the
  session API; Escape cancels. Hovering a chat status reveals a close button.
  Right-click an agent for **Continue later** / **Clear “Continue later”**,
  **Rename** and **Close**. A 13 px outline clock replaces the idle/completed status icon on
  marked rows; running and needs-input indicators take priority in the same slot.
  Opening a terminal or typing a draft retains the marker. Its next transition
  into working clears it, including while the list is collapsed or showing Services.
  Marking during a run waits for that run to end before the next working transition
  clears it. Markers persist across window restarts; agents continue executing.
- Keyboard bindings are scoped to `layout:agent-workbench`, `mod:workbench-git`,
  and `mod:workbench-files`. See `keys.json` for the exact mappings.

## Built from

`layouts/agent-workbench.json` is a root column: project bar, workspace shell,
and status bar. The shell contains the Project/Commit and lower dock stacks,
Agents panel, and right rail. Native tab content renders terminals.

| Mod | Responsibility |
| --- | --- |
| `workbench-nav` | Projects, terminal creation/selection, tool rails, window controls |
| `workbench-files` | File tree, editor, Markdown, local file actions |
| `workbench-git` | Changes, staging, commits, diffs, review comments |
| `workbench-branches` | Branch actions, history, graph, checkout helpers |
| `workbench-worktrees` | Physical checkout selection and removal |
| `workbench-pane` | Split-terminal headers |
| `workbench-agents` | Project-grouped agent list, message history, Services and right rail |

Navigation roles come from `props().role`: `projects`, `welcome`, `terminals`,
`review-rail`, `dock-rail`, `terminal-empty`, and `terminal-starting`. Agents uses
`panel`, `rail`, `services`, and `history`; pane headers receive the native pane identity.

The mods use Herdr's live spaces, panes, agents, terminals, theme, and shared
state. Actions use `run`, `exec`, and `hc`; state uses `setShared` and mod-local
storage. Common UI modules are generated into each mod by
`scripts/sync-workbench-ui.py`.

Right-click menus in Commit, Git branches, Worktrees, Project and Agents open at
the pointer through the shared `context-menu.js` factory (one popup per panel);
keyboard-opened menus use the panel's top-left inset.

Agents' `createAgentActions` factory owns follow-up markers and menu action
definitions; the panel renders every item through one builder. Markers
use `agent-workbench.agent-follow-ups`, keyed by full terminal address, via
`shared` / `setShared`. Each entry records `waitingForIdle` so a marker created
during a run survives that run. The rail feeds live terminal statuses into the
factory's `syncStatus`; unknown/missing statuses retain the marker. Legacy boolean
entries acquire their phase on the first known status. Explicit clearing or a new
working cycle removes an entry; unused entries for ended terminals are retained.
Close delegates to the existing terminal-close path.

History's view delegates to `createHistory` for request sequencing, pagination,
identity checks and navigation. `history-client.js` executes the bounded Python
socket client and watches only `~/.cache/herdr-history`. The TUI companion in
`integrations/opencode-history` observes OpenCode's reactive route and server
events, publishes a registration through `hc label`, and owns a private Unix
socket. Messages use the connected client's paginated API. Registration files
contain identities/revisions, never transcript text. Navigation is isolated in a
adapter that checks host capabilities and uses stable message IDs to select the Timeline row.
`install.sh --with-opencode-history` installs both halves. Native layout state
owns divider sizes; `agent-workbench.history-terminal` follows selection and
`agent-workbench.history-context` exposes counts/errors for diagnostics.

Git and Python helpers read repositories and perform explicit Git operations.
History scans run only with Git visible and do not queue duplicate periodic reads.
Shared repository state holds local refs; full remote/tag refs stay in the Git
panel. History revisions use Git stdin; graph requests use request-local IDs
mapped back to repository-qualified commits. Branch lists render 150 rows per page.
Commit change trees also render 150 rows per page while retaining the complete
file model for filtering, group staging and commits. Keyboard navigation and
Show Diff reveal the selected file's page; paging alone does not select or stage.
`file-actions.swift` builds the macOS file/clipboard/Trash helper. The standalone
Python graph engine needs no Java runtime. Markdown can load web images and open
links; Git fetch/push use the configured network remotes. Source attributions
are in `NOTICE.md` and the component notices.

Built-in dependencies are `workspace-status`, `menu`, icons from `pane` and
`workspace-chrome`, and Herdr's program icons. Install with `./install.sh`.

## Watch out

- This build was tested with Herdr 0.1.21 and hc 0.1.23 on macOS Apple Silicon. Read the installed
  guide and type declarations when adapting to another version.
- Shared imports must stay within each mod folder. Keep generated copies current.
- Asset paths and commands include mod names. Keep references consistent if a
  folder must be renamed for another installation.
- Native checks need `checking()` guards before helpers and writes. Exercise
  populated panels too; initial render checks cannot cover every interaction.
- Use `"16px"` for a 16 px line height; a bare numeric value is a multiplier.
- Node-level terminal appearance is ignored in the tested version; root-level
  terminal defaults matter. The theme picker can override the bundled theme.
- Remote editor files are read-only. Editable text is limited to 1 MiB.
- The inherited unified-diff renderer has bounded file/row counts and a
  10,000-entry native virtual-list ceiling. See `mods/workbench-git/main.js`.
- Session state and local backups are managed by the installed app. Historical
  fixture paths in component notes are not part of this distribution.

## Done when

- `python3 -B scripts/sync-workbench-ui.py --check` passes.
- `./install.sh` builds the helper and all seven `herdr-app check` calls pass.
- Herdr can select this layout and reports no runtime errors.
- Reopening a project reuses its agent and shell sessions; its managed services stay stopped.
- Project/Commit, Git/Worktrees/Terminal, and Agents switch and resize correctly.
- File editing, Markdown, and tab dragging work in a disposable project.
- A disposable Git repository supports staging, commit, diff browsing, branch
  history, and worktree selection.
- Theme changes retain readable labels, selections, Git colors, and agent states.
- `python3 -B tests/fresh_install.py` passes on macOS with a temporary app home and core.
