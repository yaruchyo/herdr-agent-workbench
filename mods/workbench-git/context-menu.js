// GENERATED from ui/context-menu.js; run scripts/sync-workbench-ui.py.
import { div } from 'gpui-kit';
import { Popup } from 'gpui-base';
import { settings } from 'herdr';

// Places one context menu per panel at the pointer. The row's secondary press
// calls open(event); the same press bubbles to the panel root, whose local
// coordinates exclude the window position on any monitor. Native Popup keeps
// the menu inside the window. Keyboard/command opens use the panel inset.
// Owners keep menu content, targets and dismissal.
export function createContextMenu(inset = 0) {
  let pending = null, point = null;
  return {
    open(event) {
      pending = event?.position || null;
      point = pending ? null : {x:inset, y:inset};
    },
    position(event, cx) {
      const at = event?.position, local = event?.local_position;
      if (!pending || !at || !local || at.x !== pending.x || at.y !== pending.y) return;
      // Popup styles use unzoomed pixels.
      const zoom = Number(settings().zoom) || 1;
      pending = null; point = {x:local.x / zoom, y:local.y / zoom};
      cx.stop_propagation(); cx.notify();
    },
    layer(id, content) {
      return Popup.new(id, div().w(0).h(0)).anchor('top_left')
        .absolute().left(point?.x || 0).top(point?.y || 0).w(0).h(0)
        .when(Boolean(content && point), e => e.content(content));
    },
  };
}
