import {div,svg,PathBuilder} from 'gpui-kit';
import {h_flex,v_flex,Textarea} from 'gpui-base';
import {settings,shared,setShared,window} from 'herdr';
import {RADIUS} from './geometry.js';
import {SplitEditor} from './split-editor.js';
import {SplitModel,clamp,opposite,textWindow,thumb,columnRanges,clipHighlight} from './split-model.js';
import {DiffHighlights,blockKind,connectorLayout} from './split-highlights.js';

const GUTTER=54,CENTER=40,BAR=10,LINE=20;
const PREF='agent-workbench.diff-sync';
const icon=name=>svg(`mods/workbench-nav/icons/${name}.svg`).size(14);
const color=(kind,t)=>kind==='inserted'?t.ansi2:kind==='deleted'?t.muted:t.ansi4;
const tone=(block,t)=>color(blockKind(block),t);
// Element backgrounds accept color strings; paint_path also accepts these.
const tint=(value,opacity)=>{
  if(!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value))return value;
  const alpha=value.length===9?parseInt(value.slice(7),16):255;
  return value.slice(0,7)+Math.round(alpha*opacity).toString(16).padStart(2,'0');
};
const zoom=()=>Number(settings().zoom)||1;

// Two original, bounded GPUI viewports. Only visible rows/columns are rendered;
// scrollbar thumbs and trackpad events share the same pixel-offset controller.
export class SplitView {
  constructor(host){this.host=host;this.editor=new SplitEditor(this);this.cache=new Map();this.width=800;this.height=300;this.charWidth=7.2;this.active='R';}
  enabled(){return this.host.layout==='split';}
  key(){const h=this.host;return JSON.stringify([h.workspace?.context,h.selected,h.stagedView]);}
  detail(){return (this.editor.active()&&this.editor.draft)||this.host.details.get(this.host.selected);}
  current(){return this.enabled()&&this.model&&this.context===this.key()&&this.model.detail===this.detail();}
  sync(){
    const h=this.host,detail=this.detail(),key=this.key();
    if(!detail){this.model=null;this.drag=null;this.context=key;return;}
    let model=this.cache.get(key);
    if(!model){model=new SplitModel(detail);this.cache.set(key,model);}
    else if(model.detail.token!==detail.token||model.detail.stagedView!==detail.stagedView){
      const anchors=Object.fromEntries(['L','R'].map(side=>[side,model.projections[side].lineForRow(model.offsets[side].y/LINE)]));
      model.detail=detail;model.expanded.clear();model.rebuild();
      for(const side of ['L','R'])model.offsets[side].y=model.projections[side].rowForLine(anchors[side])*LINE;
      h.copySelection=null;this.drag=null;
    }else model.detail=detail;
    if(this.context!==key){this.drag=null;this.pressedRevert=null;this.active=model.active;}
    if(!model.highlights||model.highlights.detail.token!==detail.token||model.highlights.detail.stagedView!==detail.stagedView)
      model.highlights=new DiffHighlights(detail,{L:model.projections.L.lines,R:model.projections.R.lines});
    this.context=key;this.model=model;this.dimensions();
    if(this.cache.size>8)for(const old of this.cache.keys())if(old!==key){this.cache.delete(old);break;}
  }
  dimensions(){
    if(!this.model)return;
    this.model.width=Math.max(1,(this.width-CENTER)/2-GUTTER-BAR);
    this.model.height=Math.max(1,this.height-BAR);this.model.charWidth=this.charWidth;this.model.constrain();
  }
  syncEnabled(){return shared(PREF)!==false;}
  scroll(side,x,y,cx){if(!this.current())return;this.model.blockIndex=null;this.model.scroll(side,x,y,this.syncEnabled());this.active=side;cx.notify();}
  wheel(side,event,cx){
    if(!this.current())return;
    let dx=event.delta_lines?event.delta_lines.x*this.charWidth:event.delta.x/zoom();
    let dy=event.delta_lines?event.delta_lines.y*LINE:event.delta.y/zoom();
    if(event.modifiers?.shift&&Math.abs(dx)<0.01){dx=dy;dy=0;}
    const p=this.model.offsets[side];this.scroll(side,p.x-dx,p.y-dy,cx);cx.stop_propagation();
  }
  measure(size,cx){
    const w=size.width/zoom(),h=size.height/zoom();
    if(Math.abs(w-this.width)<0.5&&Math.abs(h-this.height)<0.5)return;
    this.width=w;this.height=h;this.drag=null;this.dimensions();cx.notify();
  }
  move(event,cx){
    const drag=this.drag;if(!drag)return;
    if(!this.current()||drag.context!==this.context||drag.token!==this.model.detail.token||drag.zoom!==zoom()||window()?.active===false||event.pressed_button!=='left'||this.host.shown?.()===false){
      this.drag=null;cx.notify();return;
    }
    if(drag.kind==='bar'){
      const delta=(event.position[drag.axis]-drag.position)/drag.zoom;
      const value=clamp(drag.offset+delta*drag.max/Math.max(1,drag.travel),0,drag.max);
      const p=this.model.offsets[drag.side];this.scroll(drag.side,drag.axis==='x'?value:p.x,drag.axis==='y'?value:p.y,cx);
    }else{
      const p=this.model.offsets[drag.side],height=this.model.height;
      const y=(event.position.y-drag.top)/drag.zoom;
      if(y<0||y>height)this.scroll(drag.side,p.x,p.y+(y<0?-LINE:LINE),cx);
      const projection=this.model.projections[drag.side];
      const trailing=drag.kind==='edit'&&this.editor.starts.length>projection.lines.length;
      const index=clamp(Math.floor((clamp(y,0,height-1)+p.y)/LINE),0,projection.length-(trailing?0:1));
      const row=projection.at(index);
      if(drag.kind==='edit'){
        if(!this.editor.active()||row?.kind==='fold')return;
        const x=((event.position.x-drag.left)/drag.zoom+p.x)/this.charWidth;
        this.editor.select(drag.start,this.editor.position(row?.line??projection.lines.length,x),cx);
      }else if(row?.kind==='line'){this.host.copySelection={side:drag.side,start:drag.start,end:row.line+1};cx.notify();}
    }
  }
  release(event,cx){if(this.drag){this.move({...event,pressed_button:'left'},cx);this.drag=null;cx.notify();}}
  startSelection(side,row,event,cx){
    if(!this.current())return;
    this.active=side;this.model.active=side;cx.stop_propagation();
    const local=(event.local_position?.x||0)/zoom();
    if(side==='R'&&local>=GUTTER&&this.editor.available(this.model.detail)&&!this.host.busy){
      const left=event.position.x-(local-GUTTER)*zoom();
      const top=event.position.y-(event.local_position?.y||0)-(row.row*LINE-this.model.offsets.R.y)*zoom();
      const start=this.editor.start(row.line,(local-GUTTER+this.model.offsets.R.x)/this.charWidth,event,cx);
      if(start!=null)this.drag={kind:'edit',side,start,top,left,zoom:zoom(),context:this.context,token:this.model.detail.token};
      return;
    }
    this.host.diffFocus.focus();
    const prior=this.host.copySelection,start=event.modifiers?.shift&&prior?.side===side?prior.start:row.line+1;
    this.host.copySelection={side,start,end:row.line+1};
    // Derive the pane top from this row's window-relative bounds.
    const top=event.position.y-(event.local_position?.y||0)-(row.row*LINE-this.model.offsets[side].y)*zoom();
    this.drag={kind:'selection',side,start,top,zoom:zoom(),context:this.context,token:this.model.detail.token};cx.notify();
  }
  rowMenu(side,row,event,cx){
    if(!this.current())return;
    this.active=side;this.host.diffFocus.focus();
    const s=this.host.copySelection;
    if(!s||s.side!==side||row.line+1<Math.min(s.start,s.end)||row.line+1>Math.max(s.start,s.end))this.host.copySelection={side,start:row.line+1,end:row.line+1};
    this.host.changeMenu(row.block?{path:this.host.selected,block:row.block.id}:null,cx,event);
  }
  addComment(side,line,cx){
    const row=this.model.projections[side].lines[line];
    if(row==null)return;
    this.host.openDraft({path:this.host.selected,side,line:line+1,code:row.trim().slice(0,200)},cx);
  }
  keyDown(event,cx){
    if(!this.current())return;
    const p=this.model.offsets[this.active],key=event.key;
    if(event.keystroke==='cmd-c'&&this.host.copySelection){this.host.copyLines(cx);cx.stop_propagation();return;}
    if(key==='escape'){this.drag=null;this.host.copySelection=null;cx.notify();return;}
    if(event.keystroke==='cmd-a'){
      const end=this.model.projections[this.active].lines.length;
      this.host.copySelection=end?{side:this.active,start:1,end}:null;cx.stop_propagation();cx.notify();return;
    }
    const delta={up:[0,-LINE],down:[0,LINE],left:[-40,0],right:[40,0],pageup:[0,-this.model.height*0.9],pagedown:[0,this.model.height*0.9]}[key];
    if(delta){this.scroll(this.active,p.x+delta[0],p.y+delta[1],cx);cx.stop_propagation();}
    else if(key==='home'||key==='end'){this.scroll(this.active,p.x,key==='home'?0:this.model.max(this.active,'y'),cx);cx.stop_propagation();}
  }
  jump(by,cx,first=false){
    this.sync();if(!this.current())return;
    const m=this.model,side=this.active;
    let index=first?0:m.blockIndex==null?-1:m.blockIndex+by;
    if(!first&&m.blockIndex==null){
      const anchor=m.projections[side].lineForRow((m.offsets[side].y+m.height/3)/LINE);
      const line=b=>side==='L'?b.oldStart:b.newStart;
      index=by>0?m.detail.blocks.findIndex(b=>line(b)>anchor+0.01):m.detail.blocks.findLastIndex(b=>line(b)<anchor-0.01);
    }
    m.showBlock(index);this.host.diffFocus.focus();cx.notify();
  }
  toggleSync(cx){
    const next=!this.syncEnabled();setShared(PREF,next);
    if(next&&this.current()){
      const m=this.model,p=m.offsets[this.active];
      // Re-align on the nearest change only if one exists near this viewport.
      m.blockIndex=null;const peer=opposite(this.active);m.offsets[peer].x=clamp(p.x,0,m.max(peer,'x'));
      m.scroll(this.active,p.x,Math.min(m.max(this.active,'y'),p.y+0.01),true);
    }
    cx.notify();
  }
  toggleContext(cx){
    if(!this.current())return;
    const m=this.model,anchors=Object.fromEntries(['L','R'].map(side=>[side,m.projections[side].lineForRow(m.offsets[side].y/LINE)]));
    m.collapse=!m.collapse;m.rebuild();for(const side of ['L','R'])m.offsets[side].y=m.projections[side].rowForLine(anchors[side])*LINE;
    m.constrain();cx.notify();
  }
  button(id,label,tip,action,t,enabled=true){
    return div().id(id).h(24).px(5).flex_none().flex().items_center().rounded(RADIUS.control).text_size(11)
      .text_color(enabled?t.muted:t.dim).tooltip(tip)
      .when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>action(cx))).child(label);
  }
  scrollbar(side,axis,t){
    const m=this.model,vertical=axis==='y',track=vertical?m.height:m.width,viewport=track,offset=m.offsets[side][axis];
    const metric=thumb(offset,viewport,m.extent(side,axis),track);
    const start=(event,cx,onThumb)=>{
      if(!this.current())return;
      cx.stop_propagation();this.host.diffFocus.focus();
      if(!onThumb){
        const local=(event.local_position?.[axis]||0)/zoom(),value=clamp((local-metric.size/2)/Math.max(1,metric.travel)*metric.max,0,metric.max),p=m.offsets[side];
        this.scroll(side,vertical?p.x:value,vertical?value:p.y,cx);
      }
      this.drag={kind:'bar',side,axis,position:event.position[axis],offset:m.offsets[side][axis],max:metric.max,travel:metric.travel,zoom:zoom(),context:this.context,token:m.detail.token};
    };
    return div().id(`split-bar-${side}-${axis}`).absolute().bg(t.background)
      .when(vertical,e=>e.top(0).right(0).w(BAR).h(track)).when(!vertical,e=>e.left(GUTTER).bottom(0).h(BAR).w(track))
      .when(metric.max>0,e=>e.on_mouse_down('left',(event,cx)=>start(event,cx,false))
        .child(div().id(`split-thumb-${side}-${axis}`).absolute().rounded(RADIUS.detail).bg(t.input).hover(s=>s.bg(t.muted))
          .when(vertical,e=>e.left(2).top(metric.position).w(6).h(metric.size)).when(!vertical,e=>e.top(2).left(metric.position).h(6).w(metric.size))
          .on_mouse_down('left',(event,cx)=>start(event,cx,true))));
  }
  pane(side,t){
    const m=this.model,p=m.offsets[side],projection=m.projections[side],paneWidth=(this.width-CENTER)/2;
    const editable=side==='R'&&this.editor.available(m.detail);
    const extra=editable&&(!m.detail.newText||m.detail.newText.endsWith('\n'))?1:0;
    const first=Math.max(0,Math.floor(p.y/LINE)),last=Math.min(projection.length+extra,Math.ceil((p.y+m.height)/LINE)+1),rows=[];
    for(let i=first;i<last;i++){
      const row=projection.at(i)||{kind:'line',line:projection.lines.length,row:i,text:''},top=i*LINE-p.y;
      if(row.kind==='fold'){
        rows.push(div().id(`split-fold-${side}-${row.id}`).absolute().left(0).top(top).w(paneWidth-BAR).h(LINE).px(8).flex().items_center().text_size(11).text_color(t.dim)
          .cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{m.expand(row.id);m.blockIndex=null;cx.notify();}).child(`⋯ ${row.count} unchanged lines`));continue;
      }
      const selection=this.host.copySelection,selected=selection?.side===side&&row.line+1>=Math.min(selection.start,selection.end)&&row.line+1<=Math.max(selection.start,selection.end);
      const segment=textWindow(row.text,Math.floor(p.x/this.charWidth),Math.ceil(m.width/this.charWidth)+3);
      const highlight=m.highlights.line(side,row.line,row.block),inline=[];
      if(highlight?.spans.length){
        highlight.columns??=columnRanges(row.text,highlight.spans);
        for(const span of highlight.columns){
          const rect=clipHighlight(span,p.x,m.width,this.charWidth);if(!rect||!rect.width)continue;
          inline.push(div().id(`split-inline-${side}-${row.line}-${span.start}`).absolute().left(GUTTER+rect.left).top(1).w(rect.width).h(LINE-2).bg(tint(color(span.kind,t),0.38)));
        }
      }
      rows.push(div().id(`split-line-${side}-${row.line}`).absolute().left(0).top(top).w(paneWidth-BAR).h(LINE)
        .on_mouse_down('left',(event,cx)=>this.startSelection(side,row,event,cx))
        .on_mouse_down('right',(event,cx)=>this.rowMenu(side,row,event,cx))
        .when(Boolean(highlight&&row.block&&highlight.kind!=='equal'&&highlight.kind!==blockKind(row.block)),e=>e
          .child(div().absolute().inset_0().bg(tint(color(highlight.kind,t),0.16))))
        .children(inline)
        .when(selected,e=>e.child(div().absolute().inset_0().bg(t.selection)))
        .child(div().absolute().left(0).top(0).w(GUTTER-4).h(LINE).pr(6).text_right().text_color(t.dim).child(String(row.line+1)))
        .child(div().absolute().left(GUTTER).top(0).w(m.width).h(LINE).overflow_hidden()
          .when(Boolean(editable),e=>e.cursor_text().children(this.editor.paint(row.line,t)))
          .child(div().absolute().left(segment.column*this.charWidth-p.x).top(0).h(LINE).whitespace_nowrap().child(segment.text||' ')))
        .child(div().id(`split-comment-${side}-${row.line}`).absolute().left(GUTTER-17).top(2).w(14).h(16).text_color(t.muted).opacity(0)
          .hover(e=>e.opacity(1).bg(t.hover)).cursor_pointer().tooltip('Comment on this line')
          .on_mouse_down('left',(_e,cx)=>cx.stop_propagation()).on_click((_e,cx)=>this.addComment(side,row.line,cx)).child('+')));
    }
    const backgrounds=[],marks=[];
    for(const block of m.detail.blocks){
      const r=m.range(block,side),empty=(side==='L'?block.oldCount:block.newCount)===0,paint=tone(block,t);
      if(r.bottom<0||r.top>m.height)continue;
      if(empty)marks.push(div().absolute().left(GUTTER-3).top(clamp(r.top,0,m.height-1)).w(m.width+3).h(1).bg(paint));
      else{
        const top=Math.max(0,r.top),height=Math.max(1,Math.min(m.height,r.bottom)-top);
        backgrounds.push(div().id(`split-block-${side}-${block.id}`).absolute().left(0).top(top).w(paneWidth-BAR).h(height)
          .bg(tint(paint,blockKind(block)==='modified'?0.13:0.18)));
        marks.push(div().absolute().left(GUTTER-3).top(top).w(2).h(height).bg(paint));
      }
    }
    return div().id(`split-pane-${side}`).w(paneWidth).h_full().flex_none().relative().overflow_hidden().bg(t.background)
      .on_scroll_wheel((event,cx)=>{m.blockIndex=null;this.wheel(side,event,cx);})
      .child(div().absolute().top(0).left(0).w(paneWidth-BAR).h(m.height).overflow_hidden().children(backgrounds).children(rows).children(marks))
      .child(this.scrollbar(side,'x',t)).child(this.scrollbar(side,'y',t));
  }
  connectors(t){
    const m=this.model,shapes=[],buttons=[];
    for(const block of m.detail.blocks){
      const l=m.range(block,'L'),r=m.range(block,'R');
      if(Math.max(l.bottom,r.bottom)<0||Math.min(l.top,r.top)>m.height)continue;
      // Limit off-screen coordinates without inventing empty rows on either side.
      const limit=y=>clamp(y,-m.height,2*m.height),a=limit(l.top),b=limit(r.top),c=limit(l.bottom),d=limit(r.bottom);
      const fill=PathBuilder.fill().move_to(0,a).cubic_bezier_to(CENTER,b,CENTER*0.4,a,CENTER*0.6,b)
        .line_to(CENTER,d).cubic_bezier_to(0,c,CENTER*0.6,d,CENTER*0.4,c).close().build();
      shapes.push(globalThis.window.paint_path(fill,tint(tone(block,t),0.18)).absolute().inset_0());
      for(const [left,right] of [[a,b],[c,d]]){
        const path=PathBuilder.stroke(1).move_to(0,left).cubic_bezier_to(CENTER,right,CENTER*0.4,left,CENTER*0.6,right).build();
        shapes.push(globalThis.window.paint_path(path,tone(block,t)).absolute().inset_0());
      }
      const action=connectorLayout(l,r,m.height);
      if(action&&!this.host.stagedView&&!this.editor.draft){
        const captured={path:this.host.selected,block:block.id,token:m.detail.token,context:this.context};
        buttons.push(div().id(`split-revert-${block.id}`).absolute().left((CENTER-26)/2).top(action.top).w(26).h(action.height)
          .flex().items_center().justify_center().rounded(RADIUS.detail).bg(t.background)
          .text_color(this.host.busy||this.host.detailLoading?t.dim:t.foreground).tooltip('Restore this block from the original version')
          .when(!this.host.busy&&!this.host.detailLoading,e=>e.cursor_pointer().hover(s=>s.bg(t.hover))
            .on_mouse_down('left',(_e,cx)=>{this.pressedRevert=captured;cx.stop_propagation();})
            .on_click((_e,cx)=>{
            const pressed=this.pressedRevert;this.pressedRevert=null;
            if(pressed?.path===captured.path&&pressed.block===captured.block&&pressed.token===captured.token&&this.current()&&captured.context===this.context&&this.host.details.get(captured.path)?.token===captured.token)this.host.revertBlock(captured,cx);
          })).child(icon('right')));
      }
    }
    return div().w(CENTER).h_full().flex_none().relative().overflow_hidden().bg(t.background).children(shapes).children(buttons);
  }
  comments(t){
    const h=this.host,comments=(h.comments||[]).filter(c=>c.path===h.selected),draft=h.draft?.path===h.selected?h.draft:null;
    if(!draft&&!comments.length)return null;
    return v_flex().h(draft?170:Math.min(140,comments.length*28+8)).flex_none().min_h(0).p(4).gap(4).bg(t.background)
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().children(comments.map(c=>h_flex().h(26).flex_none().gap(6)
        .child(this.button(`diff-comment-${c.id}`,`${c.side||''}${c.line||''} · ${c.text}`,'Edit comment',cx=>h.openDraft(c,cx),t))
        .child(this.button(`diff-comment-delete-${c.id}`,'×','Delete comment',cx=>h.deleteComment(c.id,cx),t)))))
      .when(Boolean(draft),e=>e.child(div().h(72).flex_none().border_1().border_color(t.input).rounded(RADIUS.control).p(6)
        .child(Textarea.new(h.commentInput).size_full().text_size(12)))
        .child(h_flex().h(26).flex_none().gap(6).child(this.button('split-comment-save','Save comment','Save comment',cx=>h.saveDraft(cx),t,Boolean(h.commentText.trim())))
          .child(this.button('split-comment-cancel','Cancel','Cancel comment',cx=>h.cancelDraft(cx),t))));
  }
  render(t){
    this.sync();const h=this.host,m=this.model;
    if(!m)return div().flex_1().min_h(0).p(12).text_color(t.dim).child(h.detailError||(h.selected?'Loading diff…':''));
    if(this.drag&&(this.drag.zoom!==zoom()||window()?.active===false))this.drag=null;
    const controls=h_flex().h(26).flex_none().gap(4).items_center()
      .child(this.button('split-prev','↑','Previous change (Shift+F7)',cx=>this.jump(-1,cx),t))
      .child(this.button('split-next','↓','Next change (F7)',cx=>this.jump(1,cx),t))
      .child(this.button('split-sync',this.syncEnabled()?'Sync ✓':'Sync','Synchronize scrolling',cx=>this.toggleSync(cx),t))
      .child(this.button('split-context',m.collapse?'Expand context':'Collapse context','Show or fold unchanged lines',cx=>this.toggleContext(cx),t))
      .child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child(`${m.detail.blocks.length} ${m.detail.blocks.length===1?'change':'changes'}`));
    return v_flex().id('split-diff').flex_1().min_h(0).min_w(0).bg(t.background)
      .child(controls)
      .when(Boolean(this.editor.active()&&this.editor.doc.conflict),e=>e.child(h_flex().h(26).gap(6).items_center()
        .child(div().text_size(11).child('File changed on disk'))
        .child(this.button('split-reload','Reload disk version','Discard the draft',cx=>this.editor.resolve('reload',cx),t))
        .child(this.button('split-keep','Keep my version','Replace the disk version',cx=>this.editor.resolve('keep',cx),t))))
      .child(div().id('split-diff-viewport').flex_1().min_h(0).relative().overflow_hidden()
        .font_family(settings().font_family??'JetBrains Mono').text_size(12).line_height(`${LINE}px`).text_color(t.foreground)
        .track_focus(h.diffFocus).on_key_down((event,cx)=>{if(!this.editor.focused)this.keyDown(event,cx);})
        .when(Boolean(this.editor.active()),e=>e.child(this.editor.input()))
        .on_size_change((size,cx)=>this.measure(size,cx))
        .on_window_mouse_move((event,cx)=>this.move(event,cx)).on_window_mouse_up('left',(event,cx)=>this.release(event,cx))
        .child(div().absolute().top(0).left(0).opacity(0).whitespace_nowrap().child('MMMMMMMMMM')
          .on_size_change((size,cx)=>{const w=size.width/zoom()/10;if(w>1&&Math.abs(w-this.charWidth)>0.01){this.charWidth=w;this.dimensions();cx.notify();}}))
        .child(h_flex().absolute().inset_0().children([this.pane('L',t),this.connectors(t),this.pane('R',t)])))
      .when(Boolean(h.draft?.path===h.selected||(h.comments||[]).some(c=>c.path===h.selected)),e=>e.child(this.comments(t)));
  }
}
