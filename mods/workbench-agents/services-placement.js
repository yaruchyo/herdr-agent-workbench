// Where the Services panel lives: its own rail page, or one of three fixed spots
// in the Agents column (above Agents, between Agents and messages, below
// messages). The layout has all spots; a placement only shows one of them.
// Moving it uses the same magnetic drag as agent rows and tabs (TabDrag), with
// the column's blocks as the moving items.
import { findNode } from "./model.js";
import { TabDrag, tabSlots, DRAG_THRESHOLD } from "./tab-drag.js";

export const PLACEMENT_KEY = "agent-workbench.services-placement";
// {from, phase: "pressed" | "active", at, start?, grab?}: a press on the docked
// header (pressed) or a drag in progress (active). The rail owns every drag.
export const DRAG_KEY = "agent-workbench.services-drag";
// {at, cards: {agents|messages|services: {bounds, title, lines}}}: each block's
// box and top rows, published once by its own view when a drag starts.
export const SNAPSHOT_KEY = "agent-workbench.services-drag-snapshots";
// Top rows of the Services list, for a drag that starts from the rail icon.
export const LINES_KEY = "agent-workbench.services-preview-lines";
export const PLACEMENTS = ["rail", "top", "middle", "bottom"];
export const SPOTS = {top: "services-top", middle: "services-middle", bottom: "services-bottom"};
export const BLOCK_IDS = {agents: "agents-list-view", messages: "agent-history-view"};
const PANEL = "agents-panel", AGENTS = "agents-view", PAGE = "services-view";
// The rail's Services icon box (logical px): below the 36 px Agents icon and its 6 px gap.
export const RAIL_ICON = {width: 38, height: 36, gap: 6};

export const placement = value => PLACEMENTS.includes(value) ? value : "rail";

// Layout commands that make the layout match a placement; empty when it does.
export function placementCommands(value, tree) {
  const wanted = placement(value), commands = [];
  for (const [spot, id] of Object.entries(SPOTS)) {
    const node = findNode(tree, id);
    if (node && Boolean(node.hidden) !== (spot !== wanted))
      commands.push([spot === wanted ? "layout.show" : "layout.hide", {id}]);
  }
  if (wanted !== "rail" && findNode(tree, PANEL)?.active === PAGE)
    commands.push(["layout.select", {stack: PANEL, child: AGENTS}]);
  return commands;
}

// Whether a Services view is on screen: its spot or the rail page, inside a
// shown Agents panel.
export function servicesVisible(value, tree, spot = null) {
  const panel = findNode(tree, PANEL);
  if (!panel || panel.hidden) return false;
  const page = panel.active || AGENTS;
  if (!spot) return placement(value) === "rail" && page === PAGE;
  return placement(value) === spot && page === AGENTS && !findNode(tree, SPOTS[spot])?.hidden;
}

export const inside = (point, box) => Boolean(point && box) &&
  point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;

export const moved = (start, point, zoom = 1) => Boolean(start && point) &&
  Math.hypot(point.x - start.x, point.y - start.y) >= DRAG_THRESHOLD * zoom;

// Agents and messages never part; only Services moves around them.
export const columnOrder = value => ({top: ["services", "agents", "messages"],
  middle: ["agents", "services", "messages"], bottom: ["agents", "messages", "services"]})[placement(value)] || ["agents", "messages"];
export const placementFromOrder = order => order.includes("services") ? PLACEMENTS[order.indexOf("services") + 1] : "rail";

// Block heights for an order: blocks keep their share of the column; Services
// keeps its height, or takes `servicesHeight` when it comes from the rail.
export function fitHeights(ids, real, total, gap, servicesHeight) {
  const rest = total - gap * (ids.length - 1) - (ids.includes("services") ? real.services ?? servicesHeight : 0);
  const others = ids.filter(id => id !== "services"), share = others.reduce((sum, id) => sum + (real[id] || 1), 0);
  return Object.fromEntries(ids.map(id => [id, id === "services" ? real.services ?? servicesHeight
    : Math.max(1, rest * (real[id] || 1) / share)]));
}

// The column the blocks fill, in window pixels: the union of their boxes.
export function columnBounds(cards) {
  const boxes = Object.values(cards).map(card => card.bounds).filter(Boolean);
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return {x, y, width: Math.max(...boxes.map(b => b.x + b.width)) - x, height: Math.max(...boxes.map(b => b.y + b.height)) - y};
}

// One Services drag. Positions and boxes are window pixels (like pointer
// events); frames are logical px relative to the column's top-left corner.
export class BlockDrag {
  constructor({from, start, grab, zoom, column, real, rail, iconTop, servicesHeight, gap}) {
    Object.assign(this, {from: placement(from), start, grab, zoom, column, rail, iconTop, gap});
    this.real = Object.fromEntries(Object.entries(real).map(([id, height]) => [id, height / zoom]));
    const total = column.height / zoom;
    this.servicesHeight = Math.max(1, Math.min(servicesHeight || total * 0.3, total / 2));
    this.active = false;
    this.mode = "start";
    this.tab = null;
  }

  get width() { return this.column.width / this.zoom; }
  heights(ids) { return fitHeights(ids, this.real, this.column.height / this.zoom, this.gap, this.servicesHeight); }

  update(position) {
    this.active ||= moved(this.start, position, this.zoom);
    if (!this.active) return;
    if (this.rail && inside(position, this.rail)) { this.mode = "rail"; this.tab = null; return; }
    if (!inside(position, this.column)) { this.mode = "outside"; return; }
    if (!this.tab) {
      // From its spot it starts where it is; from the rail it enters at the top
      // and the magnetic target moves it to the pointer's slot.
      const ids = this.mode === "start" && this.from !== "rail" ? columnOrder(this.from) : ["services", "agents", "messages"];
      this.tab = new TabDrag({axis: "vertical", kind: "blocks", id: "services", project: "services", ids,
        widths: this.heights(ids), gap: this.gap, zoom: this.zoom, position, grab: this.grab,
        bounds: this.column, itemHeight: this.width});
      this.tab.active = true;
    }
    this.tab.update(position, this.column);
    this.mode = "column";
  }

  // Where a release now lands: a spot, the rail, or null (cancel).
  target() {
    if (!this.active) return null;
    if (this.mode === "rail") return "rail";
    return this.mode === "column" ? placementFromOrder(this.tab.order) : null;
  }

  icon() {
    return {left: (this.rail.x - this.column.x) / this.zoom + (this.rail.width / this.zoom - RAIL_ICON.width) / 2,
      top: (this.rail.y - this.column.y) / this.zoom + this.iconTop, width: RAIL_ICON.width, height: RAIL_ICON.height};
  }

  // Card boxes. While dragging in the column the Services card follows the
  // pointer and the others glide to open its slot; `settle` gives the resting
  // frame of a placement (after release or cancel).
  frame(settle = undefined) {
    const mode = settle !== undefined ? (placement(settle) === "rail" ? "rail" : "settle") : this.active ? this.mode : "start";
    const ids = settle !== undefined ? columnOrder(settle) : mode === "column" ? this.tab.order
      : mode === "rail" ? ["agents", "messages"] : columnOrder(this.from);
    const heights = this.heights(ids);
    const cards = tabSlots(ids, heights, this.gap).map(slot => ({id: slot.id, left: 0, top: slot.left,
      width: this.width, height: slot.width, held: false}));
    if (!ids.includes("services")) cards.push({id: "services", ...this.icon(), held: false, icon: true});
    else if (mode === "column") Object.assign(cards.find(card => card.id === "services"), {top: this.tab.left, held: true});
    return cards;
  }
}

// Layout weights that keep the real blocks at the sizes the cards settled on.
export function settleWeights(cards, value) {
  const ids = {...BLOCK_IDS, services: SPOTS[placement(value)]};
  return cards.filter(card => !card.icon && ids[card.id]).map(card => ({id: ids[card.id], weight: Math.round(card.height)}));
}
