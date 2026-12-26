import { div } from 'gpui-kit';
import { v_flex, h_flex, Input, InputState } from 'gpui-base';
import { appHome, checking, exec, window, notify } from 'herdr';
import { RADIUS, WORKSPACE } from './geometry.js';
import { createContextMenu } from './context-menu.js';
import * as fs from 'fs/promises';

const basename = path => path.split('/').pop();
const parent = path => path.slice(0, path.lastIndexOf('/')) || '/';

// Use physical ancestry: a nested repository may be mounted in a different checkout.
export function selectionRoots(items) {
  const selected=new Set(items.map(item=>item.path));
  return [...selected].filter(path=>{
    for(let ancestor=parent(path);ancestor!=='/';ancestor=parent(ancestor)){
      if(selected.has(ancestor))return false;
    }
    return true;
  });
}

export class FileActions {
  constructor(owner, cx) {
    this.owner = owner; this.menu = null; this.busy = false; this.popup = createContextMenu(WORKSPACE.outerInset);
    this.focus = cx.focus_handle();
    this.name = InputState.new();
    this.name.on('submit', (_e, cx) => this.submitName(cx));
  }
  async call(request) {
    // Large selections can exceed the macOS command line limit.
    const json=JSON.stringify(request),helper=`${appHome()}/mods/workbench-files/file-actions-macos`;
    let result;
    if(json.length<32000)result=await exec(helper,[json],{timeout:600000});
    else {
      const folder=`${appHome()}/data/workbench-editor`,file=`${folder}/selection-${Date.now()}-${Math.random()}.json`;
      await fs.mkdir(folder,{recursive:true});
      try {await fs.writeFile(file,json);result=await exec(helper,['--selection',file],{timeout:600000});}
      finally {await fs.unlink(file).catch(()=>{});}
    }
    let value;
    try { value = JSON.parse(result.stdout); } catch { throw Error(result.stderr || 'File action failed.'); }
    if (result.code || value.error) throw Error(value.error || result.stderr || 'File action failed.');
    return value;
  }
  valid(menu = this.menu) { return menu && this.owner.current(menu.context); }
  show(path, directory, cx, event, createOnly = false) {
    if (checking() || !this.owner.root || this.busy || this.owner.editor.batch) return;
    this.owner.editor.cancelDrag(cx, false); this.owner.editor.dismissMenu(cx, false);
    this.name.blur();
    const menu = { context: this.owner.context, relative: path, directory, createOnly, index: 0,
      path: this.owner.physical(path), local: !this.owner.on && window()?.platform === 'macos' };
    if(!createOnly&&path&&this.owner.selectedPaths?.has(path)&&this.owner.selectedPaths.size>1){
      const items=this.owner.visibleRows.filter(row=>this.owner.selectedPaths.has(row.path))
        .map(row=>({relative:row.path,path:this.owner.physical(row.path)}));
      if(items.length>1){menu.items=items;menu.paths=selectionRoots(items);}
    }
    this.menu = menu; this.popup.open(event); this.focus.focus(); cx.notify();
    if (menu.local) cx.spawn(async cx => {
      try {
        const info = await this.call(menu.paths?{action:'selection-info',paths:menu.paths}:{action:'info',path:menu.path});
        if (this.menu === menu && this.valid(menu)) {
          menu.info = info;
          if (menu.submitPending) this.submitName(cx);
        }
      }
      catch (error) { if (this.menu === menu) menu.error = String(error.message || error); }
      if (this.menu === menu) cx.notify();
    });
  }
  showSelected(cx) {
    const row = this.owner.selectedRow();
    if (row) this.show(row.path, row.dir, cx);
    else if (this.owner.root) this.show('', true, cx);
  }
  dismiss(cx, focus = true) {
    if (!this.menu) return;
    this.menu = null; this.name.blur();
    if (focus) this.owner.treeFocus.focus();
    cx.notify();
  }
  items(menu = this.menu) {
    if (!this.valid(menu)) return [];
    const ready = menu.local && Boolean(menu.info), item = Boolean(menu.relative);
    const rows = [], add = (id,label,enabled=true) => rows.push({id,label,enabled}), separator = () => rows.push({separator:true});
    if(menu.items){
      const count=menu.items.length;
      add('copy',`Copy (${count})`,ready);
      add('copy-path',`Copy Absolute Paths (${count})`);
      add('copy-relative',`Copy Relative Paths (${count})`);
      add('copy-name',`Copy Filenames (${count})`);
      separator();add('delete',`Delete (${count})`,ready);
      return rows;
    }
    if (menu.directory) {
      add('new-file', 'New File', menu.local);
      add('new-folder', 'New Folder', menu.local);
      if (menu.createOnly) return rows;
      separator();
    }
    add('open', menu.directory ? 'Open Folder' : 'Open', item);
    add('rename', 'Rename…', ready && item);
    add('reveal', 'Reveal in Finder', ready);
    separator();
    add('copy', 'Copy', ready && item);
    add('paste', 'Paste', ready && Boolean(menu.info.paths?.length));
    add('duplicate', 'Duplicate', ready && item);
    separator();
    add('copy-path', 'Copy Absolute Path');
    add('copy-relative', 'Copy Relative Path');
    add('copy-name', 'Copy Filename');
    separator(); add('delete', 'Delete', ready && item);
    return rows;
  }
  action(item, cx, menu = this.menu) {
    if (!item?.enabled || !this.valid(menu) || this.busy) return;
    if (['rename','new-file','new-folder'].includes(item.id)) {
      menu.prompt = item;
      const name = item.id === 'rename' ? basename(menu.path) : '', dot = name.lastIndexOf('.');
      this.name.set_value(name); this.name.focus();
      this.name.set_selected_range({start:0,end:!menu.directory && dot > 0 ? dot : name.length}); cx.notify(); return;
    }
    if (item.id === 'open') {
      this.dismiss(cx);
      if (menu.directory) { if (!this.owner.folders.has(menu.relative)) this.owner.toggle(menu.relative, cx); }
      else this.owner.show(menu.relative, cx);
    } else if (item.id.startsWith('copy-')) {
      cx.write_to_clipboard((menu.items||[menu]).map(entry=>item.id==='copy-name'?basename(entry.path):
        item.id==='copy-relative'?entry.relative||'.':entry.path).join('\n'));
      this.dismiss(cx);
    } else this.execute(item.id, menu, cx);
  }
  submitName(cx) {
    const menu = this.menu;
    if (!this.valid(menu) || !menu.prompt || this.busy || checking()) return;
    const name = this.name.value();
    if (!name || name === '.' || name === '..' || /[/:\0]/.test(name)) {
      menu.error = 'Enter a filename without / or :.'; cx.notify(); return;
    }
    if (!menu.info) { menu.submitPending = true; return; }
    this.execute(menu.prompt.id, menu, cx, name);
  }
  execute(action, menu, cx, name) {
    this.busy = true; menu.error = null;
    if (!menu.prompt) this.dismiss(cx);
    cx.notify();
    cx.spawn(async cx => {
      let operation;
      try {
        if (!this.valid(menu)) throw Error('The selected project changed.');
        if(menu.paths){
          const {paths}=menu;
          await this.call({action:'selection-info',paths,tokens:menu.info.tokens});
          if(!this.valid(menu))throw Error('The selected project changed.');
          operation=await this.owner.editor.beginFileOperation(paths,null,cx);
          if(!this.valid(menu))throw Error('The selected project changed.');
          // Autosave can replace an open file's inode. Only refresh those tokens.
          const opened=new Set(operation.docs.map(doc=>doc.file));
          const tokens=menu.info.tokens.slice();
          if(paths.some(path=>opened.has(path))){
            const info=await this.call({action:'selection-info',paths});
            paths.forEach((path,i)=>{if(opened.has(path))tokens[i]=info.tokens[i];});
          }
          if(!this.valid(menu))throw Error('The selected project changed.');
          const result=await this.call({action:`selection-${action}`,paths,tokens});
          if(action==='delete'&&result.paths.length){
            this.owner.editor.applyFileOperation(operation,result.paths,null);
            if(this.valid(menu))this.owner.deletedPaths(result.paths,cx);
          }
          if(result.errors?.length)throw Error(result.errors.join('\n'));
          return;
        }
        if (action === 'new-file' || action === 'new-folder') {
          await this.call({action, path:menu.path, token:menu.info.token, name});
          // Keep the checkout's path spelling even if Foundation normalized a symlink.
          const result = {path:`${menu.path}/${name}`};
          if (this.menu === menu) this.dismiss(cx);
          if (this.valid(menu)) this.owner.fileActionCompleted(menu, action, result, cx);
          return;
        }
        const info = await this.call({action:'info',path:menu.path,token:menu.info.token});
        if (!this.valid(menu)) throw Error('The selected project changed.');
        if (action === 'reveal') {
          const result = await exec('open', ['-R',menu.path]);
          if (result.code) throw Error(result.stderr || 'Could not reveal this item.');
          return;
        }
        if (action === 'paste' && info.change !== menu.info.change) throw Error('The clipboard changed. Open the menu again.');
        const paths = action === 'paste' ? info.paths : [menu.path];
        operation = await this.owner.editor.beginFileOperation(paths, null, cx);
        if (!this.valid(menu)) throw Error('The selected project changed.');
        if (action === 'rename') this.owner.editor.validateFileDestination(operation,menu.path,`${parent(menu.path)}/${name}`);
        const destination = action === 'paste' ? menu.directory ? menu.path : parent(menu.path) : menu.path;
        // Autosave uses atomic replacement, so acquire its resulting inode after
        // the captured editors have finished saving and are paused.
        const current = await this.call({action:'info',path:destination});
        if (!this.valid(menu)) throw Error('The selected project changed.');
        const result = await this.call({action,path:destination,token:current.token,name,change:menu.info.change});
        if (action === 'rename' || action === 'delete') this.owner.editor.applyFileOperation(operation,menu.path,action === 'delete' ? null : result.path);
        if (this.valid(menu)) {
          if (action !== 'copy') this.owner.fileActionCompleted(menu, action, result, cx);
          if (this.menu === menu) this.dismiss(cx);
        }
        if (result.errors?.length) throw Error(result.errors.join('\n'));
      } catch (error) {
        const message = String(error.message || error);
        if (this.menu === menu && this.valid(menu)) { menu.error = message; this.name.focus(); }
        else notify({title:'File action failed',body:message,level:'error'});
      } finally {
        if (operation) this.owner.editor.endFileOperation(operation,cx);
        this.busy = false; cx.notify();
      }
    });
  }
  panel(t) {
    const menu = this.menu, items = this.items(menu);
    const frame = v_flex().id('project-file-context-menu')
      .when(!menu.createOnly || Boolean(menu.prompt), e => e.w(menu.prompt ? 340 : 240))
      .p(6).gap(menu.prompt ? 8 : 0)
      .rounded(RADIUS.panel).bg(t.popover).text_color(t.foreground).text_size(12).border_1().border_color(t.border).shadow_lg()
      .track_focus(this.focus).on_mouse_down('left', (_e,cx) => cx.stop_propagation())
      .on_mouse_down_out((_e,cx) => { if (this.menu === menu) this.dismiss(cx); })
      .on_key_down((event,cx) => {
        if (event.key === 'escape') { cx.stop_propagation(); this.dismiss(cx); return; }
        if (menu.prompt) return;
        if (['up','down'].includes(event.key)) {
          const enabled = items.map((item,i) => item.enabled ? i : -1).filter(i => i >= 0), index = enabled.indexOf(menu.index);
          menu.index = enabled[(index + (event.key === 'down' ? 1 : enabled.length - 1)) % enabled.length]; cx.stop_propagation(); cx.notify();
        } else if (event.key === 'enter') { cx.stop_propagation(); this.action(items[menu.index],cx,menu); }
      });
    if (menu.prompt) {
      const button = (id,label,callback) => div().id(id).px(10).py(5).rounded(RADIUS.control).cursor_pointer().hover(e => e.bg(t.hover)).on_click((_e,cx) => {cx.stop_propagation();callback(cx);}).child(label);
      const rename = menu.prompt.id === 'rename';
      return frame.child(div().font_semibold().child(rename ? 'Rename' : menu.prompt.label))
        .when(!rename, e => e.child(div().truncate().text_color(t.muted).tooltip(menu.path).child(menu.relative || 'Project root')))
        .child(div().h(30).px(7).rounded(RADIUS.control).border_1().border_color(t.input).child(Input.new(this.name).size_full()))
        .when(Boolean(menu.error),e => e.child(div().text_color(t.ansi1).child(menu.error)))
        .child(h_flex().justify_end().gap(5)
          .child(button('project-rename-cancel','Cancel',cx => this.dismiss(cx)))
          .child(button('project-rename-submit',this.busy ? 'Working…' : rename ? 'Rename' : 'Create',cx => this.submitName(cx))));
    }
    return frame.children(items.map((item,i) => item.separator ? div().h(1).my(4).bg(t.border) :
      h_flex().id(`project-action-${item.id}`).h(26).flex_none().px(9).items_center().whitespace_nowrap().rounded(RADIUS.control)
        .bg(menu.index === i && item.enabled ? t.selected : t.popover).text_color(item.enabled ? t.foreground : t.dim)
        .when(item.enabled,e => e.cursor_pointer().hover(s => s.bg(menu.index === i ? t.selected : t.hover))
          .on_hover((over,cx) => { if (over) {menu.index = i;cx.notify();} })
          .on_click((_e,cx) => {cx.stop_propagation();this.action(item,cx,menu);})).child(item.label)))
      .when(Boolean(menu.error),e => e.child(div().p(6).text_color(t.ansi1).child(menu.error)))
      .when(!menu.local,e => e.child(div().p(6).text_color(t.dim).child('File operations are available for local Mac projects.')));
  }
  target(path, directory, row) {
    return row.on_mouse_down('right',(event,cx) => {
      if (path) {
        this.rowPress = true;
        if(!this.owner.selectedPaths?.has(path))this.owner.selectRow(path,cx);
      }
      this.show(path,directory,cx,event);
    });
  }
  layer(t) { return this.popup.layer('project-menu-popup', this.menu && this.valid() ? this.panel(t) : null); }
  close() { this.name.release(); this.focus.release?.(); }
}
