# Tab reordering

The original project and terminal drag behavior was modeled on JetBrains IntelliJ Platform
source (also used by PyCharm), commit
`1ab96c00f6602cf1f36f93d48245a52bf0b15987` (2026-12-01):

- [MouseDragHelper.java](https://github.com/JetBrains/intellij-community/blob/1ab96c00f6602cf1f36f93d48245a52bf0b15987/platform/platform-api/src/com/intellij/ui/MouseDragHelper.java): 7 UI-pixel drag dead zone.
- [DragHelper.java](https://github.com/JetBrains/intellij-community/blob/1ab96c00f6602cf1f36f93d48245a52bf0b15987/platform/platform-api/src/com/intellij/ui/tabs/impl/DragHelper.java): preserved grab offset, bounded project label, overlap and 1.3-times-free-space gate.
- [ProjectTabsComponent.kt](https://github.com/JetBrains/intellij-community/blob/1ab96c00f6602cf1f36f93d48245a52bf0b15987/platform/platform-impl/src/com/intellij/ui/tabs/ProjectTabsComponent.kt): dragged project label paints above its neighbors.
- [ToolWindowInnerDragHelper.kt](https://github.com/JetBrains/intellij-community/blob/1ab96c00f6602cf1f36f93d48245a52bf0b15987/platform/platform-impl/src/com/intellij/toolWindow/innerDrag/ToolWindowInnerDragHelper.kt): terminal label preview, placeholder, dragged-center crossing rules.
- [ToolWindowDragHelper.kt](https://github.com/JetBrains/intellij-community/blob/1ab96c00f6602cf1f36f93d48245a52bf0b15987/platform/platform-impl/src/com/intellij/toolWindow/ToolWindowDragHelper.kt): 85% preview opacity.

This is a GPUI implementation of those interactions. The 2026-12-02 magnetic
revision adds native spring motion. Both tab types now share project-style
midpoint crossing between landing positions, an 8 logical-pixel dead band,
horizontal bounds and vertical row centering. Rails retain their previous
threshold and direct motion.

## Native magnetic motion

Every visible tab has a stable `tab-motion-<id>` element with explicit `left`,
`top` and `width` targets. It survives drag start, release, cancellation and
subsequent reorders. GPUI springs retarget from their current state; the dragged
tab is painted last and retains its grab offset. `TAB_MOTION.follow` uses response
55 ms, damping 1; neighboring/released tabs use `TAB_MOTION.settle`, response
300 ms, damping 0.8, epsilon 0.15. Response is the spring parameter, not a fixed duration.
No per-frame JavaScript timer or shared-state animation writes are used.

`Navigation.tabMotion({id,left,top,width,height,held,child})` is the one-argument
native renderer for both tab types and the terminal +. It has no project/terminal
branch, and opacity is 1 in both rows. `horizontalTabTarget({...})` owns the shared
drag geometry. It removes the source to calculate every candidate insertion's
left edge, then crosses midpoints between those positions. This generalizes the
project rule to unequal-width terminals without boundary oscillation or an
unreachable final slot. Bounds include the whole scrollable content; the existing
terminal edge-scroll controller supplies the offset.

Invisible, noninteractive natural-width slots retain native label measurement and
direct-child scroll-to-item indexes. A separate painted layer animates position;
the terminal + has the same motion. Project tabs redistribute width after close.
Measurements convert window pixels by app zoom. Actual viewport event bounds
anchor a new drag, including a press while another spring is still moving.

`liveTerminalTabs()` filters the strip directly against `spaces()` as soon as the
core reports a close. The project-owner's coalesced live reconciliation also
prunes the shared catalog/projects, independently of the 1500 ms Git discovery
timer and Git-write/discovery busy state. A machine's layout must be `ready`
before absence means closure. Last-tab confirmation still owns the close;
pending/cancelled confirmation never removes a tab speculatively.

## State and lifetime

`tab-drag.js` contains pure gesture geometry in logical pixels. Widths are measured
from actual tab slots, frozen for a gesture, and converted from window coordinates
using Herdr zoom. Reordering is a local preview until a valid release.

`agent-workbench.project-order` holds project IDs, including closed projects in
their remembered slots. `agent-workbench.tab-order` retains the existing per-project
terminal order across core spaces. Both are written through `setShared` only.
Number and next/previous shortcuts use the committed display order.

Escape, out-of-strip release, lost mouse release, changed membership/order/project,
zoom/size changes, and lost app activity cancel the preview. Close buttons do not
start a drag; terminal double-click renames and right-click opens Herdr's menu.

The terminal strip reveals another off-screen item every 160 ms while the pointer
is held in a 24 px edge zone. That short-lived timer is scroll navigation, not a
frame animation. It is cancelled on release, cancellation, and mod disposal.

## Checks

Current backup and motion tests: `data/workbench-shared-tab-motion-20261202-101501/`.
Run its `motion.test.mjs` with `data/workbench-new-terminal-20261201-144345/create.test.mjs`,
`data/workbench-project-switch-20261201-142604/switch.test.mjs` and the rail suite
below (67 checks). Tests compare project/terminal outputs for identical geometry,
unequal widths, reversed gestures and four zoom levels, plus rendered spring
policies, bounded/centered motion, scrolling and interrupted gestures. Earlier
motion suites document superseded terminal center crossing and opacity. Then run
`herdr-app check ~/.config/herdr-app/mods/workbench-nav` and exercise both tab rows
in the live window, including a scrolled strip and non-default zoom.

`prepare-native.py` in the current backup builds a native fixture with memory-only
Herdr adapters. Its bounded scripted gestures verify actual rendering without
closing real terminals or changing workbench order. The fixture is archived as
`live-check-installed/`. `live-motion-results.json` records OCR positions from
real frames through neighbor shifts, release and close; `projects-*.json` and
`terminals-*.json` record targets and committed IDs. The fixture changes pointer Y
while dragging, verifying both labels retain their row center. Physical pointer
gestures still merit a user check.

## Left-side tool icons

`RailDrag` reuses the center-crossing geometry on the vertical axis. Git/Terminal
and Project/Commit can each reorder within their own rail. Buttons use a
38×36 logical px selection/hit area, a 20 px icon, 9 px corners, a 6 px gap and
6 px bottom padding; a 7 px drag threshold
distinguishes a click from reordering. During dragging, an 85%-opacity preview
tracks the pointer vertically and an outlined placeholder marks its destination.

The upper highlight starts at 3 px, matching the Project/preview cards' outer
inset. The lower highlight starts at the terminal tab height plus its parent gap
(currently 40 px total), matching the terminal box. Do not add the 6 px bottom
padding to these top anchors. `railPadding()` reads the terminal layout values
and `RailDrag.paddingTop` captures the same offset for hit testing. In a short
dock, the offset contracts to keep all icons reachable; hidden dock content uses
6 px top padding. `railHeight()` and the layout's 90 px lower minimum accommodate
both enlarged buttons when collapsed. A changed inset cancels an in-flight drag.

`agent-workbench.rail-order` holds independent arrays for `review-rail` and
`dock-rail`, persisted through `setShared` on valid release. Unknown/duplicate IDs
are filtered and omitted built-in icons are appended. Selection remains separate
from order. Clicking invokes the tool's existing action; dragging never activates
it. Escape, out-of-rail release, lost mouse release, changed order, zoom, size or
window inactivity discard the preview.

Rail backup/tests: `data/workbench-rail-drag-20261201-133524/`. Run `rail.test.mjs`
alongside the existing suites (61 total tests). Its `native-check.py` checks both
rails idle and dragging, including the collapsed dock, using current sources in
an isolated native check. Real pointer testing still requires the live window.
