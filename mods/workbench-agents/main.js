import { View, div, svg, image } from "gpui-kit";
import { RADIUS, WORKSPACE } from "./geometry.js";
import { frostedSelection } from "./selection.js";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, spaces, focused, layout, theme, shared, setShared,
  run, props, nextCommand, checking } from "herdr";
import { agentRows, projectGroups, STATES, findNode } from "./model.js";

const KEY = "agent-workbench.";
const agentIcon = (size=20) => svg("mods/workbench-agents/agent.svg").size(size);

export default class WorkbenchAgents extends View {
  init(input, cx) {
    this.role = (input || props() || {}).role || "panel";
    if (checking() || this.role !== "rail") return;
    cx.spawn(async cx => {
      for (;;) {
        const command = (await nextCommand()).split(".").pop();
        if (command === "toggle") this.toggle();
        else if (command === "show" || command === "hide") this.show(command === "show");
        else if (/^open-\d+$/.test(command)) {
          const row = this.rows()[Number(command.slice(5))-1];
          if (row) this.open(row);
        }
        cx.notify();
      }
    });
  }

  rows() {
    return agentRows({agents:agents(), terminals:terminals(), panes:panes(), spaces:spaces(),
      catalog:shared(KEY + "catalog") || shared(KEY + "projects") || [],
      closedProjects:shared(KEY + "closed-projects") || [],terminalOwners:shared(KEY + "terminal-owners") || {}});
  }

  isOpen() { const node = findNode(layout(), "agents-panel"); return Boolean(node && !node.hidden); }
  show(open) { run(open ? "layout.show" : "layout.hide", {id:"agents-panel"}); }
  toggle() { this.show(!this.isOpen()); }

  open(row) {
    // Re-read: a displayed row can outlive its process or move to another tab.
    const current = this.rows().find(a => a.address === row.address);
    if (!current) return;
    if (!current.pane || shared(KEY + "git-busy")) {
      run("terminal.peek", {terminal:current.address});
      return;
    }
    setShared(KEY + "open-agent-request", current.address);
    run("workbench-nav.open-agent");
  }

  statusIcon(status, t) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (status === "done") return svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.done);
    if (status === "blocked") return div().w(13).flex_none().text_center().font_semibold().text_color(t.blocked).child("!");
    return div().size(7).mx(3).flex_none().rounded(RADIUS.circle).border(1.5).border_color(t[status] || t.dim);
  }

  rail(rows, open) {
    const t = theme();
    const summary = STATES.map(s => `${rows.filter(a => a.status === s.id).length} ${s.label.toLowerCase()}`).join(" · ");
    return v_flex().id("agents-rail").size_full().pt(WORKSPACE.outerInset).pb(6).items_center().rounded(RADIUS.panel).bg(t.canvas)
      .child(h_flex().id("toggle-agents").w(38).h(36).flex_none().relative().items_center().justify_center().rounded(RADIUS.control)
        .bg(open?t.selected:t.canvas).text_color(open?t.foreground:t.muted).cursor_pointer()
        .when(open,e=>frostedSelection(e,t,36))
        .hover(e => e.bg(open?t.selected:t.hover).text_color(t.foreground))
        .tooltip(`Agents · Open projects\n${summary}`)
        .on_click(() => this.toggle()).child(agentIcon()));
  }

  row(a) {
    const t = theme(), on = focused()?.terminal === a.address;
    const details = `${a.project}${a.machine ? ` · ${a.machine}` : ""}`;
    const status = STATES.find(s => s.id === a.status).label;
    const picture = a.program?.icon ? (a.program.tint ? svg(a.program.icon).size(14).text_color(t.muted) : image(a.program.icon).w(14).h(14)) : agentIcon(14).text_color(t.muted);
    return h_flex().id(`agent-${a.address}`).h(30).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .bg(on?t.selected:t.background).hover(e => e.bg(on?t.selected:t.hover)).cursor_pointer()
      .tooltip(`${a.title}\n${details}\n${a.cwd || ""}\n${a.program?.name || "Agent"} · ${a.address} · ${status}${a.parent ? `\nSub-agent of ${a.parent}` : ""}\nClick to ${a.pane ? "open terminal" : "peek at terminal"}`)
      .on_click(() => this.open(a))
      .child(div().flex_none().child(picture))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(a.title))
      .child(h_flex().id(`status-${a.address}`).w(14).h(18).flex_none().items_center().justify_center()
        .tooltip(status).child(this.statusIcon(a.status,t)));
  }

  panel(rows) {
    const t = theme();
    return v_flex().id("global-agents").size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas)
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
        .child(v_flex().id("agents-list").flex_1().min_h(0).px(6).pt(4).pb(8).overflow_y_scrollbar()
          .when(!rows.length, e=>e.child(div().px(8).py(9).text_size(12).text_color(t.muted).child("No agents in open projects")))
          .children(projectGroups(rows).flatMap((group,index) => [
            h_flex().id(`agent-project-${group.id}`).h(26).flex_none().px(8).mt(index?8:0).gap(6).items_center()
              .tooltip(`${group.name}${group.machine ? ` · ${group.machine}` : ""}`)
              .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(group.name))
              .when(Boolean(group.machine), e=>e.child(div().max_w(90).truncate().text_size(10).text_color(t.dim).child(group.machine))),
            ...group.members.map(a=>this.row(a)),
          ]))));
  }

  render() {
    const rows = this.rows(), open = this.isOpen();
    if (this.role === "rail" && !checking()) {
      const node = findNode(layout(), "agents-panel");
      const context = {open, size:node?.size, agents:rows.map(({address,title,status,project,projectId,pane,tab})=>({address,title,status,project,projectId,pane,tab}))};
      if (JSON.stringify(shared(KEY+"agents-context")) !== JSON.stringify(context)) setShared(KEY+"agents-context", context);
    }
    return this.role === "rail" ? this.rail(rows,open) : this.panel(rows);
  }
}
