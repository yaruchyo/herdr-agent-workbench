# Workbench color contract

Palette source: `themes/workbench-jetbrains-dark.json`. Components read current
values through `theme()`; layout JSON uses those same color names. Settings and
the theme picker keep their normal precedence. No palette hex values belong in
workbench JavaScript or the layout. Other themes supply the same semantic roles.

## Shared roles

| Role | Theme token(s) | Dark palette | Used for |
| --- | --- | --- | --- |
| Frame / space between panels | `canvas` | `#24262a` | Window frame, title/project rows, tool rails, outer insets and split gutters |
| Toolbar | `chrome` | `#191a1c` | Panel/pane headers and toolbars |
| Content / tab strips | `background` | `#191a1c` | Editor/terminal/tree bodies and file/terminal tab bars |
| Raised surface / drag preview | `surface` | `#212326` | Cards and moving drag label |
| Popup | `popover` | `#26282c` | Context menus and dialogs |
| Hover / drop fill | `hover` | `#26282c` | Inactive control hover, drag placeholders and split destinations |
| UI selection | `selected` | `#2c2e33` | Dark frosted navigation base; plain tree/list/history/menu selection |
| Boundary | `border` | `#33353b` | Resting dividers, cards, popup borders |
| Input boundary | `input` | `#40434a` | Unfocused input and unchecked control borders |
| Focus / drag outline | `muted` | `#9fa2a8` | Focused input/pane, active layout divider, drag outline |
| Primary label / active icon | `foreground` | `#d1d3d9` | Text, selected tool icons, checked checkbox/radio fill |
| Secondary label / inactive icon | `muted` | `#9fa2a8` | Ordinary toolbar icons and secondary labels |
| Disabled / tertiary | `dim` | `#73767c` | Disabled controls, hints and metadata |
| Text selection | `selection` | `#214283` | Native editor/terminal selection and copied diff lines |
| Link / action emphasis | `accent` | `#3871e1` | Links, action text, informational emphasis |
| Primary action | `solid`, `solid_foreground` | `#3871e1`, `#ffffff` | Commit, confirm and other primary buttons |
| Status | `working`, `blocked`, `done`, `idle` | Theme-defined | Agent/runtime state |
| Git/code meaning | `ansi0`–`ansi15` | Theme-defined | Added/deleted/modified/conflicted files, graph lanes, syntax |
| Full-screen window controls | `ansi9`, `ansi11`, `ansi10` | Theme-defined | Close, minimize, exit full screen; hover glyph uses `background` |

## Interaction rules

- Commit file statuses use `ansi5` for unversioned, `ansi2` for added, `ansi4`
  for modified, `ansi1` for deleted and `ansi3` for conflicted files. This remains
  visible when Group By → Status combines tracked and unversioned files.
- Split-diff contents use `ansi2` for inserted, `muted` (gray) for deleted and
  `ansi4` for modified ranges. Continuous block fills are 18% opacity (13% for
  modified), connector fills 18%, and exact inline spans 38%. Mixed blocks may
  emphasize unmatched added/deleted lines with an additional 16% wash. These
  backgrounds are rectangular and continuous. Native text selection paints over
  them using `selection`; the source text paints last. Restore arrows use the
  normal background/foreground and hover colors, centered in their connector.
- Selected navigation uses **selected + foreground**, including while hovered.
  Inactive controls use their surrounding frame/toolbar fill and **hover** on hover.
- Canonical `ui/selection.js` adds a restrained native gradient and translucent
  edge to selected project/file/terminal tabs, rail buttons and mode controls.
  It blends `selected` 3.5% toward `foreground` at the top and 8% toward
  `background` at the bottom. The edge uses foreground at 8% opacity, with a
  15% top highlight. The gradient uses actual curved left/right caps plus a
  stretchable center, with the same radius as the control's base/edges. Native
  path paint does not inherit rounded clipping from a parent div: never replace
  the curved geometry with a full rectangular path behind a rounded border.
  Paint sits behind content without changing dimensions or intercepting input.
  This is a glass-inspired finish, not native macOS Liquid Glass or backdrop blur.
  Content/list selections use the same darker base as a flat fill, preserving
  the distinction between controls and content.
- Selected tree/list/menu rows use **selected** even while hovered. Unselected
  hovered rows use **hover**. Selection stays visually distinct from hover.
- All project, terminal, file and tool-icon drags use **surface** previews and
  **hover** destination fills with **muted** outlines. No accent/selection blue
  for rearranging UI. The full split-area overlay uses the same fill at 55% opacity.
- Checkboxes/radios use **foreground** for checked fill/outline and **background**
  for their glyph; unchecked boundaries use **input**. Primary buttons use **solid**.
- Use **selection** for selecting document text; **selected** means selecting a UI
  row. This distinction keeps Git diff copy selection consistent with the editor.
- Shared panel headers and tab bars use **background**; other toolbars use **chrome**, the same dark value in this theme. Body content uses **background**. `surface` is for
  raised content/cards and drag previews, not an alternative toolbar color.
- Major areas are dark rounded surfaces against the lighter **canvas**. Keep
  **canvas** out of panel interiors: headers and content belong to one area.
  Files/editor, Commit/diff, Git branches/history/details and Agents expose the
  same charcoal gutter. Terminal tabs and every terminal state share one dark
  `terminal-surface` inside their outer inset. Empty panels retain their silhouette.
- Project/editor and Commit/diff use the shared `ui/panel.js` shell: the outer
  dark rounded panel is independent of file/tab state. Optional dark headers sit
  inside its 4 px inset; an empty preview has no header. See `ui/README.md`
  for dimensions and the generated-copy sync command.
- Corner geometry is centralized in `ui/geometry.json`: 10 px panels/headers,
  13 px controls/tabs/highlights. Read `ui/README.md` for tiny semantic shapes and
  background ownership. Nested tab-scroll surfaces must not paint a square fill
  over the rounded header.
- Theme palette changes belong in the theme file. Behavioral role corrections
  belong at the component use site. Never globally replace `accent` with gray:
  actions, syntax, progress/status, and Git meaning legitimately use color.

## Scope and validation

Applied to the personal `agent-workbench` layout and `workbench-nav`,
`workbench-files`, `workbench-git`, `workbench-branches`, `workbench-pane`, and `workbench-agents`.
The shipped status bar reads the same theme. Shipped modules/layouts are app-owned.

Run `herdr-app check` on modified mods and inspect selected, hovered, dragged,
focused, disabled and popup states. Verify text selection, primary actions and
Git/status colors remain distinct. Run relevant existing interaction tests after
changing hover expressions or control builders. Keep helpers native/theme-based
so light/dark theme switching does not require a second palette in code.

Backup before this pass: `data/workbench-colors-20261201-140553/`.
