// GENERATED from workbench-branches/repository-filter.js; run scripts/sync-workbench-ui.py.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Scrollbar, Popup } from "gpui-base";
import { shared } from "herdr";
import { RADIUS } from "./geometry.js";
import { currentProject, setRepositoryVisibility } from "./repositories.js";

const get=name=>shared(`agent-workbench.${name}`);
export class RepositoryFilter {
  constructor(cx, changed) {
    this.changed=changed;this.open=false;this.query="";this.closedAt=0;this.scroll=ScrollHandle.new();
    this.search=InputState.new({placeholder:"Search repositories or origins…"});
    this.search.on("change",(_e,cx)=>{this.query=this.search.value();this.scroll.scroll_to_item(0);cx.notify();});
  }
  toggle(cx) {
    if(Date.now()-this.closedAt<100)return;
    if(this.open){this.dismiss(cx);return;}
    this.project=currentProject()?.id;if(!this.project)return;
    this.open=true;this.query="";this.search.set_value("");this.scroll.scroll_to_item(0);this.search.focus();cx.notify();
  }
  dismiss(cx){if(this.open)this.closedAt=Date.now();this.open=false;this.search.blur();cx.notify();}
  set(ids, visible, cx) {
    if(setRepositoryVisibility(this.project,ids,visible)){this.changed(cx);cx.notify();}
  }
  render(t) {
    const project=currentProject(),repos=get("repositories")?.[project?.id]?.repositories||[];
    const hidden=new Set(get("git-filters")?.[project?.id]?.hidden||[]),enabled=repos.filter(r=>!hidden.has(r.id)).length;
    const active=enabled<repos.length,open=this.open&&this.project===project?.id;
    const trigger=div().id("repository-filter").h(26).px(6).flex_none().flex().items_center().rounded(RADIUS.control)
      .text_size(11).text_color(active?t.foreground:t.muted).bg(active?t.selected:t.chrome)
      .tooltip("Filter repositories in Commit, Git and Worktrees").cursor_pointer().hover(s=>s.bg(active?t.selected:t.hover))
      .on_click((_e,cx)=>this.toggle(cx)).child(active?`Filter ${enabled}/${repos.length}`:"Filter");
    const popup=Popup.new("repository-filter-popup",trigger).anchor("top_left");
    if(!open)return popup;
    const busy=get("git-busy"),query=this.query.trim().toLowerCase();
    const filtered=repos.filter(repo=>`${repo.name} ${repo.root} ${repo.origin||""}`.toLowerCase().includes(query));
    const button=(id,label,visible)=>div().id(id).px(7).py(3).rounded(RADIUS.control).text_color(busy?t.dim:t.foreground)
      .when(!busy,el=>el.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>this.set(repos.map(r=>r.id),visible,cx))).child(label);
    const panel=v_flex().w(380).p(8).gap(6).bg(t.popover).text_color(t.foreground).text_size(12)
      .border_1().border_color(t.border).rounded(RADIUS.panel).shadow_lg()
      .on_mouse_down_out((_e,cx)=>this.dismiss(cx)).on_key_down((e,cx)=>{if(e.key==="escape"){cx.stop_propagation();this.dismiss(cx);}})
      .child(h_flex().h(26).items_center().child(div().flex_1().font_semibold().child("Repositories"))
        .child(button("repository-filter-all","All",true)).child(button("repository-filter-none","None",false)))
      .child(div().h(28).flex_none().px(6).rounded(RADIUS.control).border_1().border_color(t.input)
        .child(Input.new(this.search).size_full().text_size(12)))
      .child(div().h(Math.min(300,Math.max(36,filtered.length*44))).min_h(0).flex_none().relative()
        .child(v_flex().id("repository-filter-list").size_full().min_h(0).pr(12).overflow_y_scroll().track_scroll(this.scroll)
          .children(filtered.map(repo=>{
            const checked=!hidden.has(repo.id);
            return h_flex().id(`filter-${repo.id}`).h(44).flex_none().px(5).gap(8).items_center().rounded(RADIUS.control)
              .tooltip(`${repo.name}\n${repo.origin||"No origin remote"}\n${repo.root}`)
              .when(!busy,el=>el.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{
                const now=new Set(get("git-filters")?.[this.project]?.hidden||[]);this.set([repo.id],now.has(repo.id),cx);
              }))
              .child(div().size(14).flex_none().rounded(RADIUS.checkbox).border_1().border_color(checked?t.foreground:t.input)
                .bg(checked?t.foreground:t.background).text_color(t.background).flex().items_center().justify_center().child(checked?"✓":""))
              .child(v_flex().flex_1().min_w(0).child(div().truncate().child(repo.name))
                .child(div().truncate().text_size(10).text_color(t.dim).child(repo.origin||"No origin remote")));
          })).when(!filtered.length,el=>el.child(div().p(6).text_color(t.dim).child("No matching repositories"))))
        .child(Scrollbar.vertical("repository-filter-list").mode("always").absolute().inset_0()))
      .child(div().text_size(11).text_color(t.dim).child(busy?"A Git operation is in progress…":"Applies to Commit, Git and Worktrees"));
    return popup.content(panel);
  }
  close(){this.search.release();this.scroll.release();}
}
