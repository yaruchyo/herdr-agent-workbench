// GENERATED from ui/selection.js; run scripts/sync-workbench-ui.py after changes.
// A quiet frosted selection for navigation controls. Decorative native paint
// only: no blur, animation, layout inset, focus handle or pointer handlers.
import { div, Background, PathBuilder } from 'gpui-kit';
import { RADIUS } from './geometry.js';

const rgb = color => /^#[\da-f]{6}([\da-f]{2})?$/i.test(color || '')
  ? [1,3,5].map(i => parseInt(color.slice(i,i+2),16)) : null;
const blend = (base, light, amount) => {
  const a=rgb(base),b=rgb(light);
  return a&&b ? '#'+a.map((v,i)=>Math.round(v+(b[i]-v)*amount).toString(16).padStart(2,'0')).join('') : base;
};
const alpha = (color,value) => rgb(color) ? color.slice(0,7)+Math.round(value*255).toString(16).padStart(2,'0') : color;

export function selectionTones(t) {
  return {
    top:blend(t.selected,t.foreground,0.035),
    bottom:blend(t.selected,t.background,0.08),
    edge:alpha(t.foreground,0.08),
    highlight:alpha(t.foreground,0.15),
  };
}

export function frostedSelection(element,t,height=30) {
  const tones=selectionTones(t);
  const radius=Math.min(RADIUS.control,height/2);
  // Native paint_path is clipped to rectangular bounds, not its parent's
  // rounded div. Three pieces form the rounded shape itself: fixed-width
  // curved caps and a stretchable center. All share the same full-height
  // gradient, so variable-width tabs need no measuring or extra frame.
  const left=PathBuilder.fill().move_to(radius,0)
    .line_to(radius,height).arc_to(radius,radius,0,false,true,0,height-radius)
    .line_to(0,radius).arc_to(radius,radius,0,false,true,radius,0).close().build();
  const right=PathBuilder.fill().move_to(0,0)
    .arc_to(radius,radius,0,false,true,radius,radius).line_to(radius,height-radius)
    .arc_to(radius,radius,0,false,true,0,height).close().build();
  const rectangle=PathBuilder.fill().move_to('0%','0%').line_to('100%','0%')
    .line_to('100%','100%').line_to('0%','100%').close().build();
  const gradient=()=>Background.linear_gradient(180,tones.top,tones.bottom);
  // This must be the first child, underneath the label/icon and close control.
  // Absolute decoration does not change tab width or drag/close hit areas.
  return element.relative().rounded(radius).bg(t.selected).child(
    div().absolute().inset(0)
      .child(globalThis.window.paint_path(left,gradient()).absolute().top(0).left(0).w(radius).h_full())
      .child(globalThis.window.paint_path(rectangle,gradient()).absolute().top(0).left(radius).right(radius).h_full())
      .child(globalThis.window.paint_path(right,gradient()).absolute().top(0).right(0).w(radius).h_full())
      .child(div().absolute().inset(0).rounded(radius).border(1).border_color(tones.edge))
      .child(div().absolute().inset(0).rounded(radius).border_t(1).border_color(tones.highlight)));
}
