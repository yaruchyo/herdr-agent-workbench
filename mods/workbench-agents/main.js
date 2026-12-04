import { View, div, svg, image } from "gpui-kit";
import { RADIUS, WORKSPACE } from "./geometry.js";
import { frostedSelection } from "./selection.js";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, spaces, focused, layout, theme, shared, setShared,
  run, props, nextCommand, checking, exec, window } from "herdr";
import { agentRows, projectGroups, withProjects, closeAction, STATES, findNode } from "./model.js";
import { createServices } from "./services.js";
import { createAgentActions, FOLLOW_UP_ICON } from "./agent-actions.js";
import { createContextMenu } from "./context-menu.js";

const KEY = "agent-workbench.";
// One right-side container owns width and visibility; its stack children only
// supply content, like the review and dock stacks.
const PANEL = "agents-panel";
const VIEWS = {agents: "agents-view", services: "services-view"};
const SCAN_MS = 4000;
const agentIcon = (size=20) => svg("mods/workbench-agents/agent.svg").size(size);
const servicesIcon = (size=20) => svg("mods/workbench-agents/services.svg").size(size);

export default class WorkbenchAgents extends View {
  init(input, cx) {
    this.role = (input || props() || {}).role || "panel";
    if (this.role === "services") this.services = createServices({exec});
    if (this.role === "panel") { this.menu = null; this.menuFocus = cx.focus_handle(); this.contextMenu = createContextMenu(WORKSPACE.outerInset); }
    if (this.role === "panel" || this.role === "rail") {
      this.actions = createAgentActions({
        readMarkers:() => shared(KEY + "agent-follow-ups"),
        writeMarkers:value => { if (!checking()) setShared(KEY + "agent-follow-ups", value); },
        findAgent:address => this.rows().find(a => a.address === address),
        closeTerminal:row => this.closeTerminal(row),
      });
    }
    if (checking()) return;
    if (this.role === "services") {
      this.scan(cx);
      cx.timer.every(SCAN_MS, cx => { if (this.isOpen("services") && window()?.active !== false) this.scan(cx); });
    }
    if (this.role !== "rail" && this.role !== "services") return;
    cx.spawn(async cx => {
      for (;;) {
        const command = (await nextCommand()).split(".").pop();
        if (this.role === "rail") this.railCommand(command);
        else this.servicesCommand(command, cx);
        cx.notify();
      }
    });
  }

  railCommand(command) {
    if (command === "toggle") this.toggle("agents");
    else if (command === "services") this.toggle("services");
    else if (command === "show" || command === "hide") this.show("agents", command === "show");
    else if (/^open-\d+$/.test(command)) {
      const row = this.rows()[Number(command.slice(5))-1];
      if (row) this.open(row);
    }
    else if (/^close-\d+$/.test(command)) {
      const row = this.rows()[Number(command.slice(6))-1];
      if (row) this.closeTerminal(row);
    }
    else if (/^new-terminal-\d+$/.test(command)) {
      const project = (shared(KEY + "projects") || [])[Number(command.slice(13))-1];
      if (project) this.newTerminal(project.id);
    }
  }

  servicesCommand(command, cx) {
    if (command === "refresh-services") this.scan(cx);
    else if (/^open-service-\d+$/.test(command)) {
      const row = this.serviceRows()[Number(command.slice(13))-1];
      if (row) this.openService(row.urls[0], cx);
    }
  }

  rows() {
    return agentRows({agents:agents(), terminals:terminals(), panes:panes(), spaces:spaces(),
      catalog:shared(KEY + "catalog") || shared(KEY + "projects") || [],
      closedProjects:shared(KEY + "closed-projects") || [],terminalOwners:shared(KEY + "terminal-owners") || {}});
  }

  serviceRows() {
    return this.services.rows({catalog:shared(KEY + "catalog") || shared(KEY + "projects") || [],
      inventory:shared(KEY + "repositories") || {}, closedProjects:shared(KEY + "closed-projects") || []});
  }

  scan(cx) { cx.spawn(async cx => { await this.services.scan(); cx.notify(); }); }

  openService(url, cx) {
    cx.spawn(async cx => {
      try { await this.services.open(url); this.openError = null; }
      catch (error) { this.openError = String(error.message || error); }
      cx.notify();
    });
  }

  isOpen(view = "agents") {
    const node = findNode(layout(), PANEL);
    return Boolean(node && !node.hidden && (node.active || VIEWS.agents) === VIEWS[view]);
  }
  show(view, open) {
    if (!open) { if (this.isOpen(view)) run("layout.hide", {id:PANEL}); return; }
    run("layout.select", {stack:PANEL, child:VIEWS[view]});
    run("layout.show", {id:PANEL});
  }
  toggle(panel) { this.show(panel, !this.isOpen(panel)); }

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

  newTerminal(projectId) {
    setShared(KEY + "new-terminal-request", projectId);
    run("workbench-nav.new-in-project");
  }

  // Not named close(): Herdr calls a view's close() when its block goes away.
  closeTerminal(row) {
    // Re-read so a stale row never closes a terminal that has since moved.
    const current = this.rows().find(a => a.address === row.address);
    if (!current) return;
    const {command, args} = closeAction(current, panes());
    run(command, args);
  }

  iconButton(id, label, tip, action) {
    const t = theme();
    return div().id(id).size(18).flex_none().flex().items_center().justify_center().rounded(RADIUS.control)
      .text_size(13).text_color(t.dim).cursor_pointer().hover(e => e.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); }).child(label);
  }

  statusIcon(status, t) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (status === "done") return svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.done);
    if (status === "blocked") return div().w(13).flex_none().text_center().font_semibold().text_color(t.blocked).child("!");
    return div().size(7).mx(3).flex_none().rounded(RADIUS.circle).border(1.5).border_color(t[status] || t.dim);
  }

  railButton(id, open, tooltip, action, icon) {
    const t = theme();
    return h_flex().id(id).w(38).h(36).flex_none().relative().items_center().justify_center().rounded(RADIUS.control)
      .bg(open?t.selected:t.canvas).text_color(open?t.foreground:t.muted).cursor_pointer()
      .when(open,e=>frostedSelection(e,t,36))
      .hover(e => e.bg(open?t.selected:t.hover).text_color(t.foreground))
      .tooltip(tooltip).on_click(action).child(icon);
  }

  rail(rows) {
    const t = theme();
    const summary = STATES.map(s => `${rows.filter(a => a.status === s.id).length} ${s.label.toLowerCase()}`).join(" · ");
    return v_flex().id("agents-rail").size_full().pt(WORKSPACE.outerInset).pb(6).gap(6).items_center().rounded(RADIUS.panel).bg(t.canvas)
      .child(this.railButton("toggle-agents", this.isOpen("agents"), `Agents · Open projects\n${summary}`, () => this.toggle("agents"), agentIcon()))
      .child(this.railButton("toggle-services", this.isOpen("services"), "Services · Running in open projects", () => this.toggle("services"), servicesIcon()));
  }

  row(a) {
    const t = theme(), on = focused()?.terminal === a.address;
    const later = this.actions.isMarked(a.address) && (a.status === "idle" || a.status === "done");
    const status = STATES.find(s => s.id === a.status).label;
    const picture = a.program?.icon ? (a.program.tint ? svg(a.program.icon).size(14).text_color(t.muted) : image(a.program.icon).w(14).h(14)) : agentIcon(14).text_color(t.muted);
    return h_flex().id(`agent-${a.address}`).h(30).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .bg(on?t.selected:t.background).hover(e => e.bg(on?t.selected:t.hover)).cursor_pointer()
      .on_click(() => this.open(a))
      .child(div().flex_none().child(picture))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(a.title))
      .child(h_flex().id(`status-${a.address}`).w(14).h(18).flex_none().items_center().justify_center()
        .tooltip(later ? "Continue later" : status)
        .child(later ? svg(FOLLOW_UP_ICON).size(13).text_color(t.muted) : this.statusIcon(a.status,t)));
  }

  menuItem(a, item, t) {
    return h_flex().id(`${item.id}-${a.address}`).h(28).px(9).gap(8).items_center().rounded(RADIUS.control)
      .text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.menu = null; item.run(); cx.notify(); })
      .child(div().size(14).flex_none().when(Boolean(item.icon), e => e.child(svg(item.icon).size(14).text_color(t.muted))))
      .child(item.label);
  }

  // Right-click (two-finger click) on a row; the panel root places the menu.
  withMenu(a, element) {
    return element.on_mouse_down("right", (event, cx) => { this.menu = a.address; this.contextMenu.open(event); this.menuFocus.focus(); cx.notify(); });
  }

  agentMenu(a) {
    if (!a) return null;
    const t = theme(), dismiss = cx => { if (this.menu) { this.menu = null; cx.notify(); } };
    return v_flex().w(240).p(6).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .text_size(12).track_focus(this.menuFocus)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down_out((_e, cx) => dismiss(cx))
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); dismiss(cx); } })
      .children(this.actions.itemsFor(a).map(item => this.menuItem(a, item, t)));
  }

  serviceRow(s) {
    const t = theme();
    const secondary = [s.program, s.branch].filter(Boolean).join(" · ");
    return h_flex().id(`service-${s.key}`).h(30).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .bg(t.background).hover(e => e.bg(t.hover)).cursor_pointer()
      .tooltip(`${s.label}\n${s.program} · PID ${s.pid}\n${s.cwd}\n${s.urls.join("\n")}\nClick to open in Chrome`)
      .on_click((_e, cx) => this.openService(s.urls[0], cx))
      .child(servicesIcon(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(s.label))
      .when(Boolean(secondary), e => e.child(div().max_w(110).flex_none().truncate().text_size(11).text_color(t.dim).child(secondary)))
      .children(s.ports.map((port, index) => div().id(`service-${s.key}-${port}`).flex_none().px(5).rounded(RADIUS.control)
        .text_size(11).text_color(t.accent).hover(e => e.bg(t.selected)).tooltip(s.urls[index])
        .on_click((_e, cx) => { cx.stop_propagation(); this.openService(s.urls[index], cx); }).child(`:${port}`)));
  }

  // Shared rounded list surface for both right-side panels.
  listPanel(id, listId, groupPrefix, empty, groups, renderRow, footer = null, groupAction = null) {
    const t = theme();
    return v_flex().id(id).size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas)
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
        .child(v_flex().id(listId).flex_1().min_h(0).px(6).pt(4).pb(8).overflow_y_scrollbar()
          .when(!groups.length, e=>e.child(div().px(8).py(9).text_size(12).text_color(t.muted).child(empty)))
          .children(groups.flatMap((group,index) => [
            h_flex().id(`${groupPrefix}-${group.id}`).h(26).flex_none().px(8).mt(index?8:0).gap(6).items_center()
              .tooltip(`${group.name}${group.machine ? ` · ${group.machine}` : ""}`)
              .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(group.name))
              .when(Boolean(group.machine), e=>e.child(div().max_w(90).truncate().text_size(10).text_color(t.dim).child(group.machine)))
              .when(Boolean(groupAction && group.project), e=>e.child(groupAction(group))),
            ...group.members.map(renderRow),
          ])))
        .when(Boolean(footer), e => e.child(div().px(14).py(6).text_size(11).text_color(t.ansi1).truncate().tooltip(footer).child(footer))));
  }

  close() { this.menuFocus?.release?.(); }

  render() {
    if (this.role === "services") {
      return this.listPanel("global-services", "services-list", "service-project", "No services running in open projects",
        projectGroups(this.serviceRows()), s => this.serviceRow(s), this.openError || this.services.error);
    }
    const rows = this.rows();
    if (this.role === "rail" && !checking()) {
      this.actions.syncStatus(terminals().filter(t => t.state === "live"));
      const node = findNode(layout(), "agents-panel");
      const context = {open:this.isOpen("agents"), size:node?.size, agents:rows.map(({address,title,status,project,projectId,pane,tab})=>({address,title,status,project,projectId,pane,tab}))};
      if (JSON.stringify(shared(KEY+"agents-context")) !== JSON.stringify(context)) setShared(KEY+"agents-context", context);
    }
    if (this.role === "rail") return this.rail(rows);
    const groups = withProjects(projectGroups(rows), shared(KEY + "projects") || []);
    // A menu whose terminal has gone is dropped rather than retargeted.
    if (this.menu && !rows.some(a => a.address === this.menu)) this.menu = null;
    return this.listPanel("global-agents", "agents-list", "agent-project", "No open projects", groups, a => this.withMenu(a, this.row(a)), null,
      group => this.iconButton(`new-terminal-${group.id}`, "+", `New terminal in ${group.name}`, () => this.newTerminal(group.id)))
      .relative().on_mouse_down("right", (event, cx) => this.contextMenu.position(event, cx))
      .child(this.contextMenu.layer("agent-menu-popup", this.agentMenu(rows.find(a => a.address === this.menu))));
  }
}
