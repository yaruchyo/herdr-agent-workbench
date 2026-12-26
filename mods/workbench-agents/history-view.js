import { div, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, Input } from "gpui-base";
import { RADIUS, WORKSPACE, CHROME } from "./geometry.js";

const OLDER = 'history-older';
// Inset the bubble's bottom edge, keeping the badge inside the fixed row.
const OVERHANG = 4;
const BADGE = {right:48,width:24,height:17};
const reactionBadge = (emoji,t) => div().absolute().right(BADGE.right).bottom(0)
  .w(BADGE.width).h(BADGE.height).flex().items_center().justify_center().text_size(12).cursor_pointer()
  .child(div().absolute().inset_0().rounded(RADIUS.control).bg(t.selected).opacity(0.92))
  .child(div().absolute().inset_0().rounded(RADIUS.control).border_1().border_color(t.foreground).opacity(0.14))
  .child(div().absolute().inset_0().rounded(RADIUS.control).border_t(1).border_color(t.foreground).opacity(0.22))
  .child(emoji);

const olderRow = (loading,t) => h_flex().id(OLDER).h(CHROME.historyRowHeight).w_full().gap(6)
  .items_center().justify_center().rounded(RADIUS.control).text_size(11).text_color(t.muted)
  .when(!loading,e=>e.cursor_pointer().hover(s=>s.bg(t.hover).text_color(t.foreground)))
  .child(div().size(16).flex_none().flex().items_center().justify_center().rounded(RADIUS.circle)
    .border_1().border_color(t.muted).child('↓'))
  .child(loading ? 'Loading…' : 'Load earlier messages');

export function historyTitle(state) {
  return state.connection?.sessionID ? state.connection.title || state.target?.title || 'OpenCode' : 'Your messages';
}

export function historyView({state, scroll, more, navigate, reactions, zoom=1, titleEditor}, t) {
  const target = state.target, connection = state.connection;
  const notice = !target ? "Select an agent to see your messages" : target.machine ? "History is available for local OpenCode terminals" :
    !target.registration ? "OpenCode history companion is not connected" : state.error ? state.error :
    !connection || state.loading && !state.loaded ? "Loading messages…" : !connection.sessionID ? "Open a chat in OpenCode" :
    !state.rows.length ? "No messages in this chat yet" : null;
  const listID = "agent-message-list";
  const rows=state.rows, hasMore=Boolean(state.cursor);
  const saved=reactions?.saved;
  return v_flex().id("agent-history").size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas).relative()
    .when(Boolean(reactions),e=>e.on_mouse_down('right',(event,cx)=>reactions.popup.position(event,cx)).child(reactions.layer(t)))
    .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
      .child(h_flex().h(28).px(2).items_center().flex_none().min_w(0).border_b(1).border_color(t.border)
        .child(titleEditor?.edit ? div().flex_1().min_w(0).h(24).px(5).rounded(RADIUS.control)
          .cursor_text().border_1().border_color(t.muted).on_key_down((event,cx)=>{
            if(event.key==='escape'){cx.stop_propagation();titleEditor.cancel(cx);}
          }).child(Input.new(titleEditor.input).size_full().text_size(12)) :
          h_flex().id('history-title').flex_1().min_w(0).h(24).px(6).gap(4).items_center().rounded(RADIUS.control)
            .cursor_default().text_color(t.foreground)
            .child(div().flex_1().min_w(0).truncate().text_size(13).font_bold().child(historyTitle(state)))
            .when(Boolean(connection?.sessionID && connection.rename && titleEditor),e=>e
              .hover(s=>s.bg(t.hover))
              .on_hover((over,cx)=>{titleEditor.hovered=over;cx.notify();})
              .on_click((_event,cx)=>{cx.stop_propagation();titleEditor.begin(cx);})
              .child(svg('mods/workbench-git/pencil.svg').size(12).flex_none().text_color(t.muted).opacity(titleEditor.hovered?1:0)))))
      .when(Boolean(titleEditor?.edit?.error),e=>e.child(div().px(8).text_size(11).text_color(t.ansi1).child(titleEditor.edit.error)))
      .when(Boolean(notice), e => e.child(div().px(8).py(6).text_size(11).text_color(state.error?t.ansi1:t.muted).child(notice)))
      .child(div().flex_1().min_h(0).relative()
        // Deferred rows cannot own handlers. Pair the press with the list's stable click ID.
        .when(Boolean(reactions),el=>el.on_mouse_down('left',event=>{
          reactions.press=null;
          if(!event.bounds||!event.local_position)return;
          const right=(event.bounds.width-event.local_position.x)/zoom;
          const y=scroll.offset().y+event.local_position.y/zoom;
          if(right<BADGE.right||right>BADGE.right+BADGE.width||y%CHROME.historyRowHeight<CHROME.historyRowHeight-BADGE.height)return;
          const id=rows[Math.floor(y/CHROME.historyRowHeight)]?.id;
          if(saved?.has(id))reactions.press={id,epoch:state.epoch,emoji:saved.get(id)};
        }))
        .child(v_virtual_list(listID, rows.length+Number(hasMore), CHROME.historyRowHeight, i => i===rows.length ? OLDER : rows[i].id,
          range => {
            const items=rows.slice(range.start,range.end).map(row => {
            const selected = state.selected === row.id;
            const date = new Date(row.created);
            const time = `${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}`;
             const emoji=saved?.get(row.id);
             const inset=emoji?OVERHANG:0;
             const message=h_flex().id(`message-${row.id}`).w_full().min_w(0).h(CHROME.historyRowHeight-inset).pt(inset).pl(8).pr(14).gap(8).items_center().rounded(RADIUS.control)
              .bg(selected?t.selected:emoji?t.surface:t.background).hover(e => e.bg(selected?t.selected:t.hover))
              .when(Boolean(connection?.navigation), e => e.cursor_pointer())
              .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).truncate().child(row.preview))
              .child(div().flex_none().text_size(10).text_color(t.dim).child(time));
             return emoji ? div().relative().w_full().h(CHROME.historyRowHeight).child(message).child(reactionBadge(emoji,t)) : message;
            });
            if(hasMore && range.end>rows.length)items.push(olderRow(state.loading,t));
            return items;
          }).size_full().track_scroll(scroll)
          .on_item_secondary_click((id,event,cx)=>{if(id!==OLDER)reactions?.open(id,event,cx);})
          .on_item_click((id,cx) => {
            const press=reactions?.press;
            if(reactions)reactions.press=null;
            if(press?.id===id){reactions.remove(press,cx);return;}
            if(id===OLDER){if(state.cursor&&!state.loading)more(cx);return;}
            if(connection?.navigation)navigate(id,cx);
          }))
        .child(Scrollbar.vertical(listID).mode("always").absolute().inset_0())));
}
