// GENERATED from ui/tabs.js; run scripts/sync-workbench-ui.py after changes.
// Shared presentation only: document/terminal ownership and gestures stay with
// their callers. No state, polling or per-mode typography.
import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { settings } from 'herdr';
import { RADIUS, TABS } from './geometry.js';
import { frostedSelection } from './selection.js';

export const TAB_BAR_HEIGHT = TABS.height + 2 * TABS.inset;

export function tabBar(id, t) {
  return h_flex().id(id).h(TAB_BAR_HEIGHT).flex_none().min_w(0).px(TABS.inset)
    .gap(TABS.gap).items_center().rounded(RADIUS.panel).bg(t.background);
}

export function tabViewport(id) {
  return h_flex().id(id).h(TAB_BAR_HEIGHT).flex_1().min_w(0).gap(TABS.gap)
    .items_center().overflow_x_scroll();
}

export function tabSurface(id, t, selected, preview = false) {
  const font = settings();
  return h_flex().id(id).h(TABS.height).px(TABS.paddingX).gap(TABS.contentGap)
    .flex_none().min_w(TABS.minWidth).max_w(TABS.maxWidth).items_center().rounded(RADIUS.control)
    .font_family(TABS.fontFamily || font.ui_font || font.ui_font_family || 'Geist')
    .font_weight(TABS.fontWeight).text_size(TABS.fontSize).line_height(`${TABS.lineHeight}px`)
    .text_color(selected ? t.foreground : t.muted)
    .when(preview, e=>e.bg(t.surface).border_1().border_color(t.muted))
    .when(!preview, e=>e.when(selected, e=>frostedSelection(e,t,TABS.height)).cursor_pointer()
      .hover(s=>s.bg(selected ? t.selected : t.hover)));
}

export function tabLabel(label) {
  return div().flex_1().min_w(0).truncate().child(label);
}

export function tabIcon(picture) {
  return div().w(TABS.iconSize).h(TABS.iconSize).flex_none().flex().items_center().justify_center().child(picture);
}

export function tabClose(id, picture, t, action, beforePress = null, preview = false) {
  return div().id(id).size(TABS.closeSize).flex_none().rounded(RADIUS.control)
    .flex().items_center().justify_center().text_color(t.muted)
    .when(!preview,e=>e.cursor_pointer().tooltip('Close tab').hover(s=>s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down('left',(_e,cx)=>{cx.stop_propagation();beforePress?.(cx);})
      .on_click((_e,cx)=>{cx.stop_propagation();action(cx);cx.notify();}))
    .child(picture);
}

export function tabPlaceholder(id, width, t, source = false) {
  return div().id(id).w(width).h(TABS.height).flex_none().rounded(RADIUS.control)
    .bg(t.hover).border_1().border_color(source ? t.border : t.muted);
}
