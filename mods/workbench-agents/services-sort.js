// Scoped lists of real elements, using the same retained native motion as agent
// rows and terminal tabs. A group moves with its children; an inner drag stays
// in its own group. Natural content sizes include expanded details.
import { div } from 'gpui-kit';
import { ScrollHandle } from 'gpui-base';
import { focused, run, settings, window, theme } from 'herdr';
import { TabDrag, tabSlots } from './tab-drag.js';
import { tabMotion } from './tab-motion.js';
import { mergeServiceOrder } from './services-order.js';

export class ServicesSort {
  constructor({read, write, visible, blocked}, cx) {
    Object.assign(this, {read, write, visible, blocked});
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.scopes = new Map();
    this.heights = new Map();
    this.drag = null;
    this.dragged = false;
  }

  // Reconcile against current model on every render, including stopped/removed
  // rows, regrouping and a second view saving a new order during this drag.
  sync(scopes, cx) {
    const previous = this.scopes;
    this.scopes = new Map(scopes.map(({key, ids}) => [key, {ids, bounds:previous.get(key)?.bounds}]));
    if (this.drag && !this.valid()) this.cancel(cx);
  }

  sizeKey(scope, id) { return JSON.stringify([scope, id]); }
  widths(scope) {
    return Object.fromEntries((this.scopes.get(scope)?.ids || []).map(id => [id, this.heights.get(this.sizeKey(scope, id)) || 30]));
  }
  measure(scope, id, height, cx) {
    if (!Number.isFinite(height) || height <= 0) return;
    const key = this.sizeKey(scope, id), old = this.heights.get(key);
    if (old !== undefined && Math.abs(old - height) < 0.5) return;
    this.heights.set(key, height);
    if (this.drag && !this.valid()) this.cancel(cx);
    cx.notify();
  }

  valid() {
    const d = this.drag, scope = d && this.scopes.get(d.project);
    return Boolean(d && scope && this.visible() && !this.blocked() && window()?.active !== false &&
      d.matches(scope.ids, d.project, settings().zoom || 1) &&
      scope.ids.every(id => Math.abs(d.widths[id] - this.widths(d.project)[id]) < 0.5));
  }

  start(scopeKey, id, event, cx) {
    cx.stop_propagation();
    this.cancel(cx);
    this.dragged = false;
    const scope = this.scopes.get(scopeKey), zoom = settings().zoom || 1;
    if (!scope || scope.ids.length < 2 || !scope.ids.includes(id) || !scope.bounds || !event.position || this.blocked()) return;
    // Avoid starting with guessed heights, or with boxes from before a scroll.
    if (scope.ids.some(key => !this.heights.has(this.sizeKey(scopeKey, key)))) return;
    const widths = this.widths(scopeKey), slot = tabSlots(scope.ids, widths, 0).find(s => s.id === id);
    const bounds = {...scope.bounds};
    this.drag = new TabDrag({axis:'vertical', kind:'services', id, project:scopeKey, ids:scope.ids,
      widths, gap:0, zoom, position:event.position, bounds, itemHeight:bounds.width / zoom,
      grab:{x:0, y:(event.position.y - bounds.y) / zoom - slot.left}});
    Object.assign(this.drag, {origin:bounds, scroll:this.scroll.offset().y, focus:focused()});
  }

  update(event, cx) {
    this.viewport = event.bounds || this.viewport;
    if (!this.drag) return;
    if ((event.pressed_button !== 'left' && event.button !== 'left') || !this.valid()) { this.cancel(cx); return; }
    const d = this.drag, wasActive = d.active, p = event.position, v = this.viewport;
    const bounds = {...d.origin, y:d.origin.y + (d.scroll - this.scroll.offset().y) * d.zoom};
    d.update(p, bounds);
    if (v && (p.x < v.x || p.x > v.x + v.width || p.y < v.y || p.y > v.y + v.height)) d.valid = false;
    if (d.active && !wasActive) { this.dragged = true; this.focus.focus(); }
    if (d.active) cx.notify();
  }

  finish(event, cx) {
    this.update(event, cx);
    const d = this.drag;
    if (d?.active && d.valid && d.order.some((id, i) => id !== d.original[i])) {
      const merged = mergeServiceOrder(this.read(d.project), d.original, d.order);
      if (merged) {
        // Save on release. The same retained elements now spring into these
        // positions; no extra preview, timer or second animation controller.
        this.write(d.project, merged);
        this.scopes.get(d.project).ids = [...d.order];
      }
    }
    this.cancel(cx);
  }

  cancel(cx) {
    const d = this.drag;
    this.drag = null;
    if (d?.active && this.focus.is_focused() && window()?.active !== false &&
        focused()?.terminal === d.focus?.terminal && d.focus?.pane) run('pane.focus', {pane:d.focus.pane});
    if (d) cx.notify();
  }

  strip(key, items, renderItem) {
    const scope = this.scopes.get(key), byId = new Map(items.map(item => [item.id, item]));
    const d = this.drag?.project === key && this.drag.active ? this.drag : null;
    const order = d?.order || scope.ids, widths = this.widths(key), slots = tabSlots(order, widths, 0);
    const painted = [...slots.filter(s => s.id !== d?.id), ...slots.filter(s => s.id === d?.id)];
    return div().id(`services-strip-${key}`).relative().w_full().flex_none().h(slots.reduce((sum, s) => sum + s.width, 0))
      .on_window_mouse_move(event => { if (this.scopes.has(key)) this.scopes.get(key).bounds = event.bounds; })
      .children(painted.map(slot => tabMotion({id:`services-motion-${this.sizeKey(key, slot.id)}`, left:0,
        top:d?.id === slot.id ? d.left : slot.left, height:slot.width, held:d?.id === slot.id, fill:true,
        child:div().id(`services-natural-${this.sizeKey(key, slot.id)}`).w_full().self_start().flex_none()
          .on_size_change((size, cx) => this.measure(key, slot.id, size.height, cx))
          .child(renderItem(byId.get(slot.id), (event, cx) => this.start(key, slot.id, event, cx)))})))
      .when(Boolean(d?.valid), e => e.child(div().absolute().left(0).w(2).top(slots.find(s => s.id === d.id).left)
        .h(widths[d.id]).bg(theme().muted)));
  }

  viewportElement(element) {
    return element.track_scroll(this.scroll).track_focus(this.focus)
      .on_window_mouse_move((event, cx) => this.update(event, cx))
      .on_window_mouse_up('left', (event, cx) => this.finish(event, cx))
      .on_scroll_wheel((_event, cx) => {
        for (const scope of this.scopes.values()) scope.bounds = null;
        if (this.drag) cx.notify();
      })
      .on_size_change((_size, cx) => this.cancel(cx))
      .on_key_down((event, cx) => { if (event.key === 'escape' && this.drag) { cx.stop_propagation(); this.cancel(cx); } });
  }

  close() { this.drag = null; this.scroll.release(); this.focus.release?.(); }
}
