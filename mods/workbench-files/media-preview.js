import {div,image} from 'gpui-kit';
import {h_flex,v_flex} from 'gpui-base';
import {appHome,checking,settings} from 'herdr';
import {unlink} from 'fs/promises';
import {RADIUS} from './geometry.js';
import {fileType} from './file-icons.js';
import {localImage} from './markdown.js';

export const isSvg = file => /\.svg$/i.test(file);
export const isMedia = file => /\.pdf$/i.test(file) || fileType(file)==='image';

// Only keep the current page of each visible group. SVGs use the existing
// Markdown image cache; only our own temporary PNGs are removed here.
function discard(frame) {
  if (frame?.path?.startsWith('data/workbench-editor/previews/'))
    unlink(`${appHome()}/${frame.path}`).catch(()=>{});
}

export class MediaPreview {
  constructor(file,group,actions) {
    this.file=file;this.group=group;this.actions=actions;
    this.page=1;this.zoom=1;this.width=500;this.height=400;
  }
  close() { this.closed=true;discard(this.frame); }
  load(page,cx) {
    if(checking()||this.closed||this.loading)return;
    this.loading=true;this.error=null;
    cx.spawn(async cx=>{
      try {
        const frame=isSvg(this.file) ? await localImage(this.file) :
          await this.actions.call({action:'preview',path:this.file,home:appHome(),page});
        if(this.closed){discard(frame);return;}
        discard(this.frame);this.frame=frame;this.page=frame.page||1;
      } catch(error){this.error=String(error.message||error);}
      finally {this.loading=false;if(!this.closed)cx.notify();}
    });
  }
  render(t,cx) {
    if(!this.frame&&!this.loading&&!this.error)this.load(1,cx);
    const frame=this.frame, pages=frame?.pages||1;
    const button=(id,label,enabled,action)=>div().id(`media-${this.group}-${id}`).h(24).px(7)
      .flex().items_center().rounded(RADIUS.control).text_color(enabled?t.foreground:t.dim)
      .when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{action(cx);cx.notify();})).child(label);
    const bar=h_flex().h(30).flex_none().px(6).gap(3).items_center().text_size(12).text_color(t.muted)
      .when(pages>1,e=>e.child(button('previous','‹',!this.loading&&this.page>1,cx=>this.load(this.page-1,cx)))
        .child(`${this.page} / ${pages}`).child(button('next','›',!this.loading&&this.page<pages,cx=>this.load(this.page+1,cx))))
      .child(div().flex_1()).when(this.loading,e=>e.child('Loading…'))
      .child(button('out','−',this.zoom>0.25,()=>this.zoom-=0.25))
      .child(button('fit',this.zoom===1?'Fit':`${Math.round(this.zoom*100)}% · Fit`,true,()=>this.zoom=1))
      .child(button('in','+',this.zoom<4,()=>this.zoom+=0.25))
      .child(button('refresh','↻',!this.loading,cx=>this.load(this.page,cx)));
    const viewport=div().id(`media-view-${this.group}-${this.file}-${this.page}`).flex_1().min_h(0).min_w(0).overflow_scrollbar()
      .on_size_change((size,cx)=>{
        const scale=settings().zoom||1,w=size.width/scale,h=size.height/scale;
        if(w!==this.width||h!==this.height){this.width=w;this.height=h;cx.notify();}
      });
    if(frame){
      const fit=Math.min(Math.max(1,this.width-24)/frame.width,Math.max(1,this.height-24)/frame.height);
      const scale=Math.min(1,fit)*this.zoom;
      const w=frame.width*scale,h=frame.height*scale;
      viewport.child(div().w(Math.max(this.width,w+24)).h(Math.max(this.height,h+24)).flex().items_center().justify_center()
        .child(image(frame.path).w(w).h(h).flex_none()));
    }
    return v_flex().size_full().min_w(0).min_h(0).child(bar)
      .when(Boolean(this.error),e=>e.child(div().p(10).text_size(12).text_color(t.blocked).child(this.error)))
      .child(viewport);
  }
}
