// File-tab/document UI adapted from ReidenXerx/herdr-editor (Apache-2.0).
// Workbench integration, autosave and three-way Markdown layout are local changes.
import { div, svg, image } from 'gpui-kit';
import { RADIUS, FILE_TABS } from './geometry.js';
import { frostedSelection } from './selection.js';
import { tabBar, tabViewport, tabSurface, tabLabel, tabIcon, tabClose, tabPlaceholder } from './tabs.js';
import { h_flex, v_flex, Editor, EditorState, TextView, ScrollHandle, Popup, h_resizable, v_resizable, resizable_panel } from 'gpui-base';
import { readTextFile, writeTextFile, theme, settings, window, checking, nextCommand, exec, shared, setShared } from 'herdr';
import { Documents, isMarkdown, sessionKey } from './documents.js';
import { language } from './lang.js';
import { fileIcon } from './file-icons.js';
import { isMedia, isSvg, MediaPreview } from './media-preview.js';
import { markdownParts, localImage } from './markdown.js';
import { prepareSession, editorGroups, activeGroup, groupFor, openInGroup, syncGroups, closeInGroups, placeFile, resizeGroups } from './drag-layout.js';
import { FileDrag, contains, dropEdge, insertionIndex } from './editor-drag.js';
import { PANEL, panelShell, panelHeader, panelBody } from './panel.js';
import { registerWorktreeEditor, unregisterWorktreeEditor } from './worktree-editors.js';
import { findGroup, closeTargets, rememberClosed, parentSplit, oppositeGroups, mergeGroups, EditHistory } from './groups.js';

const STORE = 'editor.sessions.v1';
const icon = (name, size = 16) => svg(`mods/workbench-files/icons/${name}.svg`).size(size).flex_none();
const base = file => file.split('/').pop();

export class EditorArea {
  constructor(owner, cx) {
    this.owner = owner; this.context = null; this.active = null; this.states = new Map(); this.pending = new Map();
    this.handle = cx.focus_handle(); this.scroll = ScrollHandle.new(); this.focused = false; this.closed = false;
    this.images = new Map(); this.previewWidths = new Map();
    this.previews = new Map();
    this.groupViews = new Map(); this.drag = null; this.dragHandle = cx.focus_handle(); this.dragRoot = null;
    this.records = new Map(); this.writers = new Map(); this.histories = new Map();
    this.menu = null; this.menuHandle = cx.focus_handle(); this.batch = null;
    this.documents = new Documents({ read: (file, on) => readTextFile(file, { on }), write: writeTextFile,
      storage: localStorage, changed: () => { this.changed = true; } });
    try { this.sessions = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { this.sessions = {}; }
    if (checking()) return;
    registerWorktreeEditor(this);
    cx.timer.every(5000, cx => this.follow(cx));
    cx.spawn(async cx => {
      for (;;) { const command = await nextCommand(); this.command(command, cx); }
    });
  }
  session() { return prepareSession(this.sessions[this.context] || { files: [], active: null, modes: {} }); }
  view(group) {
    const key = `${this.context}:${group.id}`;
    if (!this.groupViews.has(key)) this.groupViews.set(key, { scroll: this.groupViews.size ? null : this.scroll, widths: {}, boxes: {} });
    return this.groupViews.get(key);
  }
  doc() { return this.documents.docs.get(this.active); }
  persist() { if (!checking()) localStorage.setItem(STORE, JSON.stringify(this.sessions)); }
  activate(context, cx) {
    const id = sessionKey(context);
    if (id === this.context) return;
    this.dismissMenu(cx, false); this.cancelDrag(cx, false); this.groupViews.forEach(view => { view.boxes = {}; });
    this.flush(cx);
    this.context = id; this.location = context; this.active = null;
    if (!context?.cwd || checking()) { this.owner.file = null; this.publish(); return; }
    const session = prepareSession(this.sessions[id] ||= { files: [], active: null, modes: {} });
    for (const file of [...session.files]) this.open(file, cx, false);
    this.active = session.files.includes(session.active) ? this.documents.open(session.active, context.on).id
      : session.files.length ? this.documents.open(session.files[0], context.on).id : null;
    this.owner.file = this.relative(this.doc());
    this.reconcileStates();
    this.publish();
  }
  relative(doc) {
    // Project-relative, also for files in a selected worktree; else absolute.
    return doc ? this.owner.logical?.(doc.file) || doc.file : null;
  }
  open(file, cx, select = true, groupId = null) {
    if (!file || !this.location?.cwd || checking()) return;
    if (this.fileOperation?.paths.some(path => file === path || file.startsWith(path + '/'))) return;
    const doc = this.documents.open(file, this.location.on), session = this.session(), context = this.context;
    if (doc.closing) return;
    const explicit = groupId && findGroup(session,groupId);
    if (explicit) { if (!explicit.files.includes(file)) explicit.files.push(file); syncGroups(session); }
    else openInGroup(session, file);
    if (!doc.on && !doc.loaded && isMedia(file)) {
      if (!isSvg(file)) {
        // Binary tabs never enter the text loader, editor or autosave pipeline.
        Object.assign(doc,{media:true,readonly:true,loading:false,loaded:true,base:'',mode:'preview'});
      } else doc.mode='preview';
    }
    doc.mode = session.modes?.[file] || doc.mode;
    if (select) this.select(doc, cx, doc.loaded, groupId);
    this.persist();
    if (doc.media) return;
    if (!doc.loaded && !doc.loadPromise) cx.spawn(async cx => {
      await this.documents.load(doc);
      if (this.closed || !this.documents.docs.has(doc.id)) return;
      if (doc.loaded) {
        this.ensureState(doc);
        this.reconcileStates();
        if (this.documents.dirty(doc) && !doc.conflict) this.schedule(doc, cx);
      }
      if (context === this.context && this.active === doc.id && select) this.focus(doc);
      this.publish(); cx.notify();
    });
    else if (doc.loaded) { this.ensureState(doc); this.reconcileStates(); }
  }
  select(doc, cx, focus = true, groupId = null) {
    const previous = this.doc();
    if (previous && previous !== doc) this.save(previous, cx);
    const session = this.session(), group = groupId ? findGroup(session,groupId) : openInGroup(session, doc.file);
    if (!group?.files.includes(doc.file)) return;
    group.active = doc.file; session.activeGroup = group.id; syncGroups(session);
    this.active = doc.id;
    this.owner.file = this.relative(doc);
    doc.mode = group.modes?.[doc.file] || session.modes?.[doc.file] || doc.mode;
    this.persist(); this.view(group).scroll?.scroll_to_item(Math.max(0, group.files.indexOf(doc.file)));
    if (focus) this.focus(doc);
    this.publish(); cx.notify();
  }
  focus(doc = this.doc()) {
    if (doc?.media || doc?.mode === 'preview') this.handle.focus();
    else this.groupState(doc,activeGroup(this.session()))?.focus();
  }
  ensureState(doc, groupId = null) {
    const key = groupId ? `${doc.id}\u0000${groupId}` : doc.id;
    let state = this.states.get(key);
    if (state) return state;
    const font = settings();
    state = EditorState.new({ language: language(doc.file), value: doc.text, readonly: doc.readonly,
      font_family: font.font_family || font.font || 'JetBrains Mono', font_size: font.font_size || 14,
      soft_wrap: isMarkdown(doc.file), line_numbers: true, folding: true,
      // The native defaults follow the theme without recreating the editor/undo stack.
      tab_size: /\n\t\S/.test(doc.text) ? 4 : /\n {4}\S/.test(doc.text) ? 4 : 2,
      hard_tabs: /\n\t\S/.test(doc.text) });
    const record = { doc, state, groupId: groupId || groupFor(this.session(),doc.file)?.id, expected:doc.text, selection:{start:0,end:0} };
    this.records.set(key,record);
    if (!this.histories.has(doc.id)) this.histories.set(doc.id,new EditHistory(doc.text));
    state.on('change', (_event, cx) => {
      if (record.syncing || state.value() === record.expected) return;
      this.accept(record);
      if (!doc.readonly) this.schedule(doc, cx);
      this.publish(); cx.notify();
    });
    state.on('focus', (_event, cx) => {
      this.focused = true;
      const group = findGroup(this.session(),record.groupId) || groupFor(this.session(), doc.file);
      if (group && group.active === doc.file && (this.location?.on || null) === doc.on) {
        this.capture(doc); this.writers.set(doc.id,record); record.selection=state.selected_range();
        this.select(doc, cx, false, group.id);
      }
      else { this.publish(); cx.notify(); }
    });
    state.on('blur', (_event, cx) => { this.focused = false; this.save(doc, cx); });
    this.states.set(key, state);
    if (!this.writers.has(doc.id)) this.writers.set(doc.id,record);
    return state;
  }
  groupRecord(doc,group) {
    if (!doc || !group) return null;
    return [...this.records.values()].find(record=>record.doc===doc && record.groupId===group.id) || this.records.get(doc.id);
  }
  groupState(doc,group) { return this.groupRecord(doc,group)?.state || this.states.get(doc?.id); }
  reconcileStates() {
    const groups=editorGroups(this.session().layout);
    for(const file of this.session().files) {
      const doc=this.documents.docs.get(JSON.stringify([this.location?.on||null,file]));if(!doc?.loaded||doc.media)continue;
      this.ensureState(doc);
      const appearances=groups.filter(group=>group.files.includes(file)),primary=this.records.get(doc.id);
      const recordFor=group=>[...this.records.values()].find(record=>record.doc===doc&&record.groupId===group.id);
      if(!appearances.some(group=>group.id===primary.groupId)&&appearances[0]&&!recordFor(appearances[0]))primary.groupId=appearances[0].id;
      for(const group of appearances)if(!recordFor(group))this.ensureState(doc,group.id);
    }
  }
  accept(record) {
    const {doc,state}=record;if(doc.fileOperation||doc.disposed)return;
    const text=state.value();if(text===record.expected||doc.readonly)return;
    this.histories.get(doc.id)?.record(text,record.groupId,record.selection);
    record.selection=state.selected_range();this.writers.set(doc.id,record);
    this.documents.edit(doc,text);this.syncState(doc);
  }
  syncState(doc) {
    for (const record of this.records.values()) if(record.doc===doc) {
      const state=record.state;record.expected=doc.text;
      if(state.value()===doc.text)continue;
      const selection = state.selected_range();
      record.syncing=true;
      try { state.set_value(doc.text);
        state.set_selected_range({ start: Math.min(selection.start, doc.text.length), end: Math.min(selection.end, doc.text.length) });
      } finally {record.syncing=false;}
    }
  }
  schedule(doc, cx) {
    this.pending.get(doc.id)?.cancel();
    if (doc.fileOperation || doc.disposed || doc.conflict || doc.readonly || !this.documents.dirty(doc)) { this.pending.delete(doc.id); return; }
    this.pending.set(doc.id, cx.timer.after(500, cx => { this.pending.delete(doc.id); this.save(doc, cx); }));
  }
  save(doc, cx) {
    if (!doc || doc.fileOperation || doc.disposed || checking()) return;
    this.capture(doc);
    this.pending.get(doc.id)?.cancel(); this.pending.delete(doc.id);
    if (!this.documents.dirty(doc) || doc.conflict || doc.readonly) return;
    cx.spawn(async cx => { await this.documents.save(doc); this.publish(); cx.notify(); });
  }
  flush(cx) { for (const doc of this.documents.docs.values()) this.save(doc, cx); }
  async beginFileOperation(paths, on, cx) {
    if (this.batch || this.fileOperation) throw Error('Another file operation is still running.');
    this.cancelDrag(cx, false); this.dismissMenu(cx, false);
    const operation = { paths, on: on || null, docs: [] };
    this.fileOperation = operation; this.batch = operation;
    try {
      for (const doc of this.documents.docs.values()) {
        if (doc.on !== operation.on || !paths.some(path => doc.file === path || doc.file.startsWith(path + '/'))) continue;
        this.capture(doc);
        this.pending.get(doc.id)?.cancel(); this.pending.delete(doc.id);
        doc.fileOperation = operation; operation.docs.push(doc);
      }
      cx.notify();
      for (const doc of operation.docs) {
        if (doc.loadPromise) await doc.loadPromise;
        if (doc.saving) await doc.saving;
        if (doc.conflict) throw Error(`Resolve the editor conflict in ${base(doc.file)} first.`);
        if (this.documents.dirty(doc) && !await this.documents.save(doc, operation)) {
          throw Error(doc.error || `Could not save ${base(doc.file)}.`);
        }
      }
      return operation;
    } catch (error) { this.endFileOperation(operation, cx); throw error; }
  }
  endFileOperation(operation, cx) {
    for (const doc of operation.docs) {
      doc.fileOperation = null;
      if (!doc.disposed) { this.syncState(doc); this.schedule(doc, cx); }
    }
    if (this.fileOperation === operation) this.fileOperation = null;
    if (this.batch === operation) this.batch = null;
    this.publish(); cx.notify();
  }
  validateFileDestination(operation, source, destination) {
    for (const doc of operation.docs) {
      const target = destination + doc.file.slice(source.length);
      const existing = this.documents.docs.get(JSON.stringify([operation.on, target]));
      if (existing && existing !== doc && !operation.docs.includes(existing)) {
        throw Error(`Close the existing editor for ${base(target)} before renaming.`);
      }
    }
  }
  applyFileOperation(operation, source, destination) {
    const sources = Array.isArray(source) ? source : [source];
    const matches = file => sources.some(path=>file === path || file.startsWith(path + '/'));
    const remap = file => matches(file) ? destination === null ? null : destination + file.slice(source.length) : file;
    const mapKeys = values => Object.fromEntries(Object.entries(values || {}).map(([file,value]) => {
      const next = remap(file); return [next,next && matches(file) && !isMarkdown(next) ? 'source' : value];
    }).filter(([file]) => file));
    // A file can appear in several splits and in several checkout sessions.
    // Update every reference on this machine, including closed-tab history.
    for (const [key, value] of Object.entries(this.sessions)) {
      if (JSON.parse(key)[0] !== operation.on) continue;
      const session = prepareSession(value);
      if (destination === null) {
        for (const group of [...editorGroups(session.layout)]) {
          for (const file of [...group.files]) if (matches(file)) closeInGroups(session, file, group.id);
        }
      }
      for (const group of editorGroups(session.layout)) {
        group.files = group.files.map(remap).filter(Boolean);
        group.active = group.active ? remap(group.active) : null;
        group.pinned = (group.pinned || []).map(remap).filter(Boolean);
        group.modes = mapKeys(group.modes);
      }
      session.modes = mapKeys(session.modes);
      session.recent = (session.recent || []).map(entry => ({...entry, file: remap(entry.file)})).filter(entry => entry.file);
      syncGroups(session);
    }
    for (const doc of operation.docs) {
      if (!matches(doc.file)) continue;
      const oldId = doc.id, oldDraft = this.documents.draftKey(doc), next = remap(doc.file);
      this.documents.docs.delete(oldId);
      if (next === null) {
        doc.disposed = true;
        for (const [key, record] of [...this.records]) if (record.doc === doc) {
          record.state.release(); this.records.delete(key); this.states.delete(key);
        }
        this.writers.delete(oldId); this.histories.delete(oldId);
      } else {
        const previousLanguage = language(doc.file);
        doc.file = next; doc.id = JSON.stringify([doc.on, next]); doc.partsText = null;
        if (!isMarkdown(next)) doc.mode = 'source';
        this.documents.docs.set(doc.id, doc);
        for (const [key, record] of [...this.records]) if (record.doc === doc) {
          const newKey = doc.id + key.slice(oldId.length);
          this.records.delete(key); this.states.delete(key);
          this.records.set(newKey, record); this.states.set(newKey, record.state);
          if (previousLanguage !== language(next)) {
            // Native EditorState has no language setter. Preserve document undo
            // and each view's selection when a new extension changes the grammar.
            record.rebuildSelection = record.state.selected_range();
          }
        }
        for (const map of [this.writers, this.histories]) if (map.has(oldId)) {
          const value = map.get(oldId); map.delete(oldId); map.set(doc.id, value);
        }
        if (!doc.media) this.documents.checkpoint(doc);
        const rebuild = [...this.records].filter(([,record]) => record.doc === doc && record.rebuildSelection);
        for (const [key,record] of rebuild) { record.state.release(); this.records.delete(key); this.states.delete(key); }
        if (rebuild.length) {
          this.writers.delete(doc.id);
          for (const [key,record] of rebuild) {
            const state = this.ensureState(doc,key === doc.id ? null : record.groupId);
            state.set_selected_range(record.rebuildSelection);
          }
        }
      }
      try { localStorage.removeItem(oldDraft); } catch {}
    }
    this.images.clear(); this.previewWidths.clear();
    for (const view of this.groupViews.values()) { view.boxes = {}; view.widths = {}; }
    this.refreshActive(); this.reconcileStates(); this.persist(); this.publish();
  }
  capture(doc) {
    // Native change events can arrive after a blur/close click. Read the retained
    // editor before saving so the final keystroke is included even in that order.
    const record = this.writers.get(doc.id) || this.records.get(doc.id);
    if (record) this.accept(record);
  }
  follow(cx) {
    if (this.following || this.closed || window()?.visible === false) return;
    const docs = this.session().files.map(file => this.documents.docs.get(JSON.stringify([this.location?.on || null, file]))).filter(Boolean);
    this.following = true;
    cx.spawn(async cx => {
      try {
        for (const doc of docs) {
          if (doc.media) continue;
          this.capture(doc);const before=doc.text;
          await this.documents.follow(doc);
          if (!this.closed && this.documents.docs.has(doc.id)) {
            if(before!==doc.text)this.histories.get(doc.id)?.reset(doc.text);
            this.syncState(doc);
            if (this.documents.dirty(doc) && !doc.conflict && !doc.error) this.schedule(doc, cx);
          }
        }
        if (this.changed) { this.changed = false; this.publish(); cx.notify(); }
      } finally { this.following = false; }
    });
  }
  closeFile(doc, cx, groupId = null) {
    if (!doc) return;
    const group=groupId ? findGroup(this.session(),groupId) : groupFor(this.session(),doc.file);
    if(group)this.closeTabs(group.id,[doc.file],cx);
  }
  closeTabs(groupId, files, cx) {
    if(this.batch)return;
    this.cancelDrag(cx,false); this.dismissMenu(cx,false);
    const session=this.session(),context=this.context,on=this.location?.on||null;
    this.batch={context,groupId};
    cx.spawn(async cx=>{
      try {
        for(const file of [...files]) {
          if(context!==this.context)break;
          const group=findGroup(session,groupId);if(!group?.files.includes(file))continue;
          const doc=this.documents.docs.get(JSON.stringify([on,file]));if(!doc||doc.closing||doc.loading)continue;
          doc.closing=true;this.capture(doc);this.pending.get(doc.id)?.cancel();this.pending.delete(doc.id);
          try {
            if(doc.saving)await doc.saving;
            // Text can arrive while an asynchronous save finishes. Keep the tab
            // until every native edit is represented in the saved document.
            let saved=true;
            for(;;){
              this.capture(doc);if(!this.documents.dirty(doc))break;
              if(!await this.documents.save(doc)){saved=false;break;}
              if(context!==this.context){saved=false;break;}
            }
            if(context!==this.context)break;
            if(!saved)continue;
            rememberClosed(session,group,file);group.pinned=(group.pinned||[]).filter(f=>f!==file);
            closeInGroups(session,file,groupId);
            const elsewhere=Object.entries(this.sessions).some(([key,value])=>value.files.includes(file)&&JSON.parse(key)[0]===on);
            if(!session.files.includes(file))delete session.modes?.[file];
            if(!elsewhere) {
              for(const [key,record] of this.records)if(record.doc===doc){record.state.release();this.records.delete(key);this.states.delete(key);}
              this.documents.docs.delete(doc.id);this.writers.delete(doc.id);this.histories.delete(doc.id);
            }
          } finally {doc.closing=false;}
        }
      } finally {
        this.batch=null;this.persist();
        if(context===this.context){this.refreshActive();this.reconcileStates();this.focus();}
        this.publish();cx.notify();
      }
    });
  }
  refreshActive() {
    syncGroups(this.session());
    this.active=this.session().active?this.documents.open(this.session().active,this.location?.on).id:null;
    this.owner.file=this.relative(this.doc());
  }
  splitFile(file,groupId,direction,move,cx,targetId=null) {
    if(this.batch)return;
    this.cancelDrag(cx,false);
    const session=this.session(),group=findGroup(session,groupId);if(!group?.files.includes(file))return;
    const doc=this.documents.open(file,this.location?.on);this.capture(doc);
    (group.modes||={})[file] ||= session.modes?.[file] || doc.mode;
    const target=targetId?{group:targetId}:{group:groupId,edge:direction==='down'?'bottom':'right'};
    if(!placeFile(session,file,{...target,source:groupId,copy:!move}))return;
    this.reconcileStates();this.refreshActive();this.persist();this.select(doc,cx,true,session.activeGroup);
  }
  unsplitGroup(groupId,all,cx) {
    if(this.batch)return;
    this.cancelDrag(cx,false);
    if(mergeGroups(this.session(),groupId,all)){
      syncGroups(this.session());this.reconcileStates();this.refreshActive();this.persist();this.focus();this.publish();cx.notify();
    }
  }
  reopen(cx) {
    if(this.batch)return;
    const session=this.session(),entry=session.recent?.pop();if(!entry)return;
    const group=findGroup(session,entry.group)||activeGroup(session);
    if(!group.files.includes(entry.file))group.files.splice(Math.min(entry.index,group.files.length),0,entry.file);
    if(entry.pinned)group.pinned=[...new Set([...(group.pinned||[]),entry.file])];
    if(entry.mode)(group.modes||={})[entry.file]=entry.mode;
    this.open(entry.file,cx,true,group.id);
  }
  undo(direction,cx) {
    const doc=this.doc();if(!doc||doc.readonly||doc.fileOperation||doc.disposed)return;
    this.capture(doc);
    const state=this.groupState(doc,activeGroup(this.session()));
    const entry=this.histories.get(doc.id)?.step(direction,state?.selected_range());if(!entry)return;
    this.documents.edit(doc,entry.text);this.syncState(doc);
    if(entry.selection)state?.set_selected_range({start:Math.min(entry.selection.start,doc.text.length),end:Math.min(entry.selection.end,doc.text.length)});
    this.schedule(doc,cx);this.publish();cx.notify();
  }
  mode(mode, cx, doc = this.doc(), groupId = null) {
    if (!doc || !(isMarkdown(doc.file) || (!doc.on && isSvg(doc.file)))) return;
    if (isSvg(doc.file) && mode==='split') mode='preview';
    if (isSvg(doc.file) && mode==='preview') this.save(doc,cx);
    if (this.active !== doc.id || groupId) this.select(doc, cx, false, groupId);
    (activeGroup(this.session()).modes ||= {})[doc.file]=mode;
    doc.mode = mode; (this.session().modes ||= {})[doc.file] = mode;
    this.persist(); this.focus(doc); this.publish(); cx.notify();
  }
  resolve(doc, choice, cx) {
    cx.spawn(async cx => {
      try { await this.documents.resolve(doc, choice); this.histories.get(doc.id)?.reset(doc.text); this.syncState(doc); }
      catch (error) { doc.error = String(error.message || error); }
      this.publish(); cx.notify();
    });
  }
  command(command, cx) {
    const doc = this.doc();
    if (command === 'project-menu') { this.owner.actions?.showSelected(cx); return; }
    if (command === 'dismiss-project-menu') { this.owner.actions?.dismiss(cx); return; }
    if (command === 'focus') this.focus();
    else if (command === 'close-file') this.closeFile(doc, cx);
    else if (command === 'save') this.save(doc, cx);
    else if (command === 'undo' || command === 'redo') this.undo(command,cx);
    else if (command === 'reopen-file') this.reopen(cx);
    else if (command === 'dismiss-menu') this.dismissMenu(cx);
    else if (command === 'tab-menu' && doc) this.showMenu(doc,activeGroup(this.session()),cx);
    else if (command === 'split-right' && doc) this.splitFile(doc.file,this.session().activeGroup,'right',false,cx);
    else if (command === 'split-down' && doc) this.splitFile(doc.file,this.session().activeGroup,'down',false,cx);
    else if (command === 'unsplit') this.unsplitGroup(this.session().activeGroup,false,cx);
    else if (['source', 'split', 'preview'].includes(command)) this.mode(command, cx);
    else if (command === 'cycle-preview' && doc) this.mode(['source','split','preview'][(['source','split','preview'].indexOf(doc.mode)+1)%3], cx);
    else if (command === 'next-file' || command === 'previous-file') {
      const files = activeGroup(this.session()).files, index = files.indexOf(doc?.file);
      if (files.length) this.select(this.documents.open(files[(index + (command === 'next-file' ? 1 : files.length - 1)) % files.length], this.location.on), cx);
    }
    else if (command === 'refresh-files') this.follow(cx);
  }
  publish() {
    if (checking()) return;
    // No document contents in diagnostics; the durable drafts live in mod storage.
    const doc = this.doc();
    const value = { root: this.location?.cwd, on: this.location?.on || null, files: this.session().files,
      active: doc?.file || null, mode: doc?.mode, loaded: Boolean(doc?.loaded),
      pending: Boolean(doc && this.documents.dirty(doc)), conflict: Boolean(doc?.conflict), error: doc?.error || doc?.recoveryError || null,
      groups: editorGroups(this.session().layout).map(group => ({ id: group.id, files: group.files, active: group.active, pinned:group.pinned||[] })), activeGroup: this.session().activeGroup };
    if (JSON.stringify(value) !== JSON.stringify(shared('agent-workbench.editor-context'))) setShared('agent-workbench.editor-context', value);
  }
  showMenu(doc,group,cx) {
    if(this.batch)return;
    this.owner.actions?.dismiss(cx, false);
    this.cancelDrag(cx,false);
    this.menu={context:this.context,group:group.id,file:doc?.file||null,signature:this.layoutSignature(),index:0};
    this.menu.index=Math.max(0,this.menuItems().findIndex(item=>item.enabled));
    this.menuHandle.focus();cx.notify();
  }
  dismissMenu(cx,focus=true) {
    if(!this.menu)return;this.menu=null;
    if(focus)this.focus();cx.notify();
  }
  validMenu(menu=this.menu) {
    return menu && menu.context===this.context && menu.signature===this.layoutSignature() &&
      findGroup(this.session(),menu.group) && (!menu.file || findGroup(this.session(),menu.group).files.includes(menu.file));
  }
  menuItems(menu=this.menu) {
    if(!this.validMenu(menu))return [];
    const session=this.session(),group=findGroup(session,menu.group),file=menu.file;
    const doc=file?this.documents.docs.get(JSON.stringify([this.location?.on||null,file])):null;
    const items=[],add=(id,label,enabled=true,extra={})=>items.push({id,label,enabled,...extra}),separator=()=>items.push({separator:true});
    for(const [id,label] of [['one','Close'],['others','Close Other Tabs'],['left','Close Tabs to the Left'],['right','Close Tabs to the Right'],['all','Close All Tabs'],['unpinned','Close All but Pinned']])
      add(`close-${id}`,label,closeTargets(group,file,id).length>0);
    separator();add('pin',(group.pinned||[]).includes(file)?'Unpin Tab':'Pin Tab',Boolean(file));
    add('reopen','Reopen Closed Tab',Boolean(session.recent?.length));separator();
    for(const [id,label] of [['split-right','Split Right'],['move-right','Split and Move Right'],['split-down','Split Down'],['move-down','Split and Move Down']])
      add(id,label,Boolean(doc?.loaded)&&(!id.startsWith('move-')||group.files.length>1));
    const others=oppositeGroups(session,group.id);
    if(others.length===1) {
      add('move-other','Move to Other Group',Boolean(file),{target:others[0].id});
      add('open-other','Open in Other Group',Boolean(doc?.loaded),{target:others[0].id});
    } else if(others.length>1) {
      for(const [index,target] of others.entries()) {
        const name=`${index+1}: ${base(target.active||'Empty')}`;
        add(`move-other-${target.id}`,`Move to Group ${name}`,Boolean(file),{target:target.id});
        add(`open-other-${target.id}`,`Open in Group ${name}`,Boolean(doc?.loaded),{target:target.id});
      }
    }
    add('orientation','Change Split Orientation',Boolean(parentSplit(session.layout,group.id)));
    add('unsplit','Unsplit',Boolean(parentSplit(session.layout,group.id)));
    if(editorGroups(session.layout).length>2)add('unsplit-all','Unsplit All');
    separator();add('copy-path','Copy Absolute Path',Boolean(file));add('copy-relative','Copy Relative Path',Boolean(file));add('copy-name','Copy Filename',Boolean(file));
    add('reveal','Reveal in Finder',Boolean(file)&&!doc?.on);
    add('project','Select in Project',Boolean(this.owner.logical?.(file)));
    return items;
  }
  menuAction(item,cx,menu=this.menu) {
    if(!item?.enabled||!this.validMenu(menu))return;
    this.dismissMenu(cx,false);
    const session=this.session(),group=findGroup(session,menu.group),file=menu.file;
    if(item.id.startsWith('close-'))this.closeTabs(group.id,closeTargets(group,file,item.id.slice(6)),cx);
    else if(item.id==='pin'){
      const pinned=group.pinned||[];group.pinned=pinned.includes(file)?pinned.filter(f=>f!==file):[...pinned,file];
      this.persist();this.publish();this.focus();cx.notify();
    } else if(item.id==='reopen')this.reopen(cx);
    else if(['split-right','split-down','move-right','move-down'].includes(item.id))this.splitFile(file,group.id,item.id.endsWith('down')?'down':'right',item.id.startsWith('move'),cx);
    else if(item.id.startsWith('move-other')||item.id.startsWith('open-other'))this.splitFile(file,group.id,null,item.id.startsWith('move'),cx,item.target);
    else if(item.id==='orientation'){
      const parent=parentSplit(session.layout,group.id);parent.axis=parent.axis==='row'?'column':'row';delete parent.sizes;
      this.persist();cx.notify();this.focus();
    } else if(item.id.startsWith('unsplit'))this.unsplitGroup(group.id,item.id==='unsplit-all',cx);
    else if(item.id.startsWith('copy-')){cx.write_to_clipboard(item.id==='copy-name'?base(file):item.id==='copy-relative'?this.relative({file}):file);this.focus();}
    else if(item.id==='reveal')cx.spawn(async cx=>{
      const doc=this.documents.open(file,this.location?.on);
      try {const result=await exec('open',['-R',file]);if(result.code)throw Error(result.stderr||'Could not reveal file');}
      catch(error){doc.error=String(error.message||error);cx.notify();}
    });
    else if(item.id==='project')this.owner.revealFile?.(file,cx);
  }
  menuPanel(t) {
    const items=this.menuItems(),menu=this.menu;
    return v_flex().id('editor-tab-context-menu').w(285).max_h(620).p(5).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .track_focus(this.menuHandle)
      .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
      .on_mouse_down_out((_e,cx)=>this.dismissMenu(cx))
      .on_key_down((event,cx)=>{
        if(event.key==='escape'){cx.stop_propagation();this.dismissMenu(cx);return;}
        if(['up','down'].includes(event.key)){
          const enabled=items.map((item,i)=>item.enabled?i:-1).filter(i=>i>=0),index=enabled.indexOf(menu.index);
          menu.index=enabled[(index+(event.key==='down'?1:enabled.length-1))%enabled.length];cx.stop_propagation();cx.notify();
        }else if(event.key==='enter'){cx.stop_propagation();this.menuAction(items[menu.index],cx,menu);}
      })
      .child(v_flex().id('editor-tab-menu-items').max_h(600).overflow_y_scrollbar().children(items.map((item,i)=>item.separator
        ? div().h(1).my(4).bg(t.border)
        : h_flex().id(`editor-menu-${item.id}`).h(25).flex_none().px(9).items_center().rounded(RADIUS.control).text_size(12)
          .text_color(item.enabled?t.foreground:t.dim).bg(menu.index===i&&item.enabled?t.selected:t.popover)
          .when(item.enabled,e=>e.cursor_pointer().hover(s=>s.bg(menu.index===i?t.selected:t.hover)).on_hover((over,cx)=>{if(over){menu.index=i;cx.notify();}})
            .on_click((_e,cx)=>{cx.stop_propagation();this.menuAction(item,cx,menu);})).child(item.label))));
  }
  button(id, name, tip, action, selected = false) {
    const t = theme();
    return div().id(id).size(26).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
      .bg(selected ? t.selected : t.background).text_color(selected ? t.foreground : t.muted).tooltip(tip).cursor_pointer()
      .when(selected,e=>frostedSelection(e,t,26))
      .hover(s => s.bg(selected ? t.selected : t.hover)).on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(icon(name).text_color(selected ? t.foreground : t.muted));
  }
  layoutSignature() {
    return JSON.stringify(editorGroups(this.session().layout).map(group => [group.id, group.files]));
  }
  startDrag(file, group, event, cx, tree = false) {
    this.owner.actions?.dismiss(cx, false);
    cx.stop_propagation(); this.dismissMenu(cx,false); this.cancelDrag(cx, false);
    if(this.batch)return;
    if (!event.bounds || !this.location?.cwd) return;
    const doc = this.documents.docs.get(JSON.stringify([this.location.on || null, file]));
    if (doc?.closing) return;
    this.drag = new FileDrag({file, group: group?.id, context: this.context, signature: this.layoutSignature(), event,
      zoom: settings().zoom || 1, tree});
    this.drag.originActive = this.active;
    // Stale geometry from a different scroll/resize must not become a target.
    for (const view of this.groupViews.values()) view.boxes = {};
    if (group) {
      const view = this.view(group), zoom = this.drag.zoom;
      const left = group.files.slice(0, group.files.indexOf(file)).reduce((sum,path) => sum + (view.widths[path] || 120) + FILE_TABS.gap, 0);
      if (view.size) view.boxes.tabs = { x: event.bounds.x - (left - (view.scroll?.offset?.().x || 0)) * zoom,
        y: event.bounds.y - FILE_TABS.inset * zoom, width: view.size.width, height: view.size.height };
    }
  }
  dragValid() {
    const drag = this.drag;
    return drag && drag.context === this.context && drag.signature === this.layoutSignature() &&
      drag.zoom === (settings().zoom || 1) && !this.closed && window()?.active !== false;
  }
  cancelDrag(cx, restore = true) {
    const drag = this.drag; this.drag = null; this.dragScroll?.cancel(); this.dragScroll = null;
    if (restore && drag?.active && this.dragHandle.is_focused?.() && this.active === drag.originActive) this.focus();
    if (drag) cx.notify();
  }
  rememberBox(group, kind, event, cx) {
    if (!this.drag) return;
    this.view(group).boxes[kind] = {...event.bounds};
    if (this.drag.active) {
      const before = JSON.stringify(this.drag.target); this.findTarget(); this.scheduleDragScroll(cx);
      if (JSON.stringify(this.drag.target) !== before) cx.notify();
    }
  }
  findTarget() {
    const drag = this.drag;
    if (!drag?.active) return;
    const previous = drag.target; drag.target = null;
    for (const group of editorGroups(this.session().layout)) {
      const view = this.view(group), box = group.files.length ? view.boxes.tabs : null;
      if (contains(box, drag.pointer)) {
        const prior = previous?.group === group.id && previous.index !== undefined ? previous.index :
          drag.group === group.id ? group.files.indexOf(drag.file) : null;
        const center = (drag.pointer.x - box.x) / drag.zoom + (view.scroll?.offset?.().x || 0) + (drag.tree ? 0 : -drag.grab.x + drag.width / 2);
        drag.target = {group: group.id, index: insertionIndex(group.files, view.widths, drag.file, center, prior, drag.width, FILE_TABS.gap)};
        return;
      }
      if (contains(view.boxes.body, drag.pointer)) {
        let edge = dropEdge(view.boxes.body, drag.pointer, drag.zoom);
        if (edge && group.files.length === 1 && group.files[0] === drag.file) edge = null;
        drag.target = {group: group.id, ...(edge ? {edge} : {})};
        return;
      }
    }
  }
  updateDrag(event, cx) {
    if (!this.drag) return;
    if (event.pressed_button !== 'left' || !this.dragValid()) { this.cancelDrag(cx); return; }
    this.dragRoot = {...event.bounds};
    const wasActive = this.drag.active;
    this.drag.update(event.position);
    if (!this.drag.active) return;
    if (!wasActive) this.dragHandle.focus();
    this.findTarget(); this.scheduleDragScroll(cx); cx.notify();
  }
  scheduleDragScroll(cx) {
    const drag = this.drag, target = drag?.target;
    if (!target || target.index === undefined) { this.dragScroll?.cancel(); this.dragScroll = null; return; }
    const group = editorGroups(this.session().layout).find(group => group.id === target.group), view = this.view(group);
    const box = view.boxes.tabs, x = (drag.pointer.x - box.x) / drag.zoom, width = box.width / drag.zoom;
    const direction = x < 24 ? -1 : x > width - 24 ? 1 : 0;
    if (!direction) { this.dragScroll?.cancel(); this.dragScroll = null; return; }
    if (this.dragScroll) return;
    this.dragScroll = cx.timer.after(160, cx => {
      this.dragScroll = null;
      if (!this.dragValid()) { this.cancelDrag(cx); return; }
      const offset = view.scroll?.offset?.().x || 0, entries = this.tabEntries(group);
      let left = 0;
      const slots = entries.map(entry => { const slot = {left, width: entry.placeholder ? drag.width : view.widths[entry.file] || 120}; left += slot.width + FILE_TABS.gap; return slot; });
      const index = direction < 0 ? slots.findLastIndex(slot => slot.left < offset - 1) : slots.findIndex(slot => slot.left + slot.width > offset + width + 1);
      if (index >= 0 && view.scroll) { view.scroll.scroll_to_item(index); cx.notify(); this.findTarget(); this.scheduleDragScroll(cx); }
    });
  }
  finishDrag(event, cx) {
    const drag = this.drag;
    if (!drag) return;
    if (!this.dragValid()) { this.cancelDrag(cx); return; }
    drag.update(event.position); this.findTarget();
    this.drag = null; this.dragScroll?.cancel(); this.dragScroll = null;
    if (drag.active && drag.target) {
      const sameGroup = !drag.tree && drag.target.group === drag.group && drag.target.index !== undefined;
      this.dropFile(drag.file, {...drag.target,source:drag.group}, cx, sameGroup);
    }
    else if (drag.clicked()) this.open(drag.file, cx, true, drag.group);
    else if (drag.active && this.dragHandle.is_focused?.() && this.active === drag.originActive) this.focus();
    cx.notify();
  }
  dropFile(file, target, cx, keepSelection = false) {
    if(this.batch)return;
    const existing = this.documents.docs.get(JSON.stringify([this.location.on || null, file]));
    if (existing?.closing) return;
    const session = this.session(), beforeGroup = session.activeGroup, selections = new Map(editorGroups(session.layout).map(group => [group.id,group.active]));
    if (!placeFile(session, file, target)) return;
    if (keepSelection && existing) {
      for (const group of editorGroups(session.layout)) if (group.files.includes(selections.get(group.id))) group.active = selections.get(group.id);
      session.activeGroup = beforeGroup; syncGroups(session); this.persist(); this.publish();
      if (this.dragHandle.is_focused?.()) this.focus(); cx.notify(); return;
    }
    this.reconcileStates();this.persist(); this.open(file, cx, true, session.activeGroup);
  }
  dragPreview() {
    const drag = this.drag, root = this.dragRoot;
    if (!drag?.active || !root) return div();
    const t = theme(), zoom = drag.zoom;
    return tabSurface('editor-drag-preview',t,true,true).absolute()
      .left(Math.max(0, Math.min((root.width / zoom) - drag.width, (drag.pointer.x - root.x) / zoom - drag.grab.x)))
      .top(Math.max(0, Math.min(root.height / zoom - FILE_TABS.height, (drag.pointer.y - root.y) / zoom - drag.grab.y)))
      .w(drag.width).opacity(.85)
      .child(tabIcon(fileIcon(drag.file,t,FILE_TABS.iconSize)))
      .child(tabLabel(base(drag.file)));
  }
  tabEntries(group) {
    const drag = this.drag?.active ? this.drag : null, target = drag?.target;
    const inserting = target?.group === group.id && target.index !== undefined;
    if (!drag) return group.files.map(file => ({file}));
    const entries = group.files.filter(file => !(file === drag.file && (drag.group === group.id || inserting))).map(file => ({file}));
    if (inserting) entries.splice(Math.min(target.index, entries.length), 0, {placeholder:true});
    // Keep the source strip's extent stable while hovering another group/body.
    else if (drag.group === group.id) entries.splice(group.files.indexOf(drag.file), 0, {placeholder:true, source:true});
    return entries;
  }
  tabs(t, group = activeGroup(this.session())) {
    const view = this.view(group), drag = this.drag?.active ? this.drag : null;
    // panelHeader owns the dark surface and clipping; the scrolling strip is transparent.
    return tabViewport(`editor-file-tabs-${group.id}`)
      .when(Boolean(view.scroll),e=>e.track_scroll(view.scroll))
      .on_size_change((size,cx) => {
        // Native handles must be allocated in a callback, never during render.
        if (!view.scroll) { view.scroll = ScrollHandle.new(); cx.notify(); }
        if (this.drag && view.size && (size.width !== view.size.width || size.height !== view.size.height)) this.cancelDrag(cx);
        view.size = size;
      })
      .on_window_mouse_move((event,cx) => this.rememberBox(group, 'tabs', event, cx))
      .children(this.tabEntries(group).map(entry => {
        if (entry.placeholder) return tabPlaceholder(`editor-drop-slot-${group.id}`,drag.width,t,entry.source);
        const file = entry.file, doc = this.documents.open(file, this.location.on), active = file === group.active;
        const suffix = this.records.get(doc.id)?.groupId === group.id ? doc.id : `${doc.id}-${group.id}`;
        const tab = tabSurface(`editor-tab-${suffix}`,t,active)
          .when(Boolean(drag && view.widths[file]), e => e.w(view.widths[file]))
          .on_size_change(size => { if (!this.drag?.active) view.widths[file] = size.width / (settings().zoom || 1); })
          .when(!drag,e => e.tooltip(doc.readonly ? `${file}\nRemote · read-only` : file))
           .on_mouse_down('left', (event,cx) => this.startDrag(file, group, event, cx))
           .on_mouse_down('right',(_e,cx)=>{cx.stop_propagation();this.showMenu(doc,group,cx);})
           .on_mouse_down('middle',(_e,cx)=>{cx.stop_propagation();this.closeFile(doc,cx,group.id);})
          .child(tabIcon(fileIcon(file,t,FILE_TABS.iconSize)))
          .child(tabLabel(base(file)))
           .when((group.pinned||[]).includes(file),e=>e.child(icon('pin',12).text_color(t.muted)))
           .child(tabClose(`editor-close-${suffix}`,svg('mods/workbench-nav/icons/closeSmall.svg').size(FILE_TABS.closeIconSize),t,
             cx=>this.closeFile(doc,cx,group.id),cx=>this.cancelDrag(cx,false)));
        return Popup.new(`file-menu-${group.id}-${file}`,tab).anchor('top_left').flex_none()
          .when(this.menu?.group===group.id && this.menu?.file===file,e=>e.content(this.menuPanel(t)));
      }));
  }
  preview(doc, t, cx, groupId = this.session().activeGroup) {
    const previewId=`${doc.id}-${groupId}`;
    if (doc.partsText !== doc.text) { doc.parts = markdownParts(doc.text, doc.file); doc.partsText = doc.text; }
    for (const part of doc.parts || []) if (part.image && !doc.on && !this.images.has(part.image)) {
      this.images.set(part.image, {loading:true});
      cx.spawn(async cx => {
        try { this.images.set(part.image, await localImage(part.image)); }
        catch (error) { this.images.set(part.image, {error:String(error.message || error)}); }
        cx.notify();
      });
    }
    return div().id(`markdown-scroll-${previewId}`).size_full().min_h(0).overflow_y_scrollbar().px(24).py(18)
      .on_size_change((size,cx) => {
        const width=size.width/(settings().zoom||1)-48;
        if(this.previewWidths.get(previewId)!==width){this.previewWidths.set(previewId,width);cx.notify();}
      })
      .text_size(14).text_color(t.foreground).child(v_flex().gap(12).children((doc.parts || []).map((part,i) => {
        if (!part.image) return TextView.markdown(`markdown-${previewId}-${i}`,part.text).selectable(true).on_link_click((url,cx)=>{this.select(doc,cx,false,groupId);this.link(doc,url,cx);});
        const found=this.images.get(part.image);
        if (!found?.path) return div().text_color(t.dim).child(`${part.alt || base(part.image)} — ${doc.on ? 'remote image' : found?.error || 'Loading image…'}`);
        const width=Math.max(1,Math.min(found.width,this.previewWidths.get(previewId)||500));
        return image(found.path).w(width).h(width*found.height/found.width).flex_none().rounded(RADIUS.control);
      })));
  }
  link(doc, url, cx) {
    if (/^https?:\/\//i.test(url)) {
      // Herdr's renderer normally opens web URLs; preserve that behavior explicitly.
      cx.spawn(async () => { await exec('open', [url]).catch(() => {}); });
      return;
    }
    if (url.startsWith('#') || /^[a-z][\w+.-]*:/i.test(url)) return;
    let path; try { path = decodeURIComponent(url.split('#')[0]); } catch { return; }
    const parts = (path.startsWith('/') ? path : doc.file.slice(0, doc.file.lastIndexOf('/') + 1) + path).split('/'), normalized = [];
    for (const part of parts) { if (part === '..') normalized.pop(); else if (part && part !== '.') normalized.push(part); }
    this.open('/' + normalized.join('/'), cx);
  }
  renderGroup(group, cx, compact = false) {
    const t = theme(), doc = group.active ? this.documents.open(group.active, this.location?.on) : null;
    const svgFile=doc && !doc.on && isSvg(doc.file);
    const mode=doc && !isMarkdown(doc.file) && !svgFile ? 'source' : group.modes?.[doc?.file] || doc?.mode, state=this.groupState(doc,group);
    const media=doc && (doc.media || (svgFile && mode==='preview'));
    if(media && !compact && !doc.fileOperation && !doc.saving && !this.previews.has(group.id))
      this.previews.set(group.id,new MediaPreview(doc.file,group.id,this.owner.actions));
    const body = compact ? div().size_full() : !doc ? div().size_full()
      : doc.fileOperation ? div().p(20).text_color(t.muted).child('Updating file…')
      : media && doc.saving ? div().p(20).text_color(t.muted).child('Saving…')
      : media ? this.previews.get(group.id).render(t,cx)
      : !doc.loaded ? div().p(20).text_color(t.dim).child(doc.error || 'Opening file…')
       : mode === 'preview' ? this.preview(doc, t, cx, group.id)
       : mode === 'split' ? h_resizable(`markdown-split-${doc.id}-${group.id}`).size_full().min_h(0)
         .child(resizable_panel().child(Editor.new(state).size_full()))
         .child(resizable_panel().child(this.preview(doc, t, cx, group.id)))
       : Editor.new(state).size_full();
    const action = (name, label, fn) => div().id(name).px(7).py(3).rounded(RADIUS.control).text_color(t.accent).cursor_pointer()
      .hover(s => s.bg(t.hover)).on_click((_e, cx) => fn(cx)).child(label);
    const target = this.drag?.active ? this.drag.target : null;
    const dropping = target?.group === group.id && target.index === undefined;
    const content = panelBody(`editor-body-${group.id}`, t)
      .on_window_mouse_move((event,cx) => this.rememberBox(group,'body',event,cx))
      .when(!group.files.length,e=>e.on_mouse_down('right',(_e,cx)=>{cx.stop_propagation();this.showMenu(null,group,cx);}))
      .child(body)
      .when(dropping, e => e.child(div().id(`editor-drop-area-${group.id}`).absolute().inset_0()
        .when(target?.edge === 'left', e=>e.right('50%')).when(target?.edge === 'right',e=>e.left('50%'))
        .when(target?.edge === 'top', e=>e.bottom('50%')).when(target?.edge === 'bottom',e=>e.top('50%'))
        .bg(t.hover).opacity(.55).border(2).border_color(t.muted).rounded(PANEL.innerRadius)));
    return panelShell(`editor-group-${group.id}`, t)
      .on_mouse_down('left', (_e,cx) => {
        this.focused = true;
         if (!this.drag && doc && (this.active !== doc.id || this.session().activeGroup!==group.id)) this.select(doc,cx,false,group.id);
         else if(!doc){this.session().activeGroup=group.id;this.refreshActive();this.persist();}
      })
       .when(group.files.length,e=>e.child(tabBar(`editor-header-${group.id}`, t).overflow_hidden()
            .child(this.tabs(t, group))
         .when(Boolean(doc && (isMarkdown(doc.file)||svgFile)), e => e.child(
             h_flex().id(`markdown-view-controls-${group.id}`).h_full().flex_none().px(6).gap(3).items_center()
               .child(this.button(`markdown-source-${group.id}`, 'editorOnly', 'Source', cx => this.mode('source', cx, doc,group.id), mode === 'source'))
               .when(!svgFile,e=>e.child(this.button(`markdown-split-${group.id}`, 'editorPreview', 'Source and Preview', cx => this.mode('split', cx, doc,group.id), mode === 'split')))
                .child(this.button(`markdown-preview-${group.id}`, 'previewOnly', 'Preview', cx => this.mode('preview', cx, doc,group.id), mode === 'preview'))))))
      .when(!compact&&Boolean(doc?.conflict), e => e.child(h_flex().px(10).py(5).gap(8).items_center().flex_wrap().bg(t.surface).text_size(12)
        .child(div().text_color(t.blocked).child('File changed on disk. Your edits are retained.'))
        .child(action(`editor-take-disk-${group.id}`, 'Reload disk version', cx => this.resolve(doc, 'reload', cx)))
        .child(action(`editor-keep-mine-${group.id}`, 'Keep my version', cx => this.resolve(doc, 'keep', cx)))))
      .when(!compact&&Boolean(doc?.loaded && !doc?.conflict && (doc?.error || doc?.recoveryError)), e => e.child(h_flex().px(10).py(5).gap(8).flex_wrap().text_size(12)
        .child(div().text_color(t.blocked).child(doc.error || doc.recoveryError))
        .child(action(`editor-retry-save-${group.id}`, 'Retry', cx => this.save(doc, cx)))))
      .when(!compact,e=>e.child(group.files.length ? content : Popup.new(`empty-menu-${group.id}`,content.size_full()).anchor('top_left')
        .flex_1().min_w(0).min_h(0)
        .when(this.menu?.group===group.id&&!this.menu.file,e=>e.content(this.menuPanel(t)))));
  }
  renderLayout(node, cx) {
    if (node.files) return this.renderGroup(node,cx);
    const context = this.context;
    return (node.axis === 'row' ? h_resizable : v_resizable)(`editor-groups-${context}-${node.id}`).size_full().min_h(0).min_w(0)
      .on_resize((sizes,cx) => {
        if (context !== this.context) return;
        this.cancelDrag(cx); resizeGroups(this.session().layout,node.id,sizes); this.persist();
      })
      .children(node.children.map((child,i) => resizable_panel()
        .when(Boolean(node.sizes?.[i]),e=>e.size(node.sizes[i]))
        .child(this.renderLayout(child,cx))));
  }
  render(cx) {
    for(const [id,preview] of this.previews){
      const group=findGroup(this.session(),id);
      if(group?.active===preview.file && !this.location?.on && (!isSvg(preview.file)||group.modes?.[preview.file]!=='source'))continue;
      preview.close();this.previews.delete(id);
    }
    if (this.drag && !this.dragValid()) this.cancelDrag(cx);
    if(this.menu&&!this.validMenu())this.dismissMenu(cx,false);
    return div().id('workbench-editor').size_full().min_h(0).min_w(0).track_focus(this.handle)
      .child(this.owner.reviewCompact ? this.renderGroup(activeGroup(this.session()),cx,true) : this.renderLayout(this.session().layout,cx));
  }
  async close() {
    unregisterWorktreeEditor(this);
    this.closed = true;
    for(const preview of this.previews.values())preview.close();
    this.drag = null; this.dragScroll?.cancel();
    for (const task of this.pending.values()) task.cancel();
    for (const doc of this.documents.docs.values()) this.capture(doc);
    this.persist();
    // Recovery is checkpointed on every edit, not deferred to the bounded close hook.
    await Promise.all([localStorage.flush(), ...[...this.documents.docs.values()].map(doc => this.documents.save(doc))]);
    for (const state of this.states.values()) state.release();
    for (const view of this.groupViews.values()) view.scroll?.release?.();
    if (!this.groupViews.size) this.scroll.release?.();
    this.handle.release?.(); this.dragHandle.release?.();
    this.menuHandle.release?.();
  }
}
