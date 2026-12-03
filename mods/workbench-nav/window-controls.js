import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { window as windowState, run, notify } from 'herdr';
import { RADIUS, CHROME } from './geometry.js';

// macOS supplies real traffic lights in windowed mode. Full screen hides them,
// so the same reserved region holds persistent controls drawn by this mod.
export class WindowControls {
  constructor() { this.pending = null; }
  cancel() { this.pending?.timer?.cancel(); this.pending = null; }
  perform(action, cx) {
    if (this.pending) return;
    if (action === 'close') { run('window.close', {}); return; }
    if (action === 'zoom') { run('window.maximize', {}); return; }
    const full = windowState()?.fullscreen;
    if (action === 'fullscreen') { globalThis.window.toggle_fullscreen(); return; }
    if (action !== 'minimize') return;
    if (!full) { run('window.minimize', {}); return; }
    // AppKit cannot minimize a full-screen window. Wait for the native exit
    // transition rather than guessing its animation duration or toggling twice.
    const pending = this.pending = { started: Date.now(), timer: null };
    globalThis.window.toggle_fullscreen();
    const check = cx => {
      if (this.pending !== pending) return;
      if (!windowState()?.fullscreen) {
        this.pending = null; run('window.minimize', {}); cx.notify(); return;
      }
      if (Date.now() - pending.started > 5000) {
        this.pending = null;
        notify({title:'Could not minimize',body:'The window did not leave full screen.',level:'error'});
        cx.notify(); return;
      }
      pending.timer = cx.timer.after(100, check);
    };
    pending.timer = cx.timer.after(100, check); cx.notify();
  }
  render(t, state = windowState()) {
    const mac = state?.platform === 'macos';
    const custom = mac ? state.fullscreen : Boolean(state?.buttons);
    const area = h_flex().id('workbench-window-controls').w(CHROME.windowControlsWidth).h_full().flex_none()
      .pl(CHROME.windowControlsInset).items_center();
    if (!custom) return area;
    const entries = [
      {id:'close',label:'Close window',color:t.ansi9,glyph:'×'},
      {id:'minimize',label:'Minimize window',color:t.ansi11,glyph:'−'},
      {id:mac?'fullscreen':'zoom',label:mac?'Exit full screen':state?.maximized?'Restore window':'Maximize window',color:t.ansi10,glyph:mac?'↙':'□'},
    ];
    return area.children(entries.map(item => div().id(`window-control-${item.id}`).size(CHROME.windowControlHitSize)
      .flex_none().flex().items_center().justify_center().cursor_pointer().role('button').accessibility_label(item.label).tooltip(item.label)
      .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
      .on_click((_e,cx)=>{cx.stop_propagation();this.perform(item.id,cx);})
      .child(div().size(CHROME.windowControlSize).rounded(RADIUS.circle).bg(item.color).text_color(item.color)
        .flex().items_center().justify_center().text_size(11).line_height('14px')
        .hover(e=>e.text_color(t.background)).child(item.glyph))));
  }
}
