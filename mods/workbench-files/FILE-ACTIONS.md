# Project file actions

Right-click or two-finger click a Project tree file/folder for Open, Rename,
Reveal in Finder, Copy, Paste, Duplicate, Copy Absolute/Relative Path/Filename,
and **Delete**. Delete uses macOS Trash. Right-click the project header to paste
into the root. File-row Paste targets its parent directory. Existing destination
names produce `name copy.ext`, `name copy 2.ext`, etc.; Rename refuses collisions.
Shift-F10 opens the keyboard-selected tree item's menu. Escape/outside click
dismisses it. Menu items use the clicked item's captured project/path.

Shift-click selects a range of visible rows, Cmd-click toggles an individual
row, and Cmd+A selects all visible rows while the tree has focus. Click empty
space to deselect. Right-click inside the selection for bulk Copy, path/name
copy, or Delete. Path lists include every selected row, in tree order. Copy and
Trash skip descendants already covered by a selected physical folder.

`file-actions.js` owns the menu content, rename InputState, async dispatch and
menu-context checks; the shared `context-menu.js` places it at the pointer. `file-actions.swift` is a small local macOS bridge using
Foundation FileManager, NSPasteboard file URLs and Darwin's exclusive rename.
It supports Finder-compatible file copying, recursive directory copying,
symlinks, metadata, case-only rename, and Trash without Finder automation grants.
It never shells out with interpolated filenames. Copy stages a complete item
before publishing it and never merges/overwrites an existing destination.
Paste reports completed items and errors independently. Native file operations
are enabled only for local macOS projects; remote entries retain Open/path copy.

Build and install after editing the Swift source (from the project root;
Xcode command-line tools required):

```sh
./install.sh
```

`editor.js` coordinates file operations with retained documents: capture the
last native edit, pause affected document views, await pending compare-before-
write saves, then apply disk changes. Conflicts retain the original buffers.
Rename remaps document/state/history keys and every split/session reference;
same-language renames keep native EditorStates, and extension changes rebuild
the grammar while retaining shared undo and selections. Delete disposes every
matching view and prevents delayed blur/save callbacks from recreating it.
The tree patches only the affected rows after successful actions, retaining its
expanded folders and native scroll handle. Background scans update dirty folders
as one completed snapshot. Revision checks prevent older scans from resurrecting
deleted/renamed rows. Refresh regressions and live scroll measurements are in
`data/workbench-tree-refresh-ssz0b9_9/`.

Historical verification and pre-change backup on the original machine
(these fixtures are not included in this source folder):
`data/workbench-file-actions-20261201-231518/`.

```sh
node --test data/workbench-file-actions-20261201-231518/file-actions.test.mjs \
  data/workbench-editor-groups-20261201-135651/menu.test.mjs
python3 data/workbench-file-actions-20261201-231518/native-files.test.py
python3 data/workbench-file-actions-20261201-231518/native-check.py
```

Filesystem tests use disposable folders and a separate named pasteboard. Trash
tests restore only their own test items immediately. Native check renders the
populated action menu, rename input/error state, popup anchor and editor. Live
read-only commands: `workbench-files.project-menu` and
`workbench-files.dismiss-project-menu`.
