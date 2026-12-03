# File dragging and editor groups

- Drag a file tab along its header to reorder. A full-width placeholder previews
  the insertion point; committing the order keeps the previously selected file.
- Drag a file from the Project tree to a group's center to open it, or to its
  tab strip to choose the insertion position. An already-open file moves using
  its retained document/editor rather than reopening its contents.
- Drop a tree file or tab near the left/right/top/bottom edge of a group to
  split it. Highlighted halves show the destination. Each group has its own tabs,
  active file and scroll handle; native resizable panels provide the dividers.
- Move the final tab out of a group, or close it, to collapse that empty group.
  The final remaining group stays as an empty drop target.
- Escape, an outside drop, lost mouse release, context changes, changed tab
  membership, zoom changes and resizing cancel the local preview.

`drag-layout.js` owns the nested row/column tree and migrates the earlier flat
session on first use. Existing `editor.sessions.v1` records gain `layout`,
`activeGroup`, `groupSequence` and `groupsVersion`; flattened `files`, `active`
and Markdown `modes` remain for existing document operations. Split IDs and
divider sizes persist per machine/project/checkout. `groups.js` supplies context-menu
actions over this same layout, along with document-scoped undo/redo history.

`editor-drag.js` holds the 7-UI-pixel gesture threshold, coordinate hit testing,
tab insertion and edge selection. Drop edges use up to 60 logical px (22% of a
group); a group needs at least 320 px width or 240 px height for another split
on that axis. Tab strips reveal off-screen tabs during an edge hold. The tree
and editor share one in-mod gesture owner: no filesystem moves or external
native file drag payloads are involved.

Document identity stays machine + absolute file path. Native `EditorState`
objects survive moves/reordering, preserving buffers, undo and cursor state.
Focus events select the containing group, so keyboard file navigation and
Markdown mode changes target that group. Existing 500 ms autosave, final-buffer
capture on close, compare-before-write conflicts and recovery drafts are retained.

The tab context menu can open the same document in several groups. Each view has
an independent native cursor/scroll and Markdown mode; text, undo/redo, recovery
and autosave remain document-scoped. A drag captures its source group, moving
only that tab; a destination that already has the file selects its existing tab.
Flattened session file lists are unique even when group lists share a document.

## Verification

Backup/tests: `data/workbench-editor-drag-20261201-135603/`.

- `layout.test.mjs`: migration, nested splits, all edges, reordering, collapse,
  serialized restoration, 250 mixed layout operations and gesture geometry.
- `integration.test.mjs`: actual EditorArea and Files event wiring, tree drops,
  selection, editor state retention, autosave, context changes and cancellation.
- Run with the existing `editor.test.mjs` and `documents.test.mjs`: 41 tests.
- `native-check.py`: normal nested editors, Markdown, edge highlights and tab
  placeholders. Native state allocation happens in callbacks, never render.
- `live-results.json`: a memory-only live fixture verified three groups, collapse
  to two, recreation to three, retained EditorStates and native scroll handles.
  Fixture sources are archived outside active mods.

Automated tests simulate pointer events. A real pointer drag still needs manual
verification because desktop-control tools are unavailable in this session.
