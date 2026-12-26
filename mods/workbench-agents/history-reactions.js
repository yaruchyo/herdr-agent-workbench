import {div} from 'gpui-kit';
import {h_flex,v_flex,Input,InputState} from 'gpui-base';
import {appHome,checking,notify,readTextFile,window} from 'herdr';
import {createContextMenu} from './context-menu.js';
import {RADIUS,WORKSPACE} from './geometry.js';

const QUICK = [['❤️','Heart'],['⭐','Star'],['✅','Completed'],['❗','Needs attention']];
// Category order follows Unicode 17.0 emoji-test.txt (see LICENSE-UNICODE.txt).
const CATEGORIES = ['😀','👋','🏻','🐻','🍎','🚗','⚽','💡','🔣','🏁'];
const CELL = 26, COLUMNS = 9, PAGE = COLUMNS * 5;

export function emojiMatches(library, category, query) {
  const groups = Object.values(library);
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return groups[category];
  return groups.flat().filter(([emoji,name]) => words.every(word => emoji.includes(word) || name.toLowerCase().includes(word)));
}

export class HistoryReactions {
  constructor(state,cx) {
    this.state = state;
    this.popup = createContextMenu(WORKSPACE.outerInset);
    this.focus = cx.focus_handle();
    this.search = InputState.new({placeholder:'Search all emoji…'});
    this.search.on('change',(_event,cx)=>{this.page=0;cx.notify();});
  }
  sync() {
    const session = this.state.connection?.sessionID;
    if (this.session !== session) {
      this.press=null;
      this.session = session;
      this.key = `history.reactions.v1:${session}`;
      this.saved = new Map();
      if (session && !checking()) {
        try { this.saved = new Map(JSON.parse(localStorage.getItem(this.key)||'[]')); } catch {}
      }
    }
    if (this.menu && (!this.valid(this.menu) || window()?.active===false)) this.dismiss();
  }
  valid(menu) {
    return menu && menu===this.menu && menu.epoch===this.state.epoch &&
      this.session===this.state.connection?.sessionID && this.state.rows.some(row=>row.id===menu.id);
  }
  open(id,event,cx) {
    if (!this.session || !this.state.rows.some(row=>row.id===id)) return;
    this.search.blur();this.search.set_value('');this.page=0;this.category=0;
    this.menu={id,epoch:this.state.epoch};
    this.popup.open(event);this.focus.focus();cx.notify();
  }
  dismiss(cx) {
    this.menu=null;this.search.blur();cx?.notify();
  }
  choose(menu,emoji,cx) {
    if (!this.valid(menu) || checking()) return;
    this.save(menu.id,this.saved.get(menu.id)===emoji?null:emoji,cx);
  }
  remove({id,epoch,emoji},cx) {
    if(checking() || epoch!==this.state.epoch || this.session!==this.state.connection?.sessionID ||
      this.saved.get(id)!==emoji || !this.state.rows.some(row=>row.id===id))return;
    this.save(id,null,cx);
  }
  save(id,emoji,cx) {
    const next=new Map(this.saved);
    if (emoji) next.set(id,emoji);
    else next.delete(id);
    try {
      if(next.size)localStorage.setItem(this.key,JSON.stringify([...next]));
      else localStorage.removeItem(this.key);
      this.saved=next;this.dismiss(cx);
    } catch { notify({title:'Could not save reaction',level:'error'}); }
  }
  expand(menu,cx) {
    if (!this.valid(menu)) return;
    menu.expanded=true;this.search.focus();cx.notify();
    if (this.library || checking()) return;
    cx.spawn(async cx=>{
      try { this.library=JSON.parse(await readTextFile(`${appHome()}/mods/workbench-agents/emoji.json`)); }
      catch { menu.error='Could not load emoji.'; }
      if (this.valid(menu)) cx.notify();
    });
  }
  panel(t,menu) {
    const selected=this.saved.get(menu.id);
    const button=(id,text,tip,action,active=false,size=CELL)=>div().id(`reaction-${id}`).size(size).flex_none()
      .flex().items_center().justify_center().rounded(RADIUS.circle).text_size(size===CELL?15:13)
      .tooltip(tip).when(active,e=>e.bg(t.input)).when(Boolean(action),e=>e.cursor_pointer().hover(s=>s.bg(active?t.input:t.border))
        .on_click((_e,cx)=>{cx.stop_propagation();if(this.valid(menu))action(cx);})).child(text);
    const option=([emoji,name])=>button(emoji,emoji,selected===emoji?'Remove reaction':name,
      cx=>this.choose(menu,emoji,cx),selected===emoji);
    const frame=v_flex().id('history-reactions').p(menu.expanded?5:3).gap(3).bg(t.popover).text_color(t.foreground)
      .rounded(menu.expanded?RADIUS.panel:RADIUS.circle).border_1().border_color(t.border).shadow_sm().track_focus(this.focus)
      .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
      .on_mouse_down_out((_e,cx)=>{if(this.menu===menu)this.dismiss(cx);})
      .on_key_down((e,cx)=>{if(e.key==='escape'){cx.stop_propagation();this.dismiss(cx);}})
      .when(Boolean(menu.error),e=>e.child(div().text_size(11).text_color(t.ansi1).child(menu.error)));
    if(!menu.expanded){
      return frame.relative().child(div().absolute().inset_0().rounded(RADIUS.circle).border_t(1).border_color(t.foreground).opacity(0.15))
        .child(h_flex().gap(1).items_center().children(QUICK.map(option))
        .child(button('more','⊕','All emoji',cx=>this.expand(menu,cx))));
    }
    frame.w(COLUMNS*CELL+12).child(div().h(24).px(6).rounded(RADIUS.control).border_1().border_color(t.input)
      .child(Input.new(this.search).size_full().text_size(12)));
    if(!this.library)return frame.child(div().text_size(11).child(menu.error?'':'Loading emoji…'));
    const query=this.search.value(),groups=Object.keys(this.library);
    const matches=emojiMatches(this.library,this.category,query),pages=Math.max(1,Math.ceil(matches.length/PAGE));
    const page=Math.min(this.page,pages-1),visible=matches.slice(page*PAGE,(page+1)*PAGE);
    frame.child(h_flex().justify_between().children(groups.map((name,i)=>button(`category-${i}`,CATEGORIES[i],name,cx=>{
      this.category=i;this.page=0;this.search.set_value('');cx.notify();
    },!query.trim()&&this.category===i,23))));
    frame.child(h_flex().items_center().gap(4).text_size(11).text_color(t.muted)
      .child(div().flex_1().child(query.trim()?`${matches.length} results`:groups[this.category]))
      .child(button('prev','‹','Previous page',page>0?cx=>{this.page=page-1;cx.notify();}:null,false,24))
      .child(`${page+1} / ${pages}`)
      .child(button('next','›','Next page',page+1<pages?cx=>{this.page=page+1;cx.notify();}:null,false,24)));
    for(let i=0;i<visible.length;i+=COLUMNS)frame.child(h_flex().children(visible.slice(i,i+COLUMNS).map(option)));
    return frame;
  }
  layer(t) { return this.popup.layer('history-reaction-popup',this.menu?this.panel(t,this.menu):null); }
  close() { this.menu=null;this.search.release();this.focus.release(); }
}
