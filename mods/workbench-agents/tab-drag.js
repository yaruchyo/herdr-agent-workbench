// GENERATED from workbench-nav/tab-drag.js; run scripts/sync-workbench-ui.py.
// Interaction geometry, independent of GPUI. Positions here are logical px.
// Based on the behavior of JetBrains' DragHelper / ToolWindowInnerDragHelper;
// see TAB-DRAG.md for pinned source references. Motion is owned by native GPUI;
// this module only supplies targets, never a JavaScript animation clock.
export const TAB_MOTION = {
  threshold: 7,
  hysteresis: 8,
  follow: { response: 55, damping: 1, epsilon: 0.1 },
  settle: { response: 300, damping: 0.8, epsilon: 0.15 },
};
export const DRAG_THRESHOLD = TAB_MOTION.threshold;

export function tabSlots(order, widths, gap) {
  let left = 0;
  return order.map(id => {
    const slot = { id, left, width: widths[id] };
    left += slot.width + gap;
    return slot;
  });
}

// Shared project-style horizontal motion. Each landing is where the dragged
// tab's LEFT edge would be after insertion, including unequal neighbor widths.
// Removing the source first makes those positions stable across preview swaps.
export function horizontalTabTarget({ order, widths, gap, id, left, height, itemHeight }) {
  const landings = [0];
  for (const other of order) {
    if (other !== id) landings.push(landings.at(-1) + widths[other] + gap);
  }
  left = Math.max(0, Math.min(left, landings.at(-1)));
  let index = order.indexOf(id);
  const h = TAB_MOTION.hysteresis;
  while (index + 1 < landings.length && left > (landings[index] + landings[index + 1]) / 2 + h) index++;
  while (index > 0 && left < (landings[index] + landings[index - 1]) / 2 - h) index--;
  return { left, top: (height - itemHeight) / 2, index };
}

export class TabDrag {
  constructor({ kind, id, project, ids, widths, gap, zoom, position, grab, bounds, offset = 0, itemHeight = 34, axis = 'horizontal' }) {
    Object.assign(this, { kind, id, project, gap, zoom, bounds, offset, itemHeight, axis });
    this.original = [...ids];
    this.order = [...ids];
    this.widths = { ...widths };
    this.start = { ...position };
    this.pointer = { ...position };
    this.grab = { ...grab };
    this.active = false;
    this.valid = true;
    this.update(position, bounds, offset);
  }

  matches(ids, project, zoom) {
    return project === this.project && zoom === this.zoom &&
      ids.length === this.original.length && ids.every((id, i) => id === this.original[i]);
  }

  update(position, bounds = this.bounds, offset = this.offset) {
    this.pointer = { ...position };
    this.bounds = { ...bounds };
    this.offset = offset;
    // Vertical lists use the exact same magnetic targets, with axes exchanged.
    // widths/left/x remain main-axis extents; top/y are cross-axis coordinates.
    const vertical = this.axis === 'vertical';
    const x = (vertical ? position.y - bounds.y : position.x - bounds.x) / this.zoom;
    const y = (vertical ? position.x - bounds.x : position.y - bounds.y) / this.zoom;
    const width = (vertical ? bounds.height : bounds.width) / this.zoom;
    const height = (vertical ? bounds.width : bounds.height) / this.zoom;
    this.valid = x >= 0 && x <= width && y >= 0 && y <= height;
    this.x = x;
    this.y = y;
    this.active ||= Math.hypot(position.x - this.start.x, position.y - this.start.y) >= DRAG_THRESHOLD * this.zoom;
    this.left = x - (vertical ? this.grab.y : this.grab.x) + offset;
    const from = this.order.indexOf(this.id);
    let to = from;
    if (this.kind === 'rail') {
      // Tool rails retain their vertical center-crossing interaction.
      this.top = y - this.grab.y;
      const slots = tabSlots(this.order, this.widths, this.gap);
      const source = slots[from];
      const center = this.left + source.width / 2;
      while (to + 1 < slots.length && center > slots[to + 1].left + slots[to + 1].width / 2) to++;
      while (to > 0 && center < slots[to - 1].left + slots[to - 1].width / 2) to--;
    } else {
      const target = horizontalTabTarget({ order: this.order, widths: this.widths,
        gap: this.gap, id: this.id, left: this.left, height, itemHeight: this.itemHeight });
      this.left = target.left;
      this.top = target.top;
      to = target.index;
    }
    if (!this.active || !this.valid) return;
    if (to !== from) {
      this.order.splice(from, 1);
      this.order.splice(to, 0, this.id);
    }
  }

  edgeIndex() {
    if (!this.active || !this.valid || this.kind !== 'terminals') return -1;
    const width = this.bounds.width / this.zoom;
    const slots = tabSlots(this.order, this.widths, this.gap);
    if (this.x < Math.min(24, width / 4) && this.offset > 0) {
      return slots.findLastIndex(slot => slot.left < this.offset - 1);
    }
    if (this.x > width - Math.min(24, width / 4)) {
      return slots.findIndex(slot => slot.left + slot.width > this.offset + width + 1);
    }
    return -1;
  }

  clickedSource() {
    if (this.active || !this.valid) return false;
    const slot = tabSlots(this.original, this.widths, this.gap).find(slot => slot.id === this.id);
    const x = this.x + this.offset;
    return x >= slot.left && x <= slot.left + slot.width;
  }
}

// Tool rails use the same drag threshold and center-crossing behavior as tabs,
// rotated onto the vertical axis. A rail's order is independent of selection.
export const RAIL_METRICS = { width: 38, height: 36, gap: 6, padding: 6 };
export const railHeight = (count = 2) => RAIL_METRICS.padding * 2 + count * RAIL_METRICS.height + Math.max(0, count - 1) * RAIL_METRICS.gap;

export function railTopPadding(role, height = Infinity, header = 40, collapsed = false, count = 2, reviewInset = 3) {
  // Align the highlight's top edge, not the icon center: Project/preview cards
  // have a 3 px outer inset; the terminal box starts directly after its header.
  // Bottom padding is independent, so it must not be added to either anchor.
  // The divider may pass over the Project/Commit icons. Keep their top anchor
  // fixed instead of squeezing or shifting them to fit a short upper panel.
  if (role === 'review-rail') return reviewInset;
  const top = role === 'review-rail' ? reviewInset : role === 'dock-rail' && !collapsed ? header : RAIL_METRICS.padding;
  const contentAndBottom = railHeight(count) - RAIL_METRICS.padding;
  return Math.min(top, Math.max(0, height - contentAndBottom));
}

export function railItems(role, saved = []) {
  const items = role === 'review-rail' ? [
    { id: 'files', icon: 'project', title: 'Project', target: 'files' },
    { id: 'git', icon: 'commit', title: 'Commit', target: 'git' },
  ] : role === 'dock-rail' ? [
    { id: 'branches', icon: 'vcs', title: 'Git', target: 'branches' },
    { id: 'worktrees', icon: 'worktree', title: 'Worktrees', target: 'worktrees' },
    { id: 'terminals', icon: 'terminal', title: 'Terminal', target: 'terminals' },
  ] : [];
  const byId = new Map(items.map(item => [item.id, item]));
  // The previous Git icon was called worktrees. Migrate its saved position once
  // in the displayed order, inserting the real Worktrees icon directly below it.
  if(role==='dock-rail'&&Array.isArray(saved)&&!saved.includes('branches')){
    saved=saved.flatMap(id=>id==='worktrees'?['branches','worktrees']:[id]);
  }
  return [...new Set([...(Array.isArray(saved) ? saved : []), ...items.map(item => item.id)])]
    .filter(id => byId.has(id)).map(id => byId.get(id));
}

const rotatePoint = point => ({ x: point.y, y: point.x });
const railBounds = (bounds, zoom, paddingTop) => ({ x: bounds.y + paddingTop * zoom,
  y: bounds.x, width: Math.max(0, bounds.height - (paddingTop + RAIL_METRICS.padding) * zoom), height: bounds.width });

export class RailDrag {
  constructor({ id, role, ids, zoom, position, grab, bounds, paddingTop = RAIL_METRICS.padding }) {
    this.id = id;
    this.role = role;
    this.zoom = zoom;
    this.paddingTop = paddingTop;
    this.bounds = { ...bounds };
    this.motion = new TabDrag({ kind: 'rail', id, project: role, ids,
      widths: Object.fromEntries(ids.map(key => [key, RAIL_METRICS.height])), gap: RAIL_METRICS.gap,
      zoom, position: rotatePoint(position), grab: rotatePoint(grab), bounds: railBounds(bounds, zoom, paddingTop) });
    this.update(position, bounds);
  }

  get active() { return this.motion.active; }
  get valid() { return this.motion.valid; }
  get order() { return this.motion.order; }
  get original() { return this.motion.original; }

  matches(ids, role, zoom) { return this.motion.matches(ids, role, zoom); }

  update(position, bounds = this.bounds) {
    this.bounds = { ...bounds };
    this.motion.update(rotatePoint(position), railBounds(bounds, this.zoom, this.paddingTop));
    // Keep the preview in its own rail, while an out-of-rail release cancels.
    this.left = (bounds.width / this.zoom - RAIL_METRICS.width) / 2;
    this.top = Math.max(this.paddingTop, Math.min(this.paddingTop + this.motion.left,
      bounds.height / this.zoom - RAIL_METRICS.padding - RAIL_METRICS.height));
  }

  clickedSource() {
    return this.motion.clickedSource() && this.motion.y >= this.left &&
      this.motion.y <= this.left + RAIL_METRICS.width;
  }
}
