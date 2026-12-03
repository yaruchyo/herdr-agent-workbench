// Personal rounded pane header. Keep the shipped pane mod untouched.
import { View, div, svg, image } from "gpui-kit";
import { RADIUS } from "./geometry.js";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home } from "herdr";

export default class PaneHeader extends View {
  init() { this.hovered=false; }
  button(t,id,icon,command,args) {
    return div().id(id).p(3).rounded(RADIUS.control).text_color(t.muted).cursor_pointer()
      .hover(s=>s.bg(t.hover).text_color(t.foreground))
      .on_click((_e,cx)=>{cx.stop_propagation();run(command,args);})
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }
  render() {
    const p=panes().find(p=>p.pane===props()?.pane);if(!p)return div();
    const t=theme(),pane=p.pane;
    const name=p.name||((p.program?.agent||p.program?.shell)&&p.program.name)||p.title||p.program?.name||"shell";
    const cwd=p.cwd===home()?"~":p.cwd?.startsWith(home()+"/")?"~"+p.cwd.slice(home().length):p.cwd||"";
    return h_flex().id(`workbench-pane-${pane}`).size_full().px(9).gap(8).items_center()
      .rounded(RADIUS.panel).bg(t.chrome).text_size(12)
      .on_hover((hovered,cx)=>{this.hovered=hovered;cx.notify();})
      .on_click(()=>run("pane.focus",{pane}))
      .when(p.program?.icon,e=>e.child(p.program.tint?svg(p.program.icon).size(14).flex_none().text_color(t.muted):image(p.program.icon).size(14).flex_none()))
      .child(div().flex_none().max_w(260).truncate().font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(cwd))
      .when(p.status==="working",e=>e.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(p.status==="blocked",e=>e.child(div().px(6).rounded(RADIUS.control).bg(t.blocked+"26").text_size(10).text_color(t.blocked).child("Needs you")))
      .when(p.status==="done",e=>e.child(div().size(7).rounded(RADIUS.circle).bg(t.done)))
      .when(this.hovered,e=>e
        .child(this.button(t,`ph-r-${pane}`,"split-right","pane.split",{direction:"right",pane}))
        .child(this.button(t,`ph-d-${pane}`,"split-down","pane.split",{direction:"down",pane}))
        .child(this.button(t,`ph-z-${pane}`,p.zoomed?"unzoom":"zoom","pane.zoom",{pane}))
        .child(this.button(t,`ph-x-${pane}`,"close","pane.close",{pane})));
  }
}
