import { View, div, svg, image } from "gpui-kit";
import { RADIUS, WORKSPACE, CHROME } from "./geometry.js";
import { frostedSelection } from "./selection.js";
import { h_flex, v_flex, VirtualListScrollHandle, ScrollHandle } from "gpui-base";
import { agents, terminals, panes, spaces, focused, layout, theme, shared, setShared,
  run, props, nextCommand, checking, exec, window, settings, machines } from "herdr";
import { agentRows, agentTabs, projectGroups, withProjects, closeAction, STATES, findNode } from "./model.js";
import { createServices } from "./services.js";
import { createAgentActions, FOLLOW_UP_ICON } from "./agent-actions.js";
import { createContextMenu } from "./context-menu.js";
import { createHistory } from "./history.js";
import { historyTarget } from "./history-model.js";
import { historyRequest, watchHistory } from "./history-client.js";
import { historyView } from "./history-view.js";
import { TabDrag, tabSlots } from "./tab-drag.js";
import { tabMotion } from "./tab-motion.js";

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
    if (this.role === "history") {
      this.history = createHistory({request:historyRequest});
      this.historyScroll = VirtualListScrollHandle.new();
      this.historyWatchGeneration = 0;
    }
    if (this.role === "services") this.services = createServices({exec});
    if (this.role === "panel") {
      this.menu = null; this.menuFocus = cx.focus_handle(); this.contextMenu = createContextMenu(WORKSPACE.outerInset);
      this.agentScroll = ScrollHandle.new();
    }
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
    if (!["rail", "services", "history"].includes(this.role)) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = (await nextCommand()).split(".").pop();
        if (this.role === "rail") this.railCommand(command);
        else if (this.role === "services") this.servicesCommand(command, cx);
        else this.historyCommand(command, cx);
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

  historyCommand(command, cx) {
    if (command === "history-refresh") { this.history.state.loaded = false; this.refreshHistory(cx); }
    else if (command === "history-older") this.refreshHistory(cx,true);
    else if (/^history-open-\d+$/.test(command)) {
      const row = this.history.state.rows[Number(command.slice(13))-1];
      if (row) this.jumpHistory(row.id,cx);
    }
  }

  rows() {
    return agentRows({agents:agents(), terminals:terminals(), panes:panes(), spaces:spaces(), machines:machines(),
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
    if (!current) return false;
    setShared(KEY + "history-terminal", current.address);
    if (!current.pane || shared(KEY + "git-busy")) {
      run("terminal.peek", {terminal:current.address});
      return true;
    }
    setShared(KEY + "open-agent-request", current.address);
    run("workbench-nav.open-agent");
    return true;
  }

  newTerminal(projectId) {
    setShared(KEY + "new-terminal-request", projectId);
    run("workbench-nav.new-in-project");
  }

  startDrag(row, event, cx) {
    this.cancelDrag(cx); this.dragged = false; this.menu = null;
    const project = (shared(KEY + "projects") || []).find(p => p.id === row.projectId);
    if (!row.pane || !project?.tabs.some(t => t.tab === row.tab) || !event.bounds || !event.local_position) return;
    const rows = this.rows(), blocks = agentTabs(rows.filter(a=>a.projectId===project.id)).filter(b=>b.tab);
    const ids = blocks.map(b=>b.id), heights = Object.fromEntries(blocks.map(b=>[b.id,b.members.length*CHROME.historyRowHeight]));
    const slot = tabSlots(ids,heights,0).find(s=>s.id===row.tab);
    if (!slot) return;
    cx.stop_propagation();
    const zoom = settings().zoom || 1;
    const member = blocks.find(b=>b.id===row.tab).members.findIndex(a=>a.address===row.address)*CHROME.historyRowHeight;
    const origin=this.agentBounds?.[project.id];
    const bounds = {x:origin?.x??event.bounds.x,y:origin?.y??event.bounds.y-(slot.left+member)*zoom,
      width:event.bounds.width,height:blocks.reduce((sum,b)=>sum+heights[b.id],0)*zoom};
    this.drag = new TabDrag({axis:'vertical',kind:'agents',id:row.tab,project:project.id,ids,widths:heights,gap:0,zoom,
      position:event.position,grab:{x:event.local_position.x/zoom,y:event.local_position.y/zoom+member},
      bounds,itemHeight:bounds.width/zoom});
    Object.assign(this.drag,{address:row.address,fullOrder:project.tabs.map(t=>t.tab),
      rows:rows.map(a=>a.address),scroll:this.agentScroll.offset().y,origin:bounds,focus:focused()});
  }

  validDrag() {
    if (!this.drag) return false;
    const drag=this.drag, rows=this.rows(), project=(shared(KEY+'projects')||[]).find(p=>p.id===drag.project);
    const blocks=agentTabs(rows.filter(a=>a.projectId===drag.project)).filter(b=>b.tab);
    return this.isOpen('agents') && window()?.active!==false &&
      drag.matches(blocks.map(b=>b.id),drag.project,settings().zoom||1) &&
      blocks.every(b=>b.members.length*CHROME.historyRowHeight===drag.widths[b.id]) &&
      JSON.stringify(project?.tabs.map(t=>t.tab))===JSON.stringify(drag.fullOrder) &&
      JSON.stringify(rows.map(a=>a.address))===JSON.stringify(drag.rows) &&
      rows.some(a=>a.address===drag.address&&a.tab===drag.id&&a.pane);
  }

  updateDrag(event, cx) {
    if (!this.drag) return;
    if ((event.pressed_button!=="left"&&event.button!=="left") || !this.validDrag()) { this.cancelDrag(cx); return; }
    const drag=this.drag, wasActive=drag.active;
    const bounds={...drag.origin,y:drag.origin.y+(drag.scroll-this.agentScroll.offset().y)*drag.zoom};
    const p=event.position,v=event.bounds;
    // The event belongs to the scroll viewport, never to a moving row.
    if (v && (p.x<v.x||p.x>v.x+v.width||p.y<v.y||p.y>v.y+v.height)) {
      drag.valid=false;cx.notify();return;
    }
    drag.update(p,bounds);
    if (drag.active&&!wasActive) { this.dragged=true;this.menuFocus.focus();this.topAgent=drag.address; }
    if (drag.active) cx.notify();
  }

  cancelDrag(cx) {
    const drag = this.drag; this.drag = null;
    if (drag?.active && window()?.active!==false && this.menuFocus.is_focused() &&
      focused()?.terminal===drag.focus?.terminal && drag.focus?.pane)
      run('pane.focus',{pane:drag.focus.pane});
    if (drag) cx.notify();
  }

  finishDrag(event, cx) {
    this.updateDrag(event,cx);
    const drag=this.drag;
    if (!drag) return;
    if (drag.active && drag.valid && drag.order.some((id,i)=>id!==drag.original[i])) {
      const index=drag.order.indexOf(drag.id);
      setShared(KEY + "move-terminal-request", { project: drag.project, from: drag.id,
        target:drag.order[index>0?index-1:1],after:index>0,order:drag.fullOrder });
      run("workbench-nav.move-terminal");
      // Keep the preview until Navigation publishes the order, avoiding a snap
      // back to the old slots between release and its queued command.
      this.landing={project:drag.project,order:drag.order,fullOrder:drag.fullOrder};
    }
    this.cancelDrag(cx);
  }

  agentStrip(group, renderRow) {
    const blocks=agentTabs(group.members), byId=new Map(blocks.map(b=>[b.id,b]));
    const movable=blocks.filter(b=>b.tab), ids=movable.map(b=>b.id);
    const heights=Object.fromEntries(blocks.map(b=>[b.id,b.members.length*CHROME.historyRowHeight]));
    const drag=this.drag?.active&&this.drag.project===group.id?this.drag:null;
    const landing=this.landing?.project===group.id?this.landing:null;
    const order=[...(drag?.order||landing?.order||ids),...blocks.filter(b=>!b.tab).map(b=>b.id)].filter(id=>byId.has(id));
    const slots=tabSlots(order,heights,0), topId=drag?.id||blocks.find(b=>b.members.some(a=>a.address===this.topAgent))?.id;
    const painted=[...slots.filter(s=>s.id!==topId),...slots.filter(s=>s.id===topId)];
    return div().id(`agent-strip-${group.id}`).relative().w_full().flex_none()
      .h(group.members.length*CHROME.historyRowHeight)
      .on_window_mouse_move(event=>{ (this.agentBounds||={})[group.id]=event.bounds; })
      .children(painted.flatMap(slot=>byId.get(slot.id).members.map((a,index)=>tabMotion({
        id:`agent-motion-${a.address}`,left:0,top:(drag?.id===slot.id?drag.left:slot.left)+index*CHROME.historyRowHeight,
        height:CHROME.historyRowHeight,held:drag?.id===slot.id,fill:true,child:renderRow(a).w_full().min_w(0),
      }))))
      .when(Boolean(drag?.valid),e=>e.child(div().id('agent-insertion').absolute().left(0).w(2)
        .top(slots.find(s=>s.id===drag.id).left).h(heights[drag.id]).bg(theme().muted)));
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
    return h_flex().id(`agent-${a.address}`).h(CHROME.historyRowHeight).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .bg(on?t.selected:t.background).hover(e => e.bg(on?t.selected:t.hover)).cursor_pointer()
      .on_mouse_down("left", (event,cx) => this.startDrag(a,event,cx))
      .on_click(() => { if (!this.dragged) this.open(a); })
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
    return element.on_mouse_down("right", (event, cx) => { this.cancelDrag(cx); this.menu = a.address; this.contextMenu.open(event); this.menuFocus.focus(); cx.notify(); });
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
  listPanel(id, listId, groupPrefix, empty, groups, renderRow, footer = null, groupAction = null, notice = null) {
    const t = theme();
    return v_flex().id(id).size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas)
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
        .child(v_flex().id(listId).flex_1().min_h(0).px(6).pt(4).pb(8).overflow_y_scrollbar()
          .when(this.role==='panel',e=>e.track_scroll(this.agentScroll)
            .on_window_mouse_move((event,cx)=>this.updateDrag(event,cx))
            .on_window_mouse_up('left',(event,cx)=>this.finishDrag(event,cx))
            .on_scroll_wheel((_event,cx)=>{this.agentBounds=null;if(this.drag)cx.notify();})
            .on_size_change((_size,cx)=>this.cancelDrag(cx)))
          .when(Boolean(notice)||!groups.length, e=>e.child(div().px(8).py(9).text_size(12).text_color(t.muted).child(notice||empty)))
          .children(groups.flatMap((group,index) => [
            h_flex().id(`${groupPrefix}-${group.id}`).h(26).flex_none().px(8).mt(index?8:0).gap(6).items_center()
              .tooltip(`${group.name}${group.machine ? ` · ${group.machine}` : ""}`)
              .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(group.name))
              .when(Boolean(group.machine), e=>e.child(div().max_w(90).truncate().text_size(10).text_color(t.dim).child(group.machine)))
              .when(Boolean(groupAction && group.project), e=>e.child(groupAction(group))),
            ...(this.role==='panel'?[this.agentStrip(group,renderRow)]:group.members.map(renderRow)),
          ])))
        .when(Boolean(footer), e => e.child(div().px(14).py(6).text_size(11).text_color(t.ansi1).truncate().tooltip(footer).child(footer))));
  }

  refreshHistory(cx, older = false) {
    if (checking() || this.historyClosed) return;
    if (this.history.state.loading) { this.historyAgain = true; return; }
    const scroll = this.historyScroll, old = this.history.state.rows;
    const index = Math.floor(scroll.offset().y / CHROME.historyRowHeight), anchor = old[index]?.id;
    const bottom = !old.length || scroll.offset().y + scroll.viewport_size().height >= scroll.content_size().height - 2;
    const epoch = this.history.state.epoch;
    cx.spawn(async cx => {
      const updated = await this.history.refresh(older);
      if (this.historyClosed) return;
      if (updated) {
        if (!older && (bottom || epoch !== this.history.state.epoch)) scroll.scroll_to_bottom();
        else if (anchor) {
          const at = this.history.state.rows.findIndex(row => row.id === anchor);
          if (at >= 0) scroll.scroll_to_item(at);
        }
      }
      cx.notify();
      if (this.historyAgain) { this.historyAgain = false; this.refreshHistory(cx); }
    });
  }

  syncHistory(cx) {
    if (checking() || this.historyClosed) return;
    const visible = this.isOpen("agents");
    if (!visible) {
      this.historyWatchGeneration++; this.historyWatch?.cancel(); this.historyWatching = false;
      this.historyWatchFailed = false;
      this.historyRetry?.cancel(); this.historyRetry = null;
      return;
    }
    const target = historyTarget(this.rows(), shared(KEY + "history-terminal") || focused()?.terminal, terminals());
    if (this.history.select(target)) this.refreshHistory(cx);
    // Retry failures only; normal updates continue through the folder watch.
    if ((this.historyWatchFailed || this.history.state.stale && !this.history.state.loading) && !this.historyRetry)
      this.historyRetry = cx.timer.after(SCAN_MS, cx => {
        this.historyRetry = null; this.historyWatchFailed = false;
        if (this.isOpen("agents") && this.history.state.stale) this.refreshHistory(cx);
        this.syncHistory(cx);
      });
    if (this.historyWatching || this.historyWatchFailed) return;
    this.historyWatching = true;
    const generation = ++this.historyWatchGeneration;
    cx.spawn(async cx => {
      try {
        let refresh = true;
        while (!this.historyClosed && generation === this.historyWatchGeneration && this.isOpen("agents")) {
          // Arm the watch before reading, so a change during the read is retained.
          const watch = this.historyWatch = watchHistory();
          if (refresh) this.refreshHistory(cx);
          const paths = await watch;
          const registration = this.history.state.target?.registration;
          refresh = !registration || paths.some(path => path.endsWith("/" + registration) || path.endsWith("/herdr-history"));
        }
      } catch (error) {
        if (!this.historyClosed && generation === this.historyWatchGeneration) { this.historyWatchFailed = true; cx.notify(); }
      }
      finally { if (generation === this.historyWatchGeneration) this.historyWatching = false; }
    });
  }

  jumpHistory(id, cx) {
    cx.spawn(async cx => {
      const navigation = this.history.navigate(id, target => this.activateHistory(target,cx));
      cx.notify();
      await navigation;
      if (!this.historyClosed) {
        if (this.history.state.stale) this.refreshHistory(cx);
        cx.notify();
      }
    });
  }

  async activateHistory(target, cx) {
    const current = () => !this.historyClosed && this.history.state.target?.address === target.address &&
      this.rows().some(row => row.address === target.address);
    if (!current()) return false;
    // An already-visible terminal only needs keyboard focus. Reopening its tab
    // unnecessarily re-runs layout selection and can reset OpenCode's scroll.
    const dock = findNode(layout(), "dock-view"), dockArea = findNode(layout(), "bottom-dock");
    const visible = focused()?.terminal === target.address &&
      (!target.pane || focused()?.pane !== target.pane ||
        dock?.active === "terminals" && !dock.hidden && !dockArea?.hidden);
    if (visible) run("pane.focus", {terminal:target.address});
    else if (!this.open(target)) return false;
    const deadline = Date.now() + 3000;
    let settled = 0;
    while (current() && Date.now() < deadline) {
      await cx.sleep(50);
      const pending = shared(KEY + "open-agent-request") === target.address || shared(KEY + "terminal-selection");
      if (focused()?.terminal === target.address && !pending) {
        if (++settled === 2) return current();
      } else settled = 0;
    }
    if (!current()) return false;
    throw Error("The chat could not be focused. Click the message again.");
  }

  close() {
    this.drag = null; this.historyRetry?.cancel();
    this.agentScroll?.release();
    this.menuFocus?.release?.();
    this.historyClosed = true; this.historyWatchGeneration++;
    this.historyWatch?.cancel(); this.history?.close(); this.historyScroll?.release();
  }

  render(cx) {
    if (this.role === "history") {
      if (!checking()) this.syncHistory(cx);
      if (!checking()) {
        const s = this.history.state;
        const context = {terminal:s.target?.address || null, session:s.connection?.sessionID || null,
          messages:s.rows.length, loading:s.loading, error:s.error, selected:s.selected, more:Boolean(s.cursor)};
        if (JSON.stringify(shared(KEY + "history-context")) !== JSON.stringify(context)) setShared(KEY + "history-context",context);
      }
      return historyView({state:this.history.state, scroll:this.historyScroll,
        more:cx => { if (!this.history.state.loading) this.refreshHistory(cx,true); },
        navigate:(id,cx) => this.jumpHistory(id,cx)}, theme());
    }
    if (this.role === "services") {
      return this.listPanel("global-services", "services-list", "service-project", "No services running in open projects",
        projectGroups(this.serviceRows()), s => this.serviceRow(s), this.openError || this.services.error);
    }
    const rows = this.rows();
    if (this.role === "rail" && !checking()) {
      const terminal = focused()?.terminal;
      if (terminal !== this.historyFocus) {
        this.historyFocus = terminal;
        if (terminal) setShared(KEY + "history-terminal", rows.some(row => row.address === terminal) ? terminal : null);
      }
      this.actions.syncStatus(terminals().filter(t => t.state === "live"));
      const node = findNode(layout(), "agents-panel");
      const context = {open:this.isOpen("agents"), size:node?.size, agents:rows.map(({address,title,status,project,projectId,pane,tab})=>({address,title,status,project,projectId,pane,tab}))};
      if (JSON.stringify(shared(KEY+"agents-context")) !== JSON.stringify(context)) setShared(KEY+"agents-context", context);
    }
    if (this.role === "rail") return this.rail(rows);
    if (this.drag && !this.validDrag()) this.cancelDrag(cx);
    if (this.landing) {
      const project=(shared(KEY+'projects')||[]).find(p=>p.id===this.landing.project);
      if (!shared(KEY+'move-terminal-request') || JSON.stringify(project?.tabs.map(t=>t.tab))!==JSON.stringify(this.landing.fullOrder))
        this.landing=null;
    }
    const connections=machines();
    const groups = withProjects(projectGroups(rows), shared(KEY + "projects") || [], shared(KEY+'closed-projects')||[], connections);
    const notice=!connections.length||connections.some(m=>m.layout==='loading')?'Loading agents…':
      connections.some(m=>m.layout==='unavailable')?'Some machines are unavailable':null;
    // A menu whose terminal has gone is dropped rather than retargeted.
    if (this.menu && !rows.some(a => a.address === this.menu)) this.menu = null;
    return this.listPanel("global-agents", "agents-list", "agent-project", "No open projects", groups, a => this.withMenu(a, this.row(a)), null,
      group => this.iconButton(`new-terminal-${group.id}`, "+", `New terminal in ${group.name}`, () => this.newTerminal(group.id)), notice)
      .relative().on_mouse_down("right", (event, cx) => this.contextMenu.position(event, cx))
      .track_focus(this.menuFocus)
      .on_key_down((event,cx) => { if (event.key === "escape" && this.drag) { this.cancelDrag(cx); cx.stop_propagation(); } })
      .child(this.contextMenu.layer("agent-menu-popup", this.agentMenu(rows.find(a => a.address === this.menu))));
  }
}
