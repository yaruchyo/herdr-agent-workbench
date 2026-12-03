// GENERATED from ui/panel.js; edit the canonical source and run scripts/sync-workbench-ui.py.
// Canonical shared workbench panel builders. Mods load generated local copies
// because Herdr restricts module imports to each mod's own folder.
import { div } from 'gpui-kit';
import { h_flex, v_flex, h_resizable, resizable_panel } from 'gpui-base';
import { shared, setShared } from 'herdr';
import { RADIUS, TABS, WORKSPACE, CHROME } from './geometry.js';

export const PANEL = Object.freeze({ inset: CHROME.panelInset, gap: CHROME.dockGap, radius: RADIUS.panel, innerRadius: RADIUS.panel,
  headerHeight: TABS.height + 2 * TABS.inset });

// At minimum height only the toolbar/tab header remains. Below two content
// rows, hide the body without disposing its retained editor or message state.
export const REVIEW_MIN_HEIGHT = 2 * WORKSPACE.outerInset + 2 * PANEL.inset + PANEL.headerHeight + PANEL.gap;
export const compactReview = height => Number.isFinite(height) && height < REVIEW_MIN_HEIGHT + 48;

export const WORKSPACE_WIDTH_KEY = 'agent-workbench.review-column-width';

export function workspaceWidth() {
  const state = shared(WORKSPACE_WIDTH_KEY);
  const saved = typeof state === 'number' ? state : state?.left;
  return typeof saved === 'number' && Number.isFinite(saved)
    ? Math.max(WORKSPACE.minLeft, Math.min(WORKSPACE.maxLeft, saved)) : WORKSPACE.initialLeft;
}

export function saveWorkspaceWidth(sizes) {
  if (!Array.isArray(sizes) || sizes.length !== 2 || !sizes.every(size => Number.isFinite(size) && size > 0)) return;
  const width = Math.max(WORKSPACE.minLeft, Math.min(WORKSPACE.maxLeft, sizes[0]));
  const saved = shared(WORKSPACE_WIDTH_KEY);
  if (workspaceWidth() === width && saved != null) return;
  const revision = Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision + 1 : 1;
  setShared(WORKSPACE_WIDTH_KEY, {left: width, revision});
}

// Both modes use identical bounds/constraints and one durable width. Native
// panel sizes are initial-only. A shared revision avoids resurrecting an older
// native cache, even when the user returns to a previously used numeric width.
export function workspaceColumns(left, right) {
  const width = workspaceWidth();
  const saved = shared(WORKSPACE_WIDTH_KEY);
  const revision = Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0;
  return h_resizable(`workbench-review-columns:${revision}:${width}`).flex_1().min_w(0).min_h(0)
    .on_resize(sizes => saveWorkspaceWidth(sizes))
    .child(resizable_panel().size(width).size_range(WORKSPACE.minLeft, WORKSPACE.maxLeft)
      .child(div().size_full().pr(WORKSPACE.gutter).child(left)))
    .child(resizable_panel().size_range(WORKSPACE.minPreview)
      .child(div().size_full().pl(WORKSPACE.gutter).child(right)));
}

// Charcoal belongs outside the dark rounded panels: padding and split gutters
// reveal their silhouette even when their header or document is absent.
export function workspaceFrame(id, t) {
  return v_flex().id(id).size_full().min_w(0).min_h(0).p(WORKSPACE.outerInset)
    .rounded(RADIUS.panel).bg(t.canvas).text_color(t.foreground).text_size(13);
}

// The shell always owns the dark surface and rounded silhouette. Header,
// messages and content are children; no tab/file state changes this frame.
export function panelShell(id, t) {
  return v_flex().id(id).size_full().min_w(0).min_h(0).p(PANEL.inset).gap(PANEL.gap)
    .rounded(PANEL.radius).bg(t.background);
}

export function panelHeader(id, t) {
  return h_flex().id(id).h(PANEL.headerHeight).flex_none().min_w(0).items_center()
    .rounded(PANEL.innerRadius).overflow_hidden().bg(t.background);
}

export function panelBody(id, t) {
  return div().id(id).flex_1().min_w(0).min_h(0).relative()
    .rounded(PANEL.innerRadius).overflow_hidden().bg(t.background);
}
