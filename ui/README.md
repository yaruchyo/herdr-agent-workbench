# Shared workbench geometry and panels

`geometry.json` is the canonical geometry configuration for all seven custom
workbench mods and the personal layout. Generated `geometry.js` modules export
`RADIUS`, `TABS`, `CHROME` and `WORKSPACE` (`FILE_TABS` remains an alias of `TABS`
for existing consumers; it has no independent configuration):

| Token | Radius | Use |
| --- | ---: | --- |
| `RADIUS.panel` | 10 px | Panels, headers, tab bars, menus, tool rails, content frames |
| `RADIUS.control` | 13 px | Tabs, buttons, inputs, row highlights, drag labels, badges |
| `RADIUS.checkbox` | 3 px | Small square checkboxes, kept distinct from radio buttons |
| `RADIUS.detail` | 2 px | Thin progress/patch marks and inline word highlights |
| `RADIUS.circle` | Fully round | Radio indicators, status dots and Git graph nodes |

The first two are the standard visible UI sizes. The remaining tokens describe
small semantic shapes, not alternative panel/tab radii. Do not inline numeric
`.rounded(...)` values in mods. Use the matching token, including `_t`/`_b` for
joined card edges. Pixel dimensions, icon sizes and hit targets are independent.

`panel.js` is the canonical implementation used by Project/editor and Commit/diff.
It is independent of files, tabs, Markdown modes and Git state.

| Component | Contract |
| --- | --- |
| `panelShell(id, theme)` | Always present, `background`, 10 px corners, 4 px inner inset and 4 px child spacing |
| `panelHeader(id, theme)` | Optional, 34 px high, `background`, 10 px rounded/clipped corners |
| `panelBody(id, theme)` | Fills available space, `background`, 10 px rounded/clipped content |

The shell owns the complete dark silhouette. Headers and renderers are inset
children and cannot cover its upper corners. Do not add clipping to the shell:
anchored context menus must paint outside it. Clip header/body contents instead.
All colors come from the current `theme()`; see `../COLORS.md`.

## Panel regions

The workbench canvas is charcoal (`#24262a`) and panels
are darker (`#191a1c`). These are semantic `canvas` and `background` roles,
not hard-coded colors in components. Selected tabs/tools keep neutral gray.

The outer 2 px inset exposes each rounded panel against the canvas. Paired
3 px split gutters give Files/editor, Commit/diff and Git columns 6 px separation.
Layout-owned horizontal/Agents dividers use `chrome.regionDivider` (2 px), plus
the adjacent outer insets. Their resting color is canvas and hover/drag is muted.
Headers stay dark and are part of their panel, not separate gray bars. An empty
editor, diff or Agents list still has the same bounded panel surface.

The right-side `agents-view` column splits `agents-list-view` and
`agent-history-view` with this same native region divider. Its initial weights
are 3:2 and native layout clicks retain the user's sizing. Canonical chrome
tokens `agentsMinHeight` (120), `historyMinHeight` (140) and `historyRowHeight`
(30) own its minimums and virtual-row extent. The same column holds three hidden
Services blocks (above, between, below; `servicesMinHeight` 120). The saved
`agent-workbench.services-placement` shows one of them or keeps the rail page;
`services-placement.js` turns it into layout show/hide/select commands. Moving
Services reuses the agent-row motion: the rail owns the drag (`BlockDrag` around
`TabDrag`), each block publishes its box and top rows once, and the rail draws
them as `tabMotion` cards (height spring via `resize`) in a Popup layer over the
column. On release the cards settle, the layout switches with matching weights,
then the layer goes away. Services shares the outer sidebar
stack's width while retaining the Agents split's sizing.

Inside Services, `services-sort.js` reuses the same `TabDrag` and `tabMotion`
directly on real rows and groups. Nested strips use logical natural heights
reported by `on_size_change`, including expanded details. Row/title presses use
the same threshold and post-drag click suppression as Agents; buttons stop their
own press from starting a drag. `services-order.js` saves project/group orders
in `agent-workbench.services-order`; invisible stopped entries keep their slots.
Only one scoped list moves at a time. The viewport supplies scroll-adjusted
coordinates, release and Escape; stable native IDs retain the settling motion.
Group headers and managed server rows share `servicesRowHeight` (30),
`servicesRowPaddingX` (6), `servicesRowGap` (6) and `servicesChevronSize` (12).
Top-level chevrons and titles align; group members retain their 8 px indentation.

The history header shows the conversation title or **Your messages** when no
conversation is selected. The existing companion folder watch
refreshes it automatically; failed reads/watches retry after four seconds while
the panel is open. Agent-row drops send captured tab IDs/order to Navigation's
`moveTerminal` / `saveTerminalOrder`, so terminal tabs and Agents share `tab-order`.
Drops stay within a project, move split-tab agents together, and commit on release.
The sync script distributes Navigation's `TabDrag` and canonical `ui/tab-motion.js`
to both consumers. Agents uses `axis: 'vertical'` with visible tab-block heights
(including split agents/helpers), not tool-rail metrics. The same magnetic target
algorithm and native follow/settle springs drive both orientations. Stable row IDs
stay mounted through drag, queued save, cancel and release. A muted vertical line
marks the landing slot. Scroll offsets and per-project bounds are independent of
the moving rows; shell-only tabs do not create phantom slots.

Startup uses `machines().layout` for layout readiness and positive terminal liveness
separately. Core `herdr.tab` labels are qualified by machine before ownership lookup.
Agents defers tab-bound rows until their tab and project resolve; closed projects
are filtered before rendering headings. Navigation preserves saved ownership while
Git discovery refines metadata, retains unavailable-machine tabs, and rechecks live
tabs before publishing async results. Focus sync is coalesced by structural state;
repeated native redraws do not queue reconciliation or duplicate layout commands.

The outer header paints the same dark background as its panel. Nested file-tab scroll strips
and inactive tabs are transparent; active controls use dark frosted `selected` gray and inactive hover uses
the subtler `hover` gray, with rounded 13 px fills. This prevents a square inner surface from concealing a header's corners,
including at either scroll edge and with Markdown controls visible. Keep popup
rendering native so menus can still extend beyond clipped header content.

## Usage

```js
import { panelShell, panelHeader, panelBody } from './panel.js';

return panelShell('preview', t)
  .when(hasContent, panel => panel.child(panelHeader('preview-header', t).child(controls)))
  .child(panelBody('preview-body', t).child(renderer));
```

## Shared workspace columns and file-tab spacing

The outer upper/lower divider can reduce `review-area` to `REVIEW_MIN_HEIGHT`:
twice the workspace outer inset + twice the panel inset + the 34 px header +
panel gap (48 px currently). `scripts/sync-workbench-ui.py` derives the layout
minimum. `compactReview(height)` activates below that minimum plus 48 px of body
space. Project and Commit temporarily draw headers only; their retained editors,
commit draft, preferred message height and split layout are preserved. Compact
Project shows the active group's tabs; expanded mode restores every group.
Commit additionally hides its message/footer when the minimum field + actions +
tree cannot fit, rather than letting fixed-height controls overflow the terminal.

Project and Commit both render `workspaceFrame(id, theme)` and
`workspaceColumns(leftContent, rightContent)`. The shared component owns the
outer inset, divider, initial size, limits and gutters. Mode-specific code supplies
only its tree/controls and editor/diff. Do not reintroduce per-mode splitters or
per-project widths. Editor split groups stay inside the right content slot.

`geometry.json.workspace` defines:

- `initialLeft`: 290 logical px; allowed range `minLeft: 240` to `maxLeft: 600`.
- `minPreview`: 100 logical px.
- `gutter`: 3 px on each side of the divider; `outerInset`: 2 px around the area.

The user's width is stored once as `{left, revision}` under
`agent-workbench.review-column-width`, using `setShared`. It applies across modes,
projects, worktrees and restarts. A resize updates it on release. Both modes use
the same native splitter identity for a revision. A new revision is necessary
because native `.size()` is initial-only: a hidden retained mode, or returning
to a formerly used width, must not restore its obsolete native cached dimensions.
Old numeric state is accepted on read. The obsolete mode-specific splitter IDs
are not used. Existing separate native sizes start at the shared default until
the user drags the new shared divider.

`geometry.json.tabs` defines `height: 30`, `inset: 2`, `gap: 2`. Header height
is derived as height + twice the inset (34 px). The file header applies the 2 px
horizontal inset outside the scroll viewport; vertical centering supplies the
same 2 px above and below. Thus the first file tab is inset equally at left/top/
bottom, and overflow never scrolls away the outer margin. Drag coordinates are
relative to the inset viewport; insertion, preview height and edge scrolling use
the shared tab dimensions.

## File and terminal tabs

`ui/tabs.js` is the shared renderer for file and terminal tabs. Callers attach
their own select/close/drag handlers; the component owns typography, dimensions,
label/icon slots, close hit targets, colors and scrolling presentation.

- Common dimensions: 30 px tab in a 34 px bar, 2 px bar inset/gap, 8 px horizontal
  tab padding, 5 px content gap, 70–260 px width range. `selectionBubble` centers
  a 28 px highlight for project tabs and a 26 px highlight for file and terminal
  tabs and agent and message rows. All use a 30 px hit target.
  Pass `selectionBubble(id, theme, selected, overrides)` only the differences
  from `geometry.json` defaults, e.g. `{height: 28}` or `{glass: false}`.
  `height` sets the highlight, while `hitHeight` controls the row and drag area.
- Common type: 12 px, weight 400, 16 px line height, passed to Herdr as `"16px"`.
  A bare numeric `line_height(16)` is a 16× multiplier and clips the title; always use an explicit length.
  Empty `tabs.fontFamily` follows
  the current Settings UI font, falling back to Geist; a configured family overrides
  it for both tab types. Terminal text font settings do not change tab typography.
- File tabs use a 16 px leading file icon. Terminal tabs have no leading icon or reserved icon gap.
  Terminal attention/status stays in its trailing slot. Close targets are 18 px
  with a 14 px glyph. File pins remain a document-specific trailing item.
- Both strips scroll horizontally without a visible scrollbar and paint no square
  background over the parent bar. Project tabs retain their equal-width centered
  top-row presentation; their domain behavior is separate from document tabs.

`geometry.json.chrome` controls `railWidth: 42`, `railGap: 2`, `dockGap: 2`, `regionDivider: 2`, and
`panelInset: 4`. `workspace.outerInset` (2 px) applies equally to Project/Commit,
the terminal container and the Agents panel. `chrome.terminalHeaderHeight: 36`
defines the entire header region from the dark panel's top to the terminal
viewport. The wrapper vertically centers the shared 34 px tab bar using
`justify_center()`, with 4 px side padding and no vertical padding. The bar's
30 px buttons have a base 3 px top/bottom clearance. Shared
`chrome.terminalTabOffsetY: 1.5` then shifts the entire row downward within that
allocation, including the +, split and hide controls. Relative positioning keeps
the header height and terminal viewport fixed. This balances the measured native
output inset in the 100% zoom reference frame; row rounding may vary on resize.
Header height must fit the shared bar.
This replaces `terminalOutputGap` / `terminalContentGap`; there are no independent
top/bottom spacing budgets. The surface gap is zero and terminal container padding
is `[0, workspace.gutter]`, keeping the viewport directly below the header.

`chrome.terminalPaddingX: 10` and `terminalPaddingY: 2` generate root-level
`terminal_padding: [10,2]` in **horizontal, vertical** order. Herdr 0.1.18 ignores
node-level terminal appearance, so the root value is essential. Native terminal
rendering centers unused row-height pixels vertically, adding variable space
before the first row; application-rendered margins can add more. Header centering
is relative to the terminal viewport, not the first painted text row.

Lower rail alignment includes the 2 px outer inset, 36 px header panel and zero
surface gap (38 px), keeping its selected background aligned with the terminal
box. Inside this outer inset, `terminal-surface` paints one
continuous rounded dark background beneath the tabs, their gap and the terminal
stack. Empty/starting states occupy that same surface. The outer `terminals`
wrapper paints canvas only in its gutter; do not split the header and body into
two separately colored panels. `railPadding()` reads the inner surface's gap.

The header uses layout ID `projects`, Navigation's `projects` role and
`window_drag: true`. Full screen has one 36 px row: custom window controls,
project tabs, an 18 px drag handle, Open/Reopen Project (+) and Settings.
Windowed mode has a 30 px title row with native controls, a wide draggable center
and the same actions, then a 4 px gap and a 36 px project row. The lower row has
46 px side insets, derived from rail width + rail gap + workspace outer inset.
Tab/control presses and the lower windowed row stop window dragging. The same
Navigation instance renders both arrangements; its existing deferred view sync
resizes the header to 36/70 px from `window().fullscreen`, including on startup.
Maximized windows still use two rows. A mode change cancels tab dragging and
dismisses the project menu before its anchor moves.

Compact window chrome is configured here: `titlebarHeight: 36`,
`windowedTitlebarHeight: 30`, `headerRowGap: 4`,
`projectTabHeight: 30`, `projectRowInset: 3`, and `projectTabGap: 6`. The project
bar must fit tab height plus twice its inset (36 px). Project drag
previews receive the same configured height, so they stay centered at any zoom.
The sync script centers native macOS traffic lights on the windowed title row
(currently `[16,12]`); windowed buttons keep their native appearance.
`window-controls.js` draws full-screen controls with theme ANSI red/yellow/green,
14 px circles inside 22 px hit targets, left inset 8 px. The green control uses
the native full-screen toggle. Yellow waits for native full-screen exit before
minimizing, with one bounded transition timer. The full-screen controls do not
depend on pointer hover. `windowControlsWidth`, `windowControlsInset`,
`windowControlHitSize`, `windowControlSize`, `titlebarDragWidth` and
`titlebarRightInset` are shared chrome geometry tokens.
At the default 4 px window padding and 38 px icon backgrounds, the compact rails
give a 6 px window-edge-to-icon margin and 6 px icon-to-content margin on both sides.

- Empty editor groups have no header or instructional text. Their body fills
  the same dark panel and keeps the file-drop and right-click Reopen actions.
- Code, Markdown source/preview/both, loading, errors, and split groups all use
  the same shell. Group focus, document/save state and tabs remain the caller's.
- Commit has a header when a file is selected; its unselected preview is the
  same empty shell. Diff rendering/selection remains inside `panelBody`.
- Project and Commit trees also use the shell/header builders so their top edges
  and header heights match the adjacent editor/preview.
- Keep layout-owned outer gutters (currently 2 px) outside the shell. They expose
  its rounded corners and retain tool-rail alignment.

## Distributing updates

`git-exec.js` wraps network Git execution with cached, machine-specific SSH-agent
discovery through `workbench-branches/git_environment.py`. Only the agent socket
is kept in module memory. Shared `git-environment-revisions` contains invalidation
counters so Reload reaches all generated consumers. Direct Git and workspace
Update/Push helpers use the same adapter; local scans and graph work keep `exec`.
`python-helper.js` accepts an optional executor for those workspace operations.
Commit and Push retains captured-checkout/index validation and delegates push
policy to Git. A single pre-commit dialog collects destination choices only for
repositories with multiple remotes; Git default passes no remote or refspec.

Three small shared mechanisms use the same generated-copy distribution:
`git-operation.js` owns busy-token publication/release (callers retain admission
checks), `python-helper.js` handles execution/result decoding (callers retain
source loading, flags, targets and timeouts), and `tasks.js` bounds concurrent
reads (callers retain error handling and stale-result checks). These modules do
not retain a view's `cx` or own timers. Edit their canonical `ui/` sources.

Repository inventory contains only local refs needed by workspace selection.
Navigation compacts legacy caches; Branches keeps full refs in its own scan state.
Workspace location reads one inventory snapshot per call; Files reuses its
location through each synchronous render/refresh, with fresh async stale checks.
Git scan diagnostics retain `branches-context`, now with the captured project and
`loading` / `graph` / `ready` / `error` phase. Branch search/tree preparation yields
between batches in a task, and the native renderer constructs only one 150-row
page. Branch ordering is deterministic string order; full names remain searchable.
Commit's separate change tree also renders 150 rows at a time, derived from its
existing global `treeCursor`. `pageTree` changes only that cursor and tree scroll;
the full file model and group paths remain authoritative for staging/commit.

`context-menu.js` places right-click menus for Commit, Git branches, Worktrees,
Project and Agents. A row's secondary press calls `open(event)` without stopping
propagation; the panel root (`relative()`) calls `position(event, cx)` and renders
one `layer(id, content)`. Coordinates come from the root's local position divided
by app zoom; native Popup fits the menu inside the window. `open()` without an
event (keyboard/command) uses the panel's outer inset. Owners keep menu content,
captured targets, validation and dismissal; pass `null` content to hide it.

`ui/selection.js` owns the shared frosted navigation finish. Call
`frostedSelection(element, theme, height)` before adding foreground children, and only
for selected navigation controls. It adds absolute, rounded/clipped decorative
native paint: a subtle vertical gradient, low-opacity edge and top highlight.
Pass the control's logical height (default 30 px). The gradient consists of
fixed-radius curved caps and an expanding center, each using the same full-height
gradient. Radius is clamped to half the height. This handles dynamic widths and
zoom without size callbacks. Rounded parents do not clip native `paint_path`
geometry to their curves, so the paths themselves must leave the corners empty.
It adds no border to the control itself, so labels, hit areas, tab widths and
drag geometry retain their original dimensions. Decorative children have no
pointer/focus handlers. Their base, gradient and edge colors derive from theme
tokens, so switching themes does not leave a hard-coded dark effect.

Use plain `selected` fills for file trees, commit lists and agent rows. Avoid
stacking the effect on a parent bar and its tabs. This implements a quiet
Liquid Glass-inspired finish, not native adaptive refraction or background blur.

Herdr's JavaScript loader confines imports to a mod's own directory. Therefore
all seven workbench mods receive generated `geometry.js` copies, Files/Git/Worktrees receive
`panel.js`, and Files/Navigation receive `tabs.js`, not cross-mod imports.
Files, Navigation, Agents, Git and Branches receive generated `selection.js` copies.

```sh
python3 scripts/sync-workbench-ui.py          # distribute canonical changes
python3 scripts/sync-workbench-ui.py --check  # check consistency without writes
herdr-app check mods/workbench-files
herdr-app check mods/workbench-git
```

Edit `ui/geometry.json`, `ui/panel.js`, `ui/tabs.js` or `ui/selection.js`, never generated JS copies.
Git, Branches and Worktrees also receive `ui/repositories.js` and `ui/repository-model.js`
through this script. These own repository visibility; inventory is shown only
inside the shared Filter popup. Its scroll viewport has a definite height and
an ID-paired always-visible native scrollbar.
Git, Branches, Navigation, Files and Worktrees receive `ui/workspace-model.js` and
`ui/workspaces.js`: physical checkout grouping, branch-workspace mapping and shared
selection/registration. Commit shows combined dirty files; Git shows branches and
history. Worktrees lists Project checkout and actual linked checkout sets with
path-stable IDs, branch labels and dirty counts. Selection controls Commit, Project
and new-terminal cwd without moving edits. `workspaceLocation()` resolves the
current selected directory; missing saved paths cannot redirect to another checkout.
The panel adapts the shipped Worktree dialog's list pattern and reuses Git's existing
worktree/status reader through the history-free `worktrees` action. Its Filter and
Git client are generated from Branches. It has a dedicated dock child, hover-only
rows and active dot; dock dimensions use existing native layout persistence.
Right-click Worktrees → Delete Worktree opens a captured whole-set confirmation;
primary checkouts are disabled. The Python helper verifies paths/dirty state and
running processes before Git removal, preserving branches. `ui/worktree-editors.js`
is generated into Files/Worktrees and reuses the editor's existing file-operation
lifecycle so autosave cannot resurrect deleted files. Only successful paths are
removed from shared mappings; deleting an active member selects Project checkout.
Edit canonical files, not generated copies.
Current Git navigation uses unified Local/Remote branches with click-to-head
navigation in the full graph. Right-click/two-finger click opens the branch menu
(Star/Unstar, Checkout, New Branch From, Update, Push, Rename, Delete Branch);
double-click browses. Stars persist per project and local/remote name through
`agent-workbench.branch-stars`. Starred full-name rows appear once above folders
with a star icon; no branch is automatically starred. Delete Branch confirms
included repositories and uses non-force `git branch -d`, refusing checked-out
or unmerged branches. Rename/deletion update stars and mappings for successful
repositories; partial failures remain visible. Worktree deletion is independent.
Only repository visibility is filtered; graph toolbar filters and permanent action
strips are removed. The three resizable columns use bounded/clipped content and
canonical gutters. Git saves branch/details widths after divider drags in shared
`agent-workbench.git-column-widths`; the graph fills remaining space. Saved widths
apply across projects and reopen/restart. Smaller viewports fit the columns without
overwriting the preference; revision/viewport splitter IDs avoid stale native sizes.
`history-diff.js` in Branches
is generated from `mods/workbench-git/diff.js`, reusing the existing diff parsers.
The independent `workbench-branches/graph_layout.py` computes the native drawing
protocol with Python's standard library; no Java or JetBrains graph runtime is
required. `git-client.js` selects this helper for layout, `git_data.py` for Git reads.
See `GRAPH-LAYOUT.md` for frozen parity coverage and explicit synthetic differences,
and `GRAPH-NOTICE.txt` for compatibility-rule provenance. The old runtime and its
migration utilities/backups were deleted. Frozen comparison data and current tests
remain under `data/workbench-independent-graph-20261202/`.
The sync command writes changed copies and synchronizes geometry-owned properties
in `layouts/agent-workbench.json`: radii, rail widths/gaps, project-row side insets
and height, title-row height/traffic-light centering, terminal outer padding,
header-panel height, dock gap and region dividers. Other layout fields and
formatting are retained. `--check` verifies generated JS and layout geometry without writes.
Add new consumers to its explicit list. Native-check fixtures must copy
`geometry.js` and, when used, `panel.js`/`tabs.js`/`selection.js` alongside the consumer's other modules.

Regression/native fixtures for this integration are under
`data/workbench-panel-shell-20261201-142414/`. They cover last-tab close, empty
right-click/reopen, tree drops into the formerly occupied header, source/Markdown
and mirrored groups, loading/conflicts, and actual Commit preview rendering.

Shared-column/inset verification: `data/workbench-shared-columns-20261201-144233/`.
`workspace.test.mjs` covers cross-mode resize, restart restoration, stale caches,
input validation and inset-aware drag coordinates. `live-results.json` records
actual native layout measurements while changing shared widths and swapping
Project/Commit content in a memory-only fixture (420 → 350 → 420 px).

Unified tab/rail/top-row checks: `data/workbench-unified-tabs-20261201-145333/`.
`tabs-layout.test.mjs` compares actual file/terminal rendering properties and
checks layout alignment, shared type and inset derivation alongside the existing
gesture, menu, project-switch and terminal-creation suites.
