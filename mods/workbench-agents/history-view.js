import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { RADIUS, WORKSPACE, CHROME } from "./geometry.js";

const action = (id, text, fn, t) => div().id(id).px(7).py(3).text_size(11).text_color(t.muted)
  .rounded(RADIUS.control).cursor_pointer().hover(e => e.bg(t.hover).text_color(t.foreground))
  .on_click((_event,cx) => fn(cx)).child(text);

export function historyView({state, scroll, refresh, more, navigate}, t) {
  const target = state.target, connection = state.connection;
  const notice = !target ? "Select an agent to see your messages" : target.machine ? "History is available for local OpenCode terminals" :
    !target.registration ? "OpenCode history companion is not connected" : state.error ? state.error :
    !connection || state.loading && !state.loaded ? "Loading messages…" : !connection.sessionID ? "Open a chat in OpenCode" :
    !state.rows.length ? "No messages in this chat yet" : null;
  const listID = "agent-message-list";
  return v_flex().id("agent-history").size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas)
    .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
      .child(h_flex().h(34).px(8).gap(5).items_center().flex_none()
        .child(div().flex_1().text_size(12).font_medium().text_color(t.foreground).child("Your messages"))
        .child(action("history-refresh", "↻", refresh, t).tooltip("Refresh message history")))
      .child(div().px(8).pb(6).flex_none().text_size(11).truncate().text_color(t.muted)
        .tooltip(connection?.title || target?.title || "").child(connection?.title || target?.title || "Selected chat"))
      .when(Boolean(state.cursor), e => e.child(action("history-older", state.loading ? "Loading…" : "Load earlier messages", more, t)))
      .when(Boolean(notice), e => e.child(div().px(8).py(6).text_size(11).text_color(state.error?t.ansi1:t.muted).child(notice)))
      .when(Boolean(connection && !connection.navigation && state.rows.length), e => e.child(div().px(8).py(4).text_size(11)
        .text_color(t.muted).child("Message jumping needs a supported OpenCode version")))
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list(listID, state.rows.length, CHROME.historyRowHeight, i => state.rows[i].id,
          range => state.rows.slice(range.start,range.end).map(row => {
            const selected = state.selected === row.id;
            const date = new Date(row.created);
            const time = `${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}`;
             return h_flex().id(`message-${row.id}`).w_full().min_w(0).h(CHROME.historyRowHeight).pl(8).pr(14).gap(8).items_center().rounded(RADIUS.control)
              .bg(selected?t.selected:t.background).hover(e => e.bg(selected?t.selected:t.hover))
              .tooltip(`${date.toLocaleString()}\n\n${row.detail.slice(0,16000)}`)
              .when(Boolean(connection?.navigation), e => e.cursor_pointer())
              .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).truncate().child(row.preview))
              .child(div().flex_none().text_size(10).text_color(t.dim).child(time));
          })).size_full().track_scroll(scroll)
          .on_item_click((id,cx) => { if (connection?.navigation) navigate(id,cx); }))
        .child(Scrollbar.vertical(listID).mode("always").absolute().inset_0())));
}
