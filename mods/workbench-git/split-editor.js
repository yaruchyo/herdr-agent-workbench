import {EditorState,Editor} from 'gpui-base';
import {div} from 'gpui-kit';
import {checking,readTextFile,writeTextFile,setShared} from 'herdr';
import {Documents} from './documents.js';
import {columns,clamp} from './split-model.js';

// Keep unaffected hunks while typing. The next Git snapshot supplies exact
// block boundaries and is the only source of tokens for rollback operations.
const lines=text=>text.match(/[^\n]*\n|[^\n]+$/g)||[];
export function editBlocks(detail,text){
  const before=lines(detail.newText),after=lines(text),base=lines(detail.oldText);
  let start=0,end=before.length,delta=after.length-end;
  while(start<end&&before[start]===after[start])start++;
  while(end>start&&end+delta>start&&before[end-1]===after[end+delta-1])end--;
  const left=[],right=[];
  let offset=0,tail=base.length-before.length;
  for(const b of detail.blocks){
    const stop=b.newStart+b.newCount;
    if(stop<start){left.push(b);offset=b.oldStart+b.oldCount-stop;}
    else if(b.newStart>end){
      if(!right.length)tail=b.oldStart-b.newStart;
      right.push({...b,newStart:b.newStart+delta});
    }else{start=Math.min(start,b.newStart);end=Math.max(end,stop);}
  }
  let a=start+offset,b=end+tail,c=start,d=end+delta;
  while(a<b&&c<d&&base[a]===after[c]){a++;c++;}
  while(a<b&&c<d&&base[b-1]===after[d-1]){b--;d--;}
  if(a<b||c<d)left.push({id:'draft',oldStart:a,oldCount:b-a,newStart:c,newCount:d-c});
  return left.concat(right);
}

export function offsetAt(text,column,hitCell=false){
  let index=0,x=0;
  for(const ch of text){
    const width=ch==='\t'?4-x%4:columns(ch);
    if(column<x+(hitCell?width:width/2)||ch==='\r')break;
    x+=width;index+=ch.length;
  }
  return index;
}

// Native editing owns keyboard input, undo, IME and clipboard. Paint its UTF-16
// selection in the same projected coordinates as the diff, including folds.
export class SplitEditor {
  constructor(view){
    this.view=view;this.host=view.host;
    this.docs=new Documents({read:readTextFile,write:writeTextFile,storage:globalThis.localStorage});
  }
  available(detail){
    const h=this.host;
    const file=h.workspace?.file(h.selected)||h.byPath.get(h.selected);
    return Boolean(detail?.editable&&!h.stagedView&&!detail.stagedView&&!h.on&&h.root&&file&&!file.member?.on);
  }
  file(){
    const h=this.host,f=h.workspace?.file(h.selected)||h.byPath.get(h.selected);
    return `${f?.member?.cwd||h.root}/${f?.rawPath||h.selected}`;
  }
  active(){return this.doc&&this.key===this.view.key()&&this.view.enabled()&&this.doc.file===this.file();}
  bind(detail,cx){
    if(!this.available(detail)||checking())return;
    const file=this.file(),doc=this.docs.open(file);
    if(!doc.loaded)this.docs.load(doc,detail.newText);
    if(!doc.loaded){this.host.note=doc.error;return;}
    this.doc=doc;this.key=this.view.key();this.source=detail;
    this.state=EditorState.new({value:doc.text,line_numbers:false,folding:false,soft_wrap:false,tab_size:4,hard_tabs:/^\t/m.test(doc.text)});
    const state=this.state;
    state.on('change',(_e,cx)=>{if(state===this.state)this.capture(cx);});
    state.on('blur',(_e,cx)=>{if(state===this.state){this.focused=false;this.flush(cx);cx.notify();}});
    this.index();this.preview(detail);
  }
  index(){
    const text=this.doc.text;this.starts=[0];
    for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))this.starts.push(i+1);
  }
  preview(detail){
    const text=this.doc.text;
    this.draft=text===detail.newText?null:{...detail,newText:text,blocks:editBlocks(detail,text),token:`draft:${this.doc.revision}:${detail.token}`};
  }
  snapshot(detail,cx){
    if(!this.active())return;
    this.capture(cx);
    const doc=this.doc;
    if(!this.available(detail)||(!doc.saving&&!this.docs.dirty(doc)&&doc.base!==detail.newText)){
      this.leave(cx);return;
    }
    this.source=detail;this.preview(detail);
  }
  capture(cx){
    if(!this.state)return;
    const text=this.state.value(),doc=this.doc;
    if(text!==doc.text){
      this.docs.edit(doc,text);this.index();this.preview(this.source);
      this.pending?.cancel();this.pending=cx.timer.after(500,cx=>this.flush(cx));
      if(this.active()){this.view.sync();this.selection(cx,true);}
      cx.notify();
    }
  }
  flush(cx){
    this.capture(cx);this.pending?.cancel();this.pending=null;
    const doc=this.doc;
    if(!doc||doc.saving||!this.docs.dirty(doc)||doc.conflict||checking())return;
    cx.spawn(async cx=>{
      const ok=await this.docs.save(doc);
      if(ok){
        if(doc===this.doc&&this.active()){
          this.host.keepSelected=this.host.selected;
          // A read begun before this write cannot replace the native buffer.
          this.host.detailRequest++;this.host.detailLoading=false;
        }
        setShared('agent-workbench.refresh',Date.now());this.host.refresh(cx);
      }else this.host.note=`${doc.file}: ${doc.error||'File changed on disk. Draft retained.'}`;
      if(doc!==this.doc&&!this.docs.dirty(doc))this.docs.docs.delete(doc.id);
      cx.notify();
    });
  }
  leave(cx){
    if(!this.doc)return;
    this.flush(cx);const state=this.state,doc=this.doc;
    this.state=null;this.doc=null;this.focused=false;this.draft=null;this.source=null;this.range=null;
    this.poll?.cancel();state.blur();state.release();
    if(!doc.saving&&!this.docs.dirty(doc))this.docs.docs.delete(doc.id);
  }
  blocked(cx){
    this.flush(cx);
    if(![...this.docs.docs.values()].some(d=>d.saving||(d===this.doc&&this.docs.dirty(d))))return false;
    this.host.note='Finish saving the edited file before changing Git state.';cx.notify();return true;
  }
  resolve(choice,cx){
    const doc=this.doc;
    cx.spawn(async cx=>{
      try{
        if(await this.docs.resolve(doc,choice)){
          if(this.doc===doc){this.state.set_value(doc.text);this.index();this.preview(this.source);}
          this.host.note=null;this.host.refresh(cx);
        }
      }catch(error){this.host.note=String(error.message||error);}
      cx.notify();
    });
  }
  position(line,x){
    const text=this.doc.text,start=this.starts[line]??text.length;
    return start+offsetAt(text.slice(start,(this.starts[line+1]??text.length+1)-1),x);
  }
  start(line,x,event,cx){
    const v=this.view;
    if(!this.active()){
      this.leave(cx);this.bind(v.model.detail,cx);
      if(this.draft)v.sync();
    }
    if(!this.active())return;
    let at=this.position(line,x),anchor=event.modifiers?.shift&&this.focused?this.range.start:at;
    if(event.click_count===2){
      const start=this.starts[line],text=this.doc.text.slice(start,this.starts[line+1]);
      const hit=offsetAt(text,x,true);
      for(const word of text.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)){
        if(word.index>hit)break;
        if(hit<word.index+word[0].length){
          anchor=start+word.index;at=anchor+word[0].length;break;
        }
      }
    }
    this.host.copySelection=null;this.focused=true;this.state.focus();this.select(anchor,at,cx);
    // EditorState reports text changes but not keyboard-only caret moves.
    this.poll?.cancel();this.poll=cx.timer.every(40,cx=>{
      if(!this.focused||!this.active()||!this.host.shown()){this.poll.cancel();this.state?.blur();return;}
      this.selection(cx);
    });
    // Skip drag tracking so mouse-up preserves the entire word.
    return event.click_count===2?null:anchor;
  }
  select(anchor,at,cx){
    this.state.set_selected_range({start:Math.min(anchor,at),end:Math.max(anchor,at)});
    this.selection(cx,true);
  }
  selection(cx,force=false){
    const r=this.state.selected_range(),prev=this.range;
    if(!force&&r.start===prev?.start&&r.end===prev?.end)return;
    this.range=r;
    const v=this.view,m=v.model;if(!m)return;
    const at=r.end===prev?.end&&r.start!==prev.start?r.start:r.end;
    let lo=0,hi=this.starts.length;
    while(lo+1<hi){const mid=(lo+hi)>>1;if(this.starts[mid]<=at)lo=mid;else hi=mid;}
    const projection=m.projections.R,span=projection.spanAt(Math.floor(projection.rowForLine(lo)));
    if(span?.fold)m.expand(span.fold);
    const x=columns(this.doc.text.slice(this.starts[lo],at))*v.charWidth,y=m.projections.R.rowForLine(lo)*m.lineHeight;
    const p=m.offsets.R;
    m.scroll('R',clamp(p.x,x-m.width+6,x),clamp(p.y,y-m.height+m.lineHeight,y),v.syncEnabled());cx.notify();
  }
  paint(line,t){
    if(!this.focused||!this.active()||!this.range)return [];
    const {start,end}=this.range,from=this.starts[line],to=this.starts[line+1]??this.doc.text.length+1;
    if(from==null||end<from||start>=to)return [];
    const m=this.view.model,px=i=>columns(this.doc.text.slice(from,i))*m.charWidth-m.offsets.R.x;
    const a=px(Math.max(from,start)),b=end>=to?px(to-1)+m.charWidth:px(end);
    return [div().absolute().top(1).left(a).w(start===end?1.5:Math.max(1,b-a)).h(m.lineHeight-2).bg(start===end?t.foreground:t.selection)];
  }
  input(){return div().absolute().left(0).top(0).size(1).overflow_hidden().opacity(0).child(Editor.new(this.state).size_full());}
}
