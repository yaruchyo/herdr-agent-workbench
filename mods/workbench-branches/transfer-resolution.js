import {div} from 'gpui-kit';
import {h_flex,v_flex,TextareaState,Textarea,Popup} from 'gpui-base';
import {theme} from 'herdr';
import {workspaceOperation} from './git-client.js';
import {RADIUS} from './geometry.js';
export class TransferResolution {
  constructor(){this.open=false;this.editor=TextareaState.new({});this.editor.on('change',()=>{this.dirty=true;});}
  show(transfer,on,cx){this.id=transfer.id;this.on=on;this.open=true;this.dirty=false;this.load(null,cx);}
  load(path,cx){if(this.dirty){this.error='Save the current resolution before selecting another file.';cx.notify();return;}
    const generation=this.generation=(this.generation||0)+1;this.loading=true;this.error=null;
    cx.spawn(async cx=>{try{const result=await workspaceOperation({action:'resolution',id:this.id,path},this.on);if(generation!==this.generation)return;this.value=result.resolution;this.editor.set_value(this.value.text??'');this.dirty=false;}
      catch(error){this.error=String(error.message||error);}finally{this.loading=false;cx.notify();}});}
  save(cx){const value=this.value;if(!value||value.text===null||this.loading)return;this.loading=true;
    cx.spawn(async cx=>{try{const result=await workspaceOperation({action:'resolution',id:this.id,path:value.path,text:this.editor.value(),expected:value.token},this.on);this.value=result.resolution;this.dirty=false;this.error=null;}
      catch(error){this.error=String(error.message||error);}finally{this.loading=false;cx.notify();}});}
  render(t){const anchor=div().w(0).h(0);const popup=Popup.new('transfer-resolution-popup',anchor).anchor('top_left');if(!this.open)return popup;
    const value=this.value,button=(id,label,fn)=>div().id(id).px(9).py(5).rounded(RADIUS.control).bg(t.raised).cursor_pointer().on_click((_e,cx)=>fn(cx)).child(label);
    const read=(title,text)=>v_flex().w(280).h(170).gap(4).child(div().font_semibold().child(title)).child(div().id('transfer-'+title).flex_1().min_h(0).overflow_y_scrollbar().text_size(11).child(text===null?'Binary/symlink — resolve using the directory below':text||'(absent)'));
    return popup.content(v_flex().w(620).p(12).gap(8).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).text_color(t.foreground)
      .child(div().font_semibold().child('Resolve portable changes'))
      .child(v_flex().id('resolution-files').h(80).overflow_y_scrollbar().children((value?.paths||[]).map(path=>div().id('resolve-'+path).h(24).flex_none().px(5).rounded(RADIUS.control).bg(path===value.path?t.selected:t.popover).cursor_pointer().on_click((_e,cx)=>this.load(path,cx)).child(path))))
      .child(h_flex().gap(10).child(read('General checkout',value?.source)).child(read('Destination workspace',value?.destination)))
      .child(div().font_semibold().child('Merged result'))
      .child(div().h(220).px(7).border_1().border_color(t.input).rounded(RADIUS.control).child(Textarea.new(this.editor).size_full().text_size(12)))
      .when(Boolean(value?.directory),e=>e.child(div().text_size(10).text_color(t.dim).child(value.directory)))
      .when(Boolean(this.error),e=>e.child(div().text_color(t.ansi1).child(this.error)))
      .child(h_flex().gap(8).child(button('save-transfer',this.loading?'Saving…':'Save resolution',cx=>this.save(cx)))
        .child(button('close-transfer','Close',cx=>{if(this.dirty){this.error='Save the resolution first.';}else this.open=false;cx.notify();})))
      .child(div().text_size(11).text_color(t.dim).child('Save each resolution, then use Continue resolved transfer. Original checkouts remain intact until then.')));
  }
  close(){this.editor.release();}
}
