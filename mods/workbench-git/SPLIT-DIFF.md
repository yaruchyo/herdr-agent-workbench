# Native split diff

`split-model.js`, `split-highlights.js` and `split-view.js` are original Herdr code, using GPUI elements,
PathBuilder, wheel/key events and window-wide pointer events. No JetBrains code,
library, JVM or installed IDE is used by this component. PyCharm's unaligned diff
was a behavioral reference only.

## Ownership

- The existing `change_ops.py` snapshot supplies exact original/modified text and
  paired change ranges. `main.js` still owns snapshot freshness, repositories,
  staging, revert, undo/redo, comments and clipboard content.
- `SplitModel` owns document projections, paired context folding, viewport offsets
  and change-boundary mapping. Equal runs map one-to-one; surplus lines map to the
  opposite boundary. Pixel scrolling uses an anchor one third down the viewport.
- `SplitView` owns visible rows, fixed gutters, line selections, horizontal and
  vertical thumb dragging, trackpad/Shift-wheel, connector fills/outlines and buttons.
  Sync can be disabled from the toolbar or context menu. Its preference uses
  `agent-workbench.diff-sync`; missing means enabled.
- Context expands per matching fold or using Expand/Collapse context. No padding
  lines are inserted to align changes. Thin horizontal markers denote zero-length
  sides; vertical markers denote changed ranges. Continuous muted rectangular
  backgrounds cover actual changed sections: green additions, gray deletions,
  blue modifications. Matching translucent fills connect the ranges across the
  gutter. There are no rounded per-line boxes or synthetic empty-line padding.
- `DiffHighlights` matches related lines within a block before computing inline
  changes. Unique exact lines anchor the pairing; bounded sequence alignment
  handles surrounding modified lines, with bounded look-ahead on large blocks.
  Token spans distinguish removed-only gray, added-only green and replaced blue.
  Analysis is lazy per visible block and cached by snapshot; folding does not
  invalidate it. Span offsets stay in original UTF-16 source coordinates.
- Inline spans convert to full-line display columns before horizontal clipping.
  Selection paints above the diff shading but below the text. Restoring a block
  uses a 26 px wide target centered in the visible middle of its connector, with
  tooltip "Restore this block from the original version". Stale-click guards stay
  in place. All colors derive from theme roles; opacity is composited by GPUI.
- The native text renderer measures a monospace sample for cell width. Long lines
  are windowed horizontally rather than truncated. Tabs and common wide/combining
  characters are handled in display-cell calculation; original text is retained
  for copying and all edits. Emoji ligature shaping is font dependent.
- Scroll state is bounded to eight recently viewed checkout/file/staged contexts,
  cleared on project/workspace reset. Changed snapshots preserve a line anchor,
  invalidate selections and cancel drag state. Revert checks press and release
  against the displayed token, then uses the existing compare-before-write helper.
- Review comments appear below the two panes; the line gutter plus or context
  menu creates a line comment. The same retained comment input/save/delete actions
  are used. Unified mode retains its existing renderer.

## Verification

Backup and fixtures: `data/workbench-native-diff-_z7m0q1w/`.

- `node --test …/split.test.mjs`: models, scrolling, Unicode/tabs, >1,000-character
  lines, context folding, pointer/keyboard interaction, stale actions and navigation.
- Existing change-editor, grouping, staging, message-size and workspace suites:
  60 checks; `change_ops_test.py`: 16 disposable-Git revert/undo cases.
- `prepare-native.py` installs an isolated `native-diff-check` mod. Check it with
  `herdr-app check`, open it, then its `.insertion`, `.scroll-insertion`, `.long`
  and `.record` commands exercise sample data only. Close and archive after use.
  The populated check renders insertion, deletion, staged and long-line states.
- Live sample measurements confirmed a stationary left offset while the right
  traversed an insertion, then motion in both panes. Screenshot OCR found
  LEFT_END_MARKER and RIGHT_END_MARKER beyond column 2,400 after horizontal scroll.
  Physical trackpad gestures were not automated; event handlers were exercised.

Highlight revision: `data/workbench-diff-highlights-0vapqsaw/`.
Thirteen new tests plus the sixteen split-view and eight existing editor tests
passed (37 total). Populated native checks cover mixed blocks, insertions,
deletions, staged previews and long Unicode/tabbed lines. Live screenshots and
pixel counts distinguish continuous blue sections, gray removed spans, green
inserted spans and filled connectors, including after horizontal scrolling.
Fixture source/commands and backups are retained there; the installed fixture
is archived after validation.
