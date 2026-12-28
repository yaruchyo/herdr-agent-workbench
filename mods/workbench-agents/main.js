import { View, div, svg, image } from "gpui-kit";
import { RADIUS, WORKSPACE, CHROME, TABS } from "./geometry.js";
import { frostedSelection, selectionBubble } from "./selection.js";
import { h_flex, v_flex, VirtualListScrollHandle, ScrollHandle, Popup } from "gpui-base";
import { agents, terminals, panes, spaces, focused, layout, theme, shared, setShared,
  run, props, nextCommand, checking, exec, appHome, notify, window, settings, machines } from "herdr";
import { agentRows, agentTabs, projectGroups, withProjects, closeAction, STATES, findNode } from "./model.js";
import { createServices } from "./services.js";
import { stackSummary, serviceBlocks } from "./services-model.js";
import { SERVICES_ORDER, serviceScope, orderedServiceProjects } from "./services-order.js";
import { ServicesSort } from "./services-sort.js";
import { PLACEMENT_KEY, DRAG_KEY, SNAPSHOT_KEY, LINES_KEY, RAIL_ICON, placement, placementCommands, servicesVisible,
  moved, columnBounds, BlockDrag, settleWeights } from "./services-placement.js";
import { TAB_MOTION } from "./tab-drag.js";
import { createAgentActions, FOLLOW_UP_ICON } from "./agent-actions.js";
import { createContextMenu } from "./context-menu.js";
import { createHistory } from "./history.js";
import { historyTarget } from "./history-model.js";
import { historyRequest, watchHistory } from "./history-client.js";
import { historyView, historyTitle } from "./history-view.js";
import { HistoryTitleEditor } from './history-title.js';
import { Input } from 'gpui-base';
import { HistoryReactions } from './history-reactions.js';
import { TabDrag, tabSlots } from "./tab-drag.js";
import { tabMotion } from "./tab-motion.js";

const KEY = "agent-workbench.";
// One right-side container owns width and visibility; its stack children only
// supply content, like the review and dock stacks.
const PANEL = "agents-panel";
const VIEWS = {agents: "agents-view", services: "services-view"};
const SCAN_MS = 4000;
const HERDR_RUN = () => appHome() + "/mods/workbench-agents/herdr_run.py";
// Worktree selections captured by ui/workspaces.js, keyed by project.
const PREVIEW_REQUESTS = KEY + "preview-requests";
// herdr-run service states; a colour marks the ones that need attention.
const SERVICE_STATES = {
  ready:{label:"Ready"}, starting:{label:"Starting"},
  failed:{label:"Failed", color:"blocked"}, stopped:{label:"Stopped", color:"dim"},
  unhealthy:{label:"Unhealthy", color:"blocked"},
};
const PHASES = {preparing:"Preparing", switching:"Switching to", recovering:"Restoring after", failed:"Failed", stopped:"Stopped", ready:"Preview"};
// The cards stay until their settle spring has come to rest.
const LANDING_MS = TAB_MOTION.settle.response + 120;
const AGENT_CLOSE = {duration:350, easing:'ease-out'};
// Services rows for a drag card: project headings, then groups with their counts.
const servicesPreviewLines = projects => projects.flatMap(p => [{heading:true, text:p.name},
  ...p.members.flatMap(b => b.plain ? b.members.map(s => ({text:s.label})) : [{text:b.name, meta:b.group ? `${b.running}/${b.total}` : ""}])]).slice(0, 14);
const agentIcon = (size=20) => svg("mods/workbench-agents/agent.svg").size(size);
const servicesIcon = (size=20) => svg("mods/workbench-agents/services.svg").size(size);

export default class WorkbenchAgents extends View {
  init(input, cx) {
    const given = input || props() || {};
    this.role = given.role || "panel";
    // A Services view in the Agents column names its spot; the rail page has none.
    this.spot = this.role === "services" ? given.placement || null : null;
    if (this.role === "services" || this.role === "rail") this.dragFocus = cx.focus_handle();
    if (this.role === "history") {
      this.history = createHistory({request:historyRequest});
      this.titleEditor = new HistoryTitleEditor(this.history);
      this.reactions = new HistoryReactions(this.history.state,cx);
      this.historyScroll = VirtualListScrollHandle.new();
      this.historyWatchGeneration = 0;
    }
    // The rail is always present, so it follows worktree selections even
    // while Services is hidden; the Services view renders and acts.
    if (this.role === "services" || this.role === "rail") this.services = createServices({exec, helper:HERDR_RUN()});
    if (this.role === "services") {
      this.expanded = new Set(); this.revealed = new Set(); this.serviceBusy = null; this.serviceError = null;
      this.collapsed = new Set(); this.copied = null;
      this.serviceSort = new ServicesSort({
        read:scope => shared(SERVICES_ORDER)?.[scope],
        write:(scope, order) => { if (!checking()) setShared(SERVICES_ORDER, {...(shared(SERVICES_ORDER) || {}), [scope]:order}); },
        visible:() => this.servicesShown(), blocked:() => Boolean(shared(DRAG_KEY) || this.serviceBusy),
      }, cx);
    }
    if (this.role === "panel") {
      this.menu = null; this.menuFocus = cx.focus_handle(); this.contextMenu = createContextMenu(WORKSPACE.outerInset);
      this.agentScroll = ScrollHandle.new();
      this.agentTitle = new HistoryTitleEditor(createHistory({request:historyRequest}));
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
    // Persisted selections are history, not work to replay after hot reload.
    if (this.role === "rail") this.handled = Object.fromEntries(
      Object.entries(shared(PREVIEW_REQUESTS) || {}).map(([project, request]) => [project, request.at]));
    if (this.role === "services") {
      // Only the visible Services view scans; the others stay idle.
      cx.timer.every(SCAN_MS, cx => { if (this.servicesShown() && window()?.active !== false) this.scan(cx); });
    }
    if (this.role === "rail") {
      // A drag cannot outlive a reload; the saved placement decides the layout.
      if (shared(DRAG_KEY)) setShared(DRAG_KEY, null);
      this.applyPlacement(shared(PLACEMENT_KEY));
    }
    if (!["rail", "services", "history"].includes(this.role)) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = (await nextCommand()).split(".").pop();
        if (this.role === "rail") this.railCommand(command, cx);
        else if (this.role === "services") this.servicesCommand(command, cx);
        else this.historyCommand(command, cx);
        cx.notify();
      }
    });
  }

  railCommand(command, cx) {
    if (command === "follow-worktree") this.followWorktree(cx);
    else if (command === "toggle") this.toggle("agents");
    else if (command === "services") this.placed() ? this.show("agents", true) : this.toggle("services");
    else if (/^services-dock-(rail|top|middle|bottom)$/.test(command)) this.setPlacement(command.slice(14));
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
    else if (/^toggle-service-\d+$/.test(command)) {
      const row = this.serviceRows()[Number(command.slice(15))-1];
      if (row?.managed) this.expanded.has(row.key) ? this.expanded.delete(row.key) : this.expanded.add(row.key);
    }
    else if (/^toggle-block-\d+$/.test(command)) {
      const block = this.serviceBlocks().flatMap(p => p.blocks)[Number(command.slice(13))-1];
      if (block) this.collapsed.has(block.id) ? this.collapsed.delete(block.id) : this.collapsed.add(block.id);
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

  serviceState() {
    return {catalog:shared(KEY + "catalog") || shared(KEY + "projects") || [],
      inventory:shared(KEY + "repositories") || {}, closedProjects:shared(KEY + "closed-projects") || []};
  }

  serviceRows() { return this.services.rows(this.serviceState()); }

  serviceBlocks() { return orderedServiceProjects(serviceBlocks(this.serviceRows(), this.services.stacks()), shared(SERVICES_ORDER) || {}); }

  // "Copied" shows until the first refresh at least a second later.
  scan(cx) {
    cx.spawn(async cx => {
      await this.services.scan();
      if (this.copied && Date.now() - this.copied.at > 1000) this.copied = null;
      cx.notify();
    });
  }

  // Worktree selections arrive as captured requests, one per project. Each is
  // handed to herdr-run, which serializes them and drops superseded ones; a
  // stopped preview stays stopped. Only real outcomes become notifications.
  followWorktree(cx) {
    this.handled ||= {};
    for (const [project, request] of Object.entries(shared(PREVIEW_REQUESTS) || {})) {
      if (request.on || request.at <= (this.handled[project] || 0)) continue;
      this.handled[project] = request.at;
      cx.spawn(async () => {
        try {
          const {results, warnings} = await this.services.follow(request.workspace, request.at);
          if (warnings.length) notify({title:"Shared data not linked", level:"warning", body:warnings.join("\n")});
          if (shared(PREVIEW_REQUESTS)?.[project]?.at !== request.at) return;
          const name = path => path.split("/").pop();
          const failed = results.filter(r => r.outcome === "failed"), ready = results.filter(r => r.outcome === "ready");
          if (failed.length) throw Error(failed.map(r => `${name(r.project)}: ${r.error}`).join("\n"));
          if (ready.length) notify({title:`Preview: ${request.workspace.name}`, level:"success",
            body:ready.map(r => `${name(r.project)}: ${(r.restarted || r.services).join(", ")} now serve ${request.workspace.name}`).join("\n")});
        } catch (error) {
          if (shared(PREVIEW_REQUESTS)?.[project]?.at === request.at)
            notify({title:"Preview switch failed — see Services", level:"error", body:String(error.message || error)});
        }
      });
    }
  }

  // One service action at a time; the rescan then shows the new state.
  serviceAction(key, action, cx) {
    if (this.serviceBusy) return;
    this.serviceBusy = key; this.serviceError = null; cx.notify();
    cx.spawn(async cx => {
      try { await action(); }
      catch (error) { this.serviceError = String(error.message || error); }
      this.serviceBusy = null;
      await this.services.scan();
      cx.notify();
    });
  }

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

  // Services placement: the rail page or a spot in the Agents column.
  placed() { return placement(shared(PLACEMENT_KEY)) !== "rail"; }
  servicesShown() { return servicesVisible(shared(PLACEMENT_KEY), layout(), this.spot); }
  applyPlacement(value) { for (const [command, args] of placementCommands(value, layout())) run(command, args); }
  setPlacement(value, weights = []) {
    if (checking()) return;
    this.clearServicesDrag();
    setShared(PLACEMENT_KEY, placement(value));
    this.applyPlacement(value);
    for (const {id, weight} of weights) run("layout.resize", {id, weight});
  }
  clearServicesDrag() {
    if (checking()) return;
    if (shared(DRAG_KEY)) setShared(DRAG_KEY, null);
    if (shared(SNAPSHOT_KEY)) setShared(SNAPSHOT_KEY, null);
  }

  // Moving Services works like moving agent rows: the block follows the
  // pointer and its neighbours glide aside (TabDrag + tabMotion), here as cards
  // over the Agents column. The rail owns every drag: it sees the whole
  // window's pointer, draws the cards in one layer and applies the drop. A
  // docked view's header only reports its press; each block publishes its box
  // and top rows once (SNAPSHOT_KEY) so the cards look like the real blocks.
  pressServices(event, cx) {
    this.servicesPress = {position:event.position, from:"rail", grab:{x:24, y:18}, at:Date.now(), focus:focused()};
    this.servicesDragged = false;
    cx.stop_propagation();
  }

  // A docked view's header press, handed to the rail through shared state.
  pressDocked(event, cx) {
    if (checking()) return;
    const zoom = settings().zoom || 1, inset = WORKSPACE.outerInset;
    setShared(DRAG_KEY, {from:this.spot, phase:"pressed", at:Date.now(), start:event.position,
      grab:{x:(event.local_position?.x || 0) / zoom + inset, y:(event.local_position?.y || 0) / zoom + inset}});
    cx.stop_propagation();
  }

  servicesPointer(event, cx) {
    const drag = shared(DRAG_KEY);
    if (!this.servicesPress && drag?.phase === "pressed" && event.pressed_button === "left")
      this.servicesPress = {position:drag.start, from:drag.from, grab:drag.grab, at:drag.at, focus:focused()};
    const press = this.servicesPress;
    if (!press) {
      // A drag whose press never reached the rail ends at the first move without the button.
      if (drag && event.pressed_button !== "left") this.clearServicesDrag();
      return;
    }
    if (event.pressed_button !== "left") { this.cancelServicesDrag(cx); return; }
    this.railBox = event.bounds;
    const zoom = settings().zoom || 1;
    if (!this.blockDrag) {
      if (!moved(press.position, event.position, zoom)) return;
      if (drag?.phase !== "active" || drag.at !== press.at) {
        setShared(DRAG_KEY, {from:press.from, phase:"active", at:press.at});
        if (press.from === "rail") this.show("agents", true);
        this.servicesDragged = true;
        this.dragFocus.focus();
      }
      const snapshot = shared(SNAPSHOT_KEY), cards = snapshot?.at === press.at ? snapshot.cards : {};
      // Wait for the blocks' boxes; they arrive with the next pointer move.
      if (!cards.agents || !cards.messages || (press.from !== "rail" && !cards.services)) return;
      const real = Object.fromEntries(Object.entries(cards).map(([id, card]) => [id, card.bounds.height]));
      this.blockDrag = new BlockDrag({from:press.from, start:press.position, grab:press.grab, zoom,
        column:columnBounds(cards), real, rail:event.bounds, gap:0,
        iconTop:WORKSPACE.outerInset + RAIL_ICON.height + RAIL_ICON.gap, servicesHeight:shared(KEY + "services-height")});
      this.previewContent = {...cards, services:cards.services || {title:"Services", lines:shared(LINES_KEY) || []}};
    }
    this.blockDrag.rail = event.bounds;
    this.blockDrag.update(event.position);
    cx.notify();
  }

  servicesRelease(cx) {
    const press = this.servicesPress, drag = this.blockDrag;
    if (!press) { if (shared(DRAG_KEY)?.phase === "pressed") this.clearServicesDrag(); return; }
    if (!drag?.active) { this.cancelServicesDrag(cx); return; }
    const target = drag.target(), lands = target && target !== press.from ? target : press.from;
    this.settleServicesDrag(lands, cx);
  }

  cancelServicesDrag(cx) {
    if (this.blockDrag?.active) { this.settleServicesDrag(this.servicesPress.from, cx); return; }
    this.endServicesDrag(cx);
  }

  // The cards settle where the block lands (or back where it was), the layout
  // switches underneath with matching sizes, then the cards go away.
  settleServicesDrag(lands, cx) {
    const drag = this.blockDrag, from = this.servicesPress.from, cards = drag.frame(lands);
    this.servicesLanding = {cards, column:drag.column, rail:drag.rail, content:this.previewContent};
    const services = cards.find(card => card.id === "services");
    if (!services.icon) setShared(KEY + "services-height", Math.round(services.height));
    if (lands !== from) this.setPlacement(lands, settleWeights(cards, lands));
    this.endServicesDrag(cx);
    const landing = this.servicesLanding;
    cx.spawn(async cx => {
      await cx.sleep(LANDING_MS);
      if (this.servicesLanding === landing) { this.servicesLanding = null; cx.notify(); }
    });
  }

  endServicesDrag(cx) {
    const press = this.servicesPress;
    this.servicesPress = null; this.blockDrag = null;
    this.clearServicesDrag();
    if (press?.focus?.pane && this.dragFocus.is_focused()) run("pane.focus", {pane:press.focus.pane});
    cx.notify();
  }

  // Each block's view publishes its box and top rows once per drag.
  previewSource(element, id, content) {
    return div().id(`services-preview-source-${id}`).relative().size_full().child(element)
      .on_window_mouse_move(event => {
        const drag = shared(DRAG_KEY), snapshot = shared(SNAPSHOT_KEY);
        if (checking() || drag?.phase !== "active" || !event.bounds) return;
        const cards = snapshot?.at === drag.at ? snapshot.cards : {};
        if (cards[id]) return;
        setShared(SNAPSHOT_KEY, {at:drag.at, cards:{...cards, [id]:{bounds:event.bounds, ...content()}}});
      });
  }

  // Your messages as shown now: its header and the rows at the top of the view.
  historyPreview() {
    const rows = this.history.state.rows, first = Math.max(0,Math.floor(this.historyScroll.offset().y/CHROME.historyRowHeight));
    const time = created => { const d = new Date(created); return `${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`; };
    return {title:historyTitle(this.history.state), lines:rows.slice(first, first + 14).map(row => ({text:row.text || "Attachment", meta:row.created ? time(row.created) : ""}))};
  }

  // One card: the block's frame, its header and first rows, as it looks.
  previewCard(card, content, t) {
    const lines = content?.lines || [];
    return v_flex().size_full().p(WORKSPACE.outerInset).bg(t.canvas)
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
        .when(card.held, e => e.shadow_lg())
        .when(card.icon, e => e.items_center().justify_center().child(servicesIcon().text_color(t.foreground)))
        .when(!card.icon && Boolean(content?.title), e => e.child(h_flex().h(card.id === "services" ? 30 : 34).flex_none().px(8).gap(6).items_center()
          .when(card.id === "services", e => e.child(servicesIcon(14).flex_none().text_color(t.muted)))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(content.title))))
        .when(!card.icon, e => e.child(v_flex().px(6).pt(card.id === "agents" ? 4 : 0).gap(0)
          .children(lines.slice(0, 14).map((line, index) => line.heading
            ? h_flex().id(`preview-${card.id}-${index}`).h(26).flex_none().px(8).items_center().mt(index ? 8 : 0)
              .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(line.text))
            : h_flex().id(`preview-${card.id}-${index}`).h(CHROME.historyRowHeight).flex_none().px(8).gap(8).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(line.text))
              .when(Boolean(line.meta), e => e.child(div().flex_none().text_size(11).text_color(t.dim).child(line.meta))))))));
  }

  // The cards, in a layer over the Agents column and the rail.
  servicesPreview() {
    const state = this.servicesLanding || (this.blockDrag?.active ? {cards:this.blockDrag.frame(), column:this.blockDrag.column,
      rail:this.blockDrag.rail, content:this.previewContent} : null);
    if (!state || !this.railBox) return null;
    const t = theme(), zoom = settings().zoom || 1, {column, rail} = state;
    const box = div().id("services-preview").relative().w((rail.x + rail.width - column.x) / zoom).h(column.height / zoom)
      .child(div().absolute().left(0).top(0).w(column.width / zoom).h(column.height / zoom).bg(t.canvas))
      .children([...state.cards].sort((a, b) => a.held - b.held).map(card => tabMotion({id:`services-preview-${card.id}`,
        left:card.left, top:card.top, width:card.width, height:card.height, held:card.held, resize:true,
        child:this.previewCard(card, state.content[card.id], t)})));
    return Popup.new("services-preview-layer", div().w(0).h(0)).anchor("top_left").absolute()
      .left((column.x - this.railBox.x) / zoom).top((column.y - this.railBox.y) / zoom).w(0).h(0).content(box);
  }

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
    // Keep rows and headings in sync across redraws only while the strip shrinks.
    const strips=this.agentStrips??=new Map();
    const count=group.members.length, now=Date.now();
    const previous=strips.get(group.id) ?? {count,until:0};
    let until=previous.until;
    if(drag || landing || count>previous.count) until=0;
    else if(count<previous.count) until=now+AGENT_CLOSE.duration;
    strips.set(group.id,{count,until});
    const closing=now<until;
    const order=[...(drag?.order||landing?.order||ids),...blocks.filter(b=>!b.tab).map(b=>b.id)].filter(id=>byId.has(id));
    const slots=tabSlots(order,heights,0), topId=drag?.id||blocks.find(b=>b.members.some(a=>a.address===this.topAgent))?.id;
    const painted=[...slots.filter(s=>s.id!==topId),...slots.filter(s=>s.id===topId)];
    return div().id(`agent-strip-${group.id}`).relative().w_full().flex_none()
      .h(count*CHROME.historyRowHeight)
      .transition('height',closing?AGENT_CLOSE:0)
      .on_window_mouse_move(event=>{ (this.agentBounds||={})[group.id]=event.bounds; })
      .children(painted.flatMap(slot=>byId.get(slot.id).members.map((a,index)=>tabMotion({
        id:`agent-motion-${a.address}`,left:0,top:(drag?.id===slot.id?drag.left:slot.left)+index*CHROME.historyRowHeight,
        topTransition:closing?AGENT_CLOSE:null,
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
    const t = theme(), placed = this.placed(), lifted = Boolean(this.blockDrag?.active || this.servicesLanding);
    const summary = STATES.map(s => `${rows.filter(a => a.status === s.id).length} ${s.label.toLowerCase()}`).join(" · ");
    // While its card is lifted, the icon itself is hidden: the card is the icon.
    const services = this.railButton("toggle-services", this.isOpen("services"),
      "Services · Running in open projects\nDrag into the Agents panel to keep it there",
      () => { if (this.servicesDragged) this.servicesDragged = false; else this.toggle("services"); }, servicesIcon())
      .on_mouse_down("left", (event, cx) => this.pressServices(event, cx))
      .when(lifted, e => e.opacity(0));
    const preview = this.servicesPreview();
    return v_flex().id("agents-rail").relative().size_full().pt(WORKSPACE.outerInset).pb(6).gap(RAIL_ICON.gap).items_center()
      .rounded(RADIUS.panel).bg(t.canvas).track_focus(this.dragFocus)
      .on_window_mouse_move((event, cx) => this.servicesPointer(event, cx))
      .on_window_mouse_up("left", (_event, cx) => this.servicesRelease(cx))
      .on_key_down((event, cx) => {
        if (event.key === "escape" && this.blockDrag?.active) { cx.stop_propagation(); this.cancelServicesDrag(cx); }
      })
      .child(this.railButton("toggle-agents", this.isOpen("agents"), `Agents · Open projects\n${summary}`, () => this.toggle("agents"), agentIcon()))
      .when(!placed || lifted, e => e.child(services))
      .when(Boolean(preview), e => e.child(preview));
  }

  row(a) {
    const t = theme(), on = (this.menu ?? focused()?.terminal) === a.address;
    const later = this.actions.isMarked(a.address) && (a.status === "idle" || a.status === "done");
    const status = STATES.find(s => s.id === a.status).label;
    const showClose = this.hoveredStatus === a.address && !this.drag && !this.menu;
    const picture = a.program?.icon ? (a.program.tint ? svg(a.program.icon).size(14).text_color(t.muted) : image(a.program.icon).w(14).h(14)) : agentIcon(14).text_color(t.muted);
    return selectionBubble(`agent-${a.address}`,t,on,{glass:false,hitHeight:CHROME.historyRowHeight})
      .flex_none().bg(t.background).cursor_pointer()
      .on_mouse_down("left", (event,cx) => this.startDrag(a,event,cx))
      .on_click(() => { if (!this.dragged) this.open(a); })
      .child(div().flex_none().child(picture))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(a.title))
      .child(h_flex().id(`status-${a.address}`).size(TABS.closeSize).flex_none().items_center().justify_center()
        .rounded(RADIUS.circle).when(showClose, e => e.bg(t.input))
        .on_hover((over,cx) => {
          if (over) this.hoveredStatus = a.address;
          else if (this.hoveredStatus === a.address) this.hoveredStatus = null;
          cx.notify();
        })
        .on_mouse_down("left", (_e,cx) => cx.stop_propagation())
        .on_click((_e,cx) => {
          cx.stop_propagation();
          if (showClose && this.hoveredStatus === a.address) this.actions.close(a.address);
        })
        .tooltip(showClose ? "Close session" : later ? "Continue later" : status)
        .child(showClose ? svg("mods/workbench-nav/icons/closeSmall.svg").size(TABS.closeIconSize).text_color(t.foreground)
          : later ? svg(FOLLOW_UP_ICON).size(13).text_color(t.muted) : this.statusIcon(a.status,t)));
  }

  menuItem(a, item, t) {
    return h_flex().id(`${item.id}-${a.address}`).h(26).px(9).gap(8).items_center().whitespace_nowrap().rounded(RADIUS.control)
      .text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.input))
      .on_click((_e, cx) => { cx.stop_propagation(); this.menu = null; item.run(cx); cx.notify(); })
      .child(div().size(14).flex_none().when(Boolean(item.icon), e => e.child(svg(item.icon).size(14).text_color(t.muted))))
      .child(item.label);
  }

  // Right-click (two-finger click) on a row; the panel root places the menu.
  withMenu(a, element) {
    return element.on_mouse_down("right", (event, cx) => {
      this.cancelDrag(cx);this.agentTitle.cancel(cx);this.agentTitle.history.close();
      this.menu = a.address; this.contextMenu.open(event); this.menuFocus.focus(); cx.notify();
    });
  }

  renameAgent(a,cx) {
    if(checking())return;
    const target=historyTarget(this.rows(),a.address,terminals());
    if(!target)return;
    if(!target.registration || target.machine){
      if(target.pane)run('pane.rename',{pane:target.pane});
      else if(target.tab)run('tab.rename',{id:target.tab});
      else notify({title:'This chat does not support renaming',level:'error'});
      return;
    }
    const editor=this.agentTitle;
    cx.spawn(async cx=>{
      try {
        if(await editor.history.prepareRename(target)) {
          const current=historyTarget(this.rows(),a.address,terminals());
          if(current?.registration===target.registration)editor.begin(cx);
        }
      }catch(error){notify({title:'Could not rename chat',body:String(error.message||error),level:'error'});}
    });
  }

  agentMenu(a) {
    const editor=this.agentTitle;
    if(editor?.edit){
      const t=theme();
      return v_flex().id('agent-rename').w(260).p(6).gap(4).rounded(RADIUS.panel).bg(t.popover)
        .border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(12)
        .on_mouse_down('left',(_e,cx)=>cx.stop_propagation()).on_mouse_down_out((_e,cx)=>editor.cancel(cx))
        .on_key_down((e,cx)=>{if(e.key==='escape'){cx.stop_propagation();editor.cancel(cx);}})
        .child(div().h(28).px(6).rounded(RADIUS.control).border_1().border_color(t.muted).child(Input.new(editor.input).size_full()))
        .when(Boolean(editor.edit.error),e=>e.child(div().text_color(t.ansi1).child(editor.edit.error)));
    }
    if (!a) return null;
    const t = theme(), dismiss = cx => { if (this.menu === a.address) { this.menu = null; cx.notify(); } };
    const items=this.actions.itemsFor(a,cx=>this.renameAgent(a,cx));
    return v_flex().p(5).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_sm()
      .text_size(12).track_focus(this.menuFocus)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down_out((_e, cx) => dismiss(cx))
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); dismiss(cx); } })
      .children(items.map(item => this.menuItem(a, item, t)));
  }

  serviceRow(s, onPress = null) {
    if (s.managed) return this.managedRow(s, onPress);
    const t = theme();
    const secondary = [s.program, s.branch].filter(Boolean).join(" · ");
    return h_flex().id(`service-${s.key}`).h(30).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .bg(t.background).hover(e => e.bg(t.hover)).cursor_pointer()
      .tooltip(`${s.label}\n${s.program} · PID ${s.pids.join(", ")}\n${s.cwd}\n${s.urls.join("\n")}\nClick to open in Chrome`)
      .on_click((_e, cx) => this.openService(s.urls[0], cx))
      .child(servicesIcon(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(s.label))
      .when(Boolean(secondary), e => e.child(div().max_w(110).flex_none().truncate().text_size(11).text_color(t.dim).child(secondary)))
      .children(this.portLinks(s, t));
  }

  portLinks(s, t) {
    return s.ports.map((port, index) => div().id(`service-${s.key}-${port}`).flex_none().px(5).rounded(RADIUS.control)
      .text_size(11).text_color(t.accent).hover(e => e.bg(t.selected)).tooltip(s.urls[index])
      .on_click((_e, cx) => { cx.stop_propagation(); this.openService(s.urls[index], cx); }).child(`:${port}`));
  }

  smallButton(id, label, action, tip = null) {
    const t = theme();
    return div().id(id).h(22).px(8).flex_none().flex().items_center().rounded(RADIUS.control)
      .text_size(11).text_color(t.muted).cursor_pointer().hover(e => e.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), e => e.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  }

  // Stack header: what is happening. Servers start/stop individually (row
  // actions) on the checkout selected for their repository in Worktrees.
  stackHeader(group) {
    const t = theme(), stack = group.stack, root = stack.project;
    const s = stackSummary(stack, null), busy = s.busy || this.serviceBusy === "stack:" + stack.key;
    const live = stack.services.some(v => v.state !== "stopped");
    const text = s.busy ? `${PHASES[s.phase]} ${s.target}` : s.phase === "failed" ? "Failed" : live ? "Running" : "Stopped";
    return h_flex().id(`stack-${stack.key}`).flex_none().gap(2).items_center().tooltip(s.error || text)
      .when(busy, e => e.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.muted).spin(900)))
      .child(div().max_w(150).truncate().text_size(10).text_color(s.phase === "failed" ? t.blocked : t.muted).child(text))
      .when(!busy && live, e => e.child(this.smallButton(`stack-${stack.key}-stop`, "Stop all",
        cx => this.serviceAction("stack:" + stack.key, () => this.services.down(root), cx))));
  }

  // A server's name. Once it is ready only the text is a link to its address;
  // the rest of the row still folds. Otherwise it is plain text that folds too.
  serviceName(id, text, url, medium = false) {
    const t = theme();
    const label = div().id(id).min_w(0).flex_shrink(1).truncate().text_size(12).text_color(t.foreground)
      .when(medium, e => e.font_medium())
      .when(Boolean(url), e => e.cursor_pointer().tooltip(`Open ${url}`).hover(e => e.text_color(t.accent).underline())
        .on_click((_e, cx) => { cx.stop_propagation(); if (!this.serviceSort?.dragged) this.openService(url, cx); }))
      .child(text);
    return h_flex().flex_1().min_w(0).items_center().child(label);
  }

  // One application's servers: click folds; a group acts on all its servers.
  // A group of one server opens it from its name, like the server's own row.
  serviceBlock(b, projectId, onPress = null) {
    if (b.plain) return v_flex().id(`service-block-box-${b.id}`).flex_none().pb(4)
      .child(this.serviceRow(b.members[0], onPress));
    const t = theme(), open = !this.collapsed.has(b.id), busy = this.serviceBusy === b.id;
    const single = b.group && b.total === 1 && b.members.length === 1 ? b.members[0].urls?.[0] : null;
    const act = (label, action) => this.smallButton(`${b.id}-${action}`, label,
      cx => this.serviceAction(b.id, () => this.services.group(action, b.root, b.group), cx));
    const header = h_flex().id(`service-block-${b.id}`).h(CHROME.servicesRowHeight).flex_none()
      .px(CHROME.servicesRowPaddingX).gap(CHROME.servicesRowGap).items_center()
      .rounded(RADIUS.control).cursor_pointer().hover(e => e.bg(t.hover))
      .when(Boolean(onPress), e => e.on_mouse_down("left", onPress))
      .on_click((_e, cx) => {
        if (onPress && this.serviceSort.dragged) return;
        open ? this.collapsed.add(b.id) : this.collapsed.delete(b.id); cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(CHROME.servicesChevronSize).flex_none().text_color(t.muted))
      .child(this.serviceName(`service-block-name-${b.id}`, b.name, single, true))
      .when(Boolean(b.group), e => e.child(div().flex_none().text_size(10).text_color(t.dim)
        .tooltip(`${b.running} of ${b.total} servers running`).child(`${b.running}/${b.total}`)))
      .when(busy, e => e.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.muted).spin(900)))
      .when(Boolean(b.group) && !busy, e => e
        .when(b.stopped > 0, e => e.child(act("Start", "up")))
        .when(b.running > 0, e => e.child(act("Restart", "restart")).child(act("Stop", "down"))));
    return v_flex().id(`service-block-box-${b.id}`).flex_none().gap(1).pb(4).child(header)
      .when(open, e => e.child(v_flex().id(`service-block-members-${b.id}`).pl(8).gap(1)
        .when(Boolean(b.group), e => e.child(this.serviceSort.strip(serviceScope(projectId, b.id),
          b.members.map(row => ({id:row.key, row})), (item, press) => this.serviceRow(item.row, press))))
        .when(!b.group, e => e.children(b.members.map(s => this.serviceRow(s))))));
  }

  serviceProjectStrip(project) {
    return v_flex().flex_none().w_full()
      .child(this.serviceSort.strip(serviceScope(project.id), project.members.filter(b => b.id !== 'detected'),
        (block, press) => this.serviceBlock(block, project.id, press)))
      .children(project.members.filter(b => b.id === 'detected').map(b => this.serviceBlock(b, project.id)));
  }

  // herdr-run services: click expands details, including the port to open or copy.
  managedRow(s, onPress = null) {
    const t = theme(), open = this.expanded.has(s.key), busy = this.serviceBusy === s.key;
    const status = SERVICE_STATES[s.state] || SERVICE_STATES.stopped;
    const toggle = cx => { open ? this.expanded.delete(s.key) : this.expanded.add(s.key); cx.notify(); };
    const header = h_flex().id(`service-${s.key}`).h(CHROME.servicesRowHeight).flex_none()
      .px(CHROME.servicesRowPaddingX).gap(CHROME.servicesRowGap).items_center().rounded(RADIUS.control)
      .bg(open ? t.selected : t.background).hover(e => e.bg(open ? t.selected : t.hover)).cursor_pointer()
      .tooltip(`${s.label}\n${s.cwd || ""}`)
      .when(Boolean(onPress), e => e.on_mouse_down("left", onPress))
      .on_click((_e, cx) => { if (!this.serviceSort?.dragged) toggle(cx); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(CHROME.servicesChevronSize).flex_none().text_color(t.muted))
      .child(this.serviceName(`service-${s.key}-name`, s.label, s.state === "ready" ? s.urls?.[0] : null))
      .when(Boolean(s.branch), e => e.child(div().max_w(110).flex_none().truncate().text_size(11).text_color(t.dim).child(s.branch)))
      .when(busy || s.state === "starting", e => e.child(div().flex_none().tooltip(busy ? "Working…" : status.label)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.muted).spin(900))))
      .when(!busy && Boolean(status.color), e => e.child(div().flex_none().text_size(11).text_color(t[status.color]).child(status.label)));
    if (!open) return header;
    const copied = this.copied?.key === s.key;
    const port = h_flex().id(`service-${s.key}-port`).min_h(22).px(6).gap(8).items_center().rounded(RADIUS.control)
      .child(div().w(84).flex_none().truncate().text_size(11).text_color(t.dim).child("Port"))
      .child(div().id(`service-${s.key}-port-link`).flex_none().px(5).rounded(RADIUS.control).cursor_pointer()
        .text_size(11).text_color(t.accent).hover(e => e.bg(t.selected)).tooltip(`Open ${s.url}`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.openService(s.url, cx); }).child(`:${s.port}`))
      .child(div().flex_1())
      .child(this.smallButton(`service-${s.key}-copy`, copied ? "Copied" : "Copy", cx => {
        cx.write_to_clipboard(s.url); this.copied = {key:s.key, at:Date.now()}; cx.notify();
      }, `Copy ${s.url}`));
    const detail = (id, key, value, copied, extra = null) => h_flex().id(id).min_h(22).px(6).gap(8).items_center().rounded(RADIUS.control)
      .cursor_pointer().hover(e => e.bg(t.hover)).tooltip("Click to copy").on_click((_e, cx) => cx.write_to_clipboard(copied))
      .child(div().w(84).flex_none().truncate().text_size(11).text_color(t.dim).child(key))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(value))
      .when(Boolean(extra), e => e.child(extra));
    return v_flex().id(`service-box-${s.key}`).flex_none().gap(2).pb(6).child(header)
      .child(v_flex().id(`service-detail-${s.key}`).pl(22).pr(4).gap(1)
        .when(Boolean(s.error), e => e.child(div().id(`service-${s.key}-error`).px(6).py(2).text_size(11)
          .text_color(t.blocked).truncate().tooltip(s.error).child(s.error.split("\n")[0])))
        .when(Boolean(s.cwd), e => e.child(detail(`service-${s.key}-checkout`, "Checkout", s.checkout, s.cwd)))
        .child(port)
        .children(s.details.map(({label, value, secret}) => {
          const id = s.key + "/" + label, shown = !secret || this.revealed.has(id);
          return detail(`service-${s.key}-detail-${label}`, label, shown ? value : "••••••••", value,
            secret ? this.smallButton(`service-${s.key}-reveal-${label}`, shown ? "Hide" : "Show",
              cx => { shown ? this.revealed.delete(id) : this.revealed.add(id); cx.notify(); }) : null);
        }))
        .child(h_flex().id(`service-${s.key}-actions`).pt(2).gap(2)
          .when(s.state === "stopped", e => e.child(this.smallButton(`service-${s.key}-start`, "Start",
            cx => this.serviceAction(s.key, () => this.services.up(s.root, s.name), cx))))
          .when(s.state !== "stopped", e => e.child(this.smallButton(`service-${s.key}-stop`, "Stop",
            cx => this.serviceAction(s.key, () => this.services.down(s.root, s.name), cx))))
          .when(Boolean(s.terminal), e => e
            .child(this.smallButton(`service-${s.key}-logs`, "Logs", () => run("terminal.peek", {terminal:s.terminal})))
            .child(this.smallButton(`service-${s.key}-restart`, "Restart",
              cx => this.serviceAction(s.key, () => this.services.restart(s.root, s.name), cx))))));
  }

  // Drag the docked Services header to another spot or the rail.
  servicesHeader() {
    const t = theme();
    return h_flex().id(`services-header-${this.spot}`).h(30).flex_none().px(8).gap(6).items_center()
      .cursor_grab().tooltip("Drag to move Services: another spot here, or back to the rail")
      .on_mouse_down("left", (event, cx) => this.pressDocked(event, cx))
      .child(servicesIcon(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child("Services"));
  }

  // Shared rounded list surface for both right-side panels.
  listPanel(id, listId, groupPrefix, empty, groups, renderRow, footer = null, groupAction = null, notice = null, header = null) {
    const t = theme();
    return v_flex().id(id).size_full().min_h(0).p(WORKSPACE.outerInset).bg(t.canvas)
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel).overflow_hidden().bg(t.background)
        .when(Boolean(header), e => e.child(header))
        .child(v_flex().id(listId).flex_1().min_h(0).px(6).pt(4).pb(8).overflow_y_scrollbar()
          .when(this.role==='services', e => this.serviceSort.viewportElement(e))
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
            ...(this.role==='panel'?[this.agentStrip(group,renderRow)]:this.role==='services'
              ?[this.serviceProjectStrip(group)]:group.members.map(renderRow)),
          ])))
        .when(Boolean(footer), e => e.child(div().px(14).py(6).text_size(11).text_color(t.ansi1).truncate().tooltip(footer).child(footer))));
  }

  refreshHistory(cx, older = false) {
    if (checking() || this.historyClosed) return;
    if (this.history.state.loading) { this.historyAgain = true; return; }
    const scroll = this.historyScroll, old = this.history.state.rows;
    const index = Math.floor(scroll.offset().y/CHROME.historyRowHeight), anchor = old[index]?.id;
    const atTop = !old.length || scroll.offset().y <= 2;
    const epoch = this.history.state.epoch;
    cx.spawn(async cx => {
      const updated = await this.history.refresh(older);
      if (this.historyClosed) return;
      if (updated) {
        if (epoch !== this.history.state.epoch || (!older && atTop)) scroll.scroll_to_item(0);
        else if (!older && anchor) {
          const at = this.history.state.rows.findIndex(row => row.id === anchor);
          if (at !== index) scroll.scroll_to_item(Math.max(0,at));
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
      this.titleEditor?.cancel(cx);
      if(this.reactions?.menu)this.reactions.dismiss(cx);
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
    this.serviceSort?.close();
    this.agentScroll?.release();
    this.menuFocus?.release?.();
    this.agentTitle?.history.close();this.agentTitle?.close();
    this.historyClosed = true; this.historyWatchGeneration++;
    this.historyWatch?.cancel(); this.titleEditor?.close();this.history?.close(); this.historyScroll?.release();this.reactions?.close();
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
      this.reactions.sync();
      if(this.titleEditor.edit && this.titleEditor.edit.epoch!==this.history.state.epoch)this.titleEditor.cancel(cx);
      return this.previewSource(historyView({state:this.history.state, scroll:this.historyScroll,reactions:this.reactions,titleEditor:this.titleEditor,zoom:settings().zoom||1,
        more:cx => { if (!this.history.state.loading) this.refreshHistory(cx,true); },
        navigate:(id,cx) => this.jumpHistory(id,cx)}, theme()), "messages", () => this.historyPreview());
    }
    if (this.role === "services") {
      // Projects list their blocks; `project` enables the stack's header controls.
      const stacks = new Map(this.services.stacks().map(s => [s.key, s]));
      const groups = this.serviceBlocks().map(p => {
        const stack = stacks.get(p.members.find(m => m.managed)?.stack);
        return {...p, stack, project:Boolean(stack), rows:p.members, members:p.blocks};
      });
      this.serviceSort.sync(groups.flatMap(p => [
        {key:serviceScope(p.id), ids:p.members.filter(b => b.id !== 'detected').map(b => b.id)},
        ...p.members.filter(b => b.group && !this.collapsed.has(b.id))
          .map(b => ({key:serviceScope(p.id, b.id), ids:b.members.map(s => s.key)})),
      ]), cx);
      // The first scan happens once this view is on screen.
      if (!this.scanned && !checking() && this.servicesShown()) { this.scanned = true; this.scan(cx); }
      const lines = servicesPreviewLines(groups);
      // The rail's own drag needs these rows when Services is not on screen.
      if (!checking() && this.servicesShown() && JSON.stringify(shared(LINES_KEY)) !== JSON.stringify(lines)) setShared(LINES_KEY, lines);
      const panel = this.listPanel("global-services", "services-list", "service-project", "No services running in open projects",
        groups, null, this.serviceError || this.openError || this.services.error, g => this.stackHeader(g),
        null, this.spot ? this.servicesHeader() : null);
      return this.spot ? this.previewSource(panel, "services", () => ({title:"Services", lines})) : panel;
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
    const groups = withProjects(projectGroups(rows), shared(KEY + "projects") || [], shared(KEY+'closed-projects')||[], connections,
      shared(KEY+'project-order-preview'));
    if(this.agentStrips) for(const id of this.agentStrips.keys()) {
      if(!groups.some(group=>group.id===id))this.agentStrips.delete(id);
    }
    const notice=!connections.length||connections.some(m=>m.layout==='loading')?'Loading agents…':
      connections.some(m=>m.layout==='unavailable')?'Some machines are unavailable':null;
    if(this.agentTitle?.edit&&!rows.some(a=>a.address===this.agentTitle.history.state.target.address))this.agentTitle.cancel(cx);
    // A menu whose terminal has gone is dropped rather than retargeted.
    if (this.menu && !rows.some(a => a.address === this.menu)) this.menu = null;
    if (this.hoveredStatus && !rows.some(a => a.address === this.hoveredStatus)) this.hoveredStatus = null;
    const preview = () => ({title:null, lines:groups.flatMap(g => [{heading:true, text:g.name}, ...g.members.map(a => ({text:a.title}))])});
    return this.previewSource(this.listPanel("global-agents", "agents-list", "agent-project", "No open projects", groups, a => this.withMenu(a, this.row(a)), null,
      group => this.iconButton(`new-terminal-${group.id}`, "+", `New terminal in ${group.name}`, () => this.newTerminal(group.id)), notice)
      .relative().on_mouse_down("right", (event, cx) => this.contextMenu.position(event, cx))
      .track_focus(this.menuFocus)
      .on_key_down((event,cx) => { if (event.key === "escape" && this.drag) { this.cancelDrag(cx); cx.stop_propagation(); } })
      .child(this.contextMenu.layer("agent-menu-popup", this.agentMenu(rows.find(a => a.address === this.menu)))), "agents", preview);
  }
}
