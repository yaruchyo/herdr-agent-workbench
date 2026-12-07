// Project tree and autosaving tabbed editor pinned to the workbench review checkout.
import { View, div, svg } from "gpui-kit";
import { RADIUS } from "./geometry.js";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { exec, watchFolder, theme, window, shared, checking, settings } from "herdr";
import { EditorArea } from "./editor.js";
import { FileActions } from "./file-actions.js";
import { panelShell, panelHeader, workspaceFrame, workspaceColumns, compactReview } from "./panel.js";
import { workspaceLocation } from "./workspaces.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location(review = workspaceLocation() || shared("agent-workbench.review")) {
  return { cwd: review?.cwd || null, on: review?.on || null, space: review?.project || null,
    workspace: review?.workspace || null, mounts: review?.mounts || [] };
}
const key = () => JSON.stringify(location());
const PER_FOLDER = 500, TOTAL = 5000;
const parentPath = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const inside = (path, folder) => path === folder || path.startsWith(folder + '/');
const entryOrder = (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name);
const longest = (mounts, test) => mounts.filter(test).sort((a, b) => b.logical.length - a.logical.length)[0];

// Tree rows use project-relative (logical) paths; reads/writes use the checkout
// selected for the owning repository (physical). Nested repositories win.
function physicalPath(context, path = '') {
  if (!context?.cwd) return null;
  const absolute = path ? `${context.cwd}/${path}` : context.cwd;
  const mount = longest(context.mounts || [], m => inside(absolute, m.logical));
  return mount ? mount.physical + absolute.slice(mount.logical.length) : absolute;
}
function logicalPath(context, file) {
  if (!context?.cwd || !file) return null;
  const mount = (context.mounts || []).filter(m => inside(file, m.physical)).sort((a, b) => b.physical.length - a.physical.length)[0];
  const absolute = mount ? mount.logical + file.slice(mount.physical.length) : file;
  if (!inside(absolute, context.cwd)) return null;
  return absolute === context.cwd ? '' : absolute.slice(context.cwd.length + 1);
}
// Managed checkouts are reached through their repositories, never browsed raw.
// A feature checkout of an outer repository lacks nested repositories: show them.
function projectEntries(context, path, entries) {
  const absolute = path ? `${context.cwd}/${path}` : context.cwd;
  const out = entries.filter(entry => entry.name !== '.worktrees');
  for (const mount of context.mounts || []) {
    if (!mount.logical.startsWith(absolute + '/')) continue;
    const name = mount.logical.slice(absolute.length + 1).split('/')[0];
    if (!out.some(entry => entry.name === name)) out.push({ name, dir: true });
  }
  return out;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.treeFocus=cx.focus_handle();this.cursor=0;
    this.treeScroll=ScrollHandle.new();
    this.saved = new Map();
    this.openRequest = localStorage.getItem("editor.open-request");
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.editor = new EditorArea(this, cx);
    this.actions = new FileActions(this, cx);
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx, at) {
    if (shared("agent-workbench.mode") !== "files") return;
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx, at);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            this.queueTreeRefresh(paths, context);
            context.dirtyAt = Date.now() + 1;
            this.editor.follow(cx);
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  queueTreeRefresh(paths, context = this.context) {
    context.treeRevision = (context.treeRevision || 0) + 1;
    const dirty = context.dirtyFolders ||= new Set();
    for (const absolute of paths) {
      const path = logicalPath(context, absolute);
      if (path === '') { context.fullTreeRefresh = true; continue; }
      if (path === null) continue;
      if (this.folders.has(path)) dirty.add(path);
      let parent = parentPath(path);
      while (parent && !this.folders.has(parent)) parent = parentPath(parent);
      dirty.add(parent);
    }
  }

  setFolderEntries(target, path, entries, limit) {
    const used = [...target.entries()].filter(([p]) => p !== path).reduce((n, [, rows]) => n + rows.length, 0);
    const rows = entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort(entryOrder);
    const previous = target.get(path);
    if (!previous || previous.length !== rows.length || rows.some((row, i) => row.name !== previous[i].name || row.dir !== previous[i].dir)) target.set(path, rows);
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) limit.limited = true;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context, revision = context.treeRevision || 0;
    const current = () => this.current(context) && revision === (context.treeRevision || 0) && (!path || this.folders.has(path));
    const retry = () => {
      if (this.current(context) && (!path || this.folders.has(path))) {
        (context.dirtyFolders ||= new Set()).add(path); context.catchUp = true;
      }
    };
    try {
      const entries = projectEntries(context, path, await directory(physicalPath(context, path), on));
      if (!current()) { retry(); return; }
      this.setFolderEntries(this.entries, path, entries, this);
      context.treeRevision = revision + 1;
    } catch (error) { if (current()) throw error; else retry(); }
  }

  async reloadTree(context, full, paths) {
    const revision = context.treeRevision || 0, next = new Map(this.entries);
    const limit = { limited: full ? false : this.limited }, removed = new Set();
    const current = () => this.current(context) && revision === (context.treeRevision || 0);
    const retry = () => {
      if (!this.current(context)) return;
      context.fullTreeRefresh ||= full;
      const dirty = context.dirtyFolders ||= new Set();
      for (const path of paths) if (!path || this.folders.has(path)) dirty.add(path);
      context.catchUp = true;
    };
    try {
      // Build a complete replacement off-screen. Native redraws while these
      // reads are pending continue to see the previous, populated tree.
      for (const path of [...paths].sort((a,b) => a.split('/').length - b.split('/').length || a.localeCompare(b))) {
        if (!current()) { retry(); return false; }
        if (path && (!this.folders.has(path) || [...removed].some(folder => inside(path,folder)))) continue;
        const entries = projectEntries(context, path, await directory(physicalPath(context, path), context.on));
        if (!current()) { retry(); return false; }
        const directories = new Set(entries.filter(entry => entry.dir).map(entry => path ? `${path}/${entry.name}` : entry.name));
        for (const folder of this.folders) if (parentPath(folder) === path && !directories.has(folder)) removed.add(folder);
        for (const key of [...next.keys()]) if ([...removed].some(folder => inside(key,folder))) next.delete(key);
        this.setFolderEntries(next, path, entries, limit);
      }
      if (!current()) { retry(); return false; }
      for (const folder of [...this.folders]) if ([...removed].some(path => inside(folder,path))) this.folders.delete(folder);
      for (const path of [...next.keys()]) if (path && !this.folders.has(path)) next.delete(path);
      this.entries = next; this.limited = limit.limited; context.treeRevision = revision + 1;
      return true;
    } catch (error) {
      if (!current()) { retry(); return false; }
      // Retain the last good rows on errors; the next poll retries the scan.
      throw error;
    }
  }

  refresh(cx, at = location()) {
    const { cwd, on } = at, next = JSON.stringify(at);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.actions?.dismiss(cx, false);
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, mounts: at.mounts || [], dirtyAt: 0, treeRevision: 0, dirtyFolders: new Set() }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.file = null; this.error = null; this.limited = false;
      this.loading = false;
      this.editor.activate(at, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    const full = visiting || context.fullTreeRefresh || !context.dirtyFolders?.size;
    const paths = full ? new Set(['', ...this.folders]) : new Set(context.dirtyFolders);
    context.dirtyFolders = new Set(); context.fullTreeRefresh = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        if (!await this.reloadTree(context, full, paths)) return;
        cx.notify();
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${root}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) {
        if (this.current(context)) {
          this.error = String(e);
          if (!context.catchUp && !context.dirtyFolders?.size) context.dirtyAt = 0;
        }
      }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.context) this.context.treeRevision = (this.context.treeRevision || 0) + 1;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  physical(path) { return physicalPath(this.context, path); }
  logical(file) { return logicalPath(this.context, file); }
  show(path, cx) {
    if (!path || !cx) return;
    this.editor.open(path.startsWith("/") ? path : this.physical(path), cx);
  }
  fileActionCompleted(menu, action, result, cx) {
    const source = menu.relative, destination = result.path ? this.logical(result.path) : null;
    const cursorPath = this.visibleRows?.[this.cursor]?.path;
    if (action === 'rename' || action === 'delete') {
      const remap = path => path === source || path.startsWith(source + '/') ? action === 'delete' ? null : destination + path.slice(source.length) : path;
      this.folders = new Set([...this.folders].map(remap).filter(Boolean));
      // Patch only the affected row and cached subtree. Unrelated expanded
      // folders and the native scroll container stay mounted throughout.
      const parent = parentPath(source), name = source.split('/').pop();
      const siblings = this.entries.get(parent);
      if (siblings) this.entries.set(parent, siblings.flatMap(entry => entry.name !== name ? [entry] :
        action === 'delete' ? [] : [{...entry, name: destination.split('/').pop()}]).sort(entryOrder));
      for (const [path, entries] of [...this.entries]) if (inside(path, source)) {
        this.entries.delete(path);
        const next = remap(path); if (next !== null) this.entries.set(next, entries);
      }
      if (this.file) this.file = remap(this.file);
      this.cursorPath = cursorPath ? remap(cursorPath) : null;
    }
    const affected = action === 'paste' ? result.paths || [] : [result.path || this.physical(source)];
    if (action === 'rename') affected.push(this.physical(source));
    this.queueTreeRefresh(affected);
    this.context.catchUp = true; this.context.dirtyAt = Date.now() + 1;
    this.refresh(cx);
    cx.notify();
    if (action === 'rename' || action === 'duplicate') this.revealFile(result.path,cx);
  }
  revealFile(file,cx) {
    const context=this.context,path=this.logical(file);
    if(!path)return;
    const parts=path.split("/");
    cx.spawn(async cx=>{
      try {
        let folder="";
        for(const part of parts.slice(0,-1)) {
          if(!this.current(context))return;
          folder=folder?`${folder}/${part}`:part;this.folders.add(folder);await this.loadFolder(folder,context);
        }
        if(!this.current(context))return;
        this.file=path;this.treeFocus.focus();cx.notify();
        cx.timer.after(30,cx=>{
          if(!this.current(context))return;
          const index=this.visibleRows.findIndex(row=>row.path===path);
          if(index>=0){this.cursor=index;this.treeScroll.scroll_to_item(index);cx.notify();}
        });
      } catch(error){this.error=String(error);cx.notify();}
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), real = this.physical(path);
      this.visibleRows.push({path,dir:entry.dir});
      const row = h_flex().id(`file-${path}`).h(24).flex_none().pl(8 + depth * 16).pr(8).gap(5).items_center().rounded(RADIUS.control).cursor_pointer().bg(this.file===path?t.selected:t.background).hover(s => s.bg(this.file===path?t.selected:t.hover))
        .when(real !== `${this.root}/${path}`, e => e.tooltip(real))
        .when(entry.dir,e=>e.on_click((_e,cx)=>{this.treeFocus.focus();this.cursor=this.visibleRows.findIndex(r=>r.path===path);this.toggle(path,cx);}))
        .when(!entry.dir,e=>e.on_mouse_down("left",(event,cx)=>{
          this.cursor=this.visibleRows.findIndex(r=>r.path===path);
          this.editor.startDrag(this.physical(path),null,event,cx,true);
        }))
        .child(entry.dir ? svg(`mods/workbench-nav/icons/${open ? "chevronDown" : "chevronRight"}.svg`).size(16).flex_none().text_color(t.dim) : div().w(16).flex_none())
        .child(svg(`mods/workbench-nav/icons/${entry.dir ? "folder" : "file"}.svg`).size(16).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name));
      out.push(this.actions ? this.actions.target(path,entry.dir,row) : row);
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    const review = workspaceLocation() || shared("agent-workbench.review"), at = location(review);
    if (!checking()) {
      if (JSON.stringify(at) !== this.context?.key) this.refresh(cx, at);
      else this.refreshIfDue(cx, at);
    }
    const t = theme();
    if (this.actions?.menu && !this.actions.valid()) this.actions.dismiss(cx, false);
    const request=shared("agent-workbench.open-file");
    const requestId = request ? JSON.stringify(request) : null;
    if (!checking() && request && requestId !== this.openRequest &&
        (request.root === this.root || (request.project && request.project === at.space)) &&
        (request.on === undefined || (request.on || null) === this.on)) {
      this.openRequest = requestId; localStorage.setItem("editor.open-request", requestId);
      this.editor.open(`${request.root}/${request.path}`, cx);
    }
    const cursorPath = this.cursorPath ?? this.compactCursorPath ?? this.visibleRows?.[this.cursor]?.path;
    if(this.reviewCompact)this.compactCursorPath=cursorPath;
    else this.compactCursorPath=null;
    this.cursorPath = null; this.visibleRows=[];
    const header = panelHeader("project-tree-header", t).px(10).gap(5)
        .child(div().flex_1().min_w(0).truncate().font_semibold().tooltip(this.root||"")
          .child([this.root?.replace(/[\\/]+$/, "").split(/[\\/]/).pop(), review?.workspace && review.name].filter(Boolean).join(" · ")))
        .child(div().id("project-collapse").size(24).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).tooltip("Collapse All").cursor_pointer().hover(e=>e.bg(t.hover))
          .on_click((_e,cx)=>{this.folders.clear();if(this.context)this.context.treeRevision=(this.context.treeRevision||0)+1;cx.notify();}).child(svg("mods/workbench-nav/icons/collapseAll.svg").size(16).text_color(t.muted)));
    const tree = panelShell("project-tree-panel", t)
      .child(this.actions ? this.actions.target('',true,header) : header)
       .when(!this.reviewCompact,e=>e.child(v_flex().id("workbench-files-tree").flex_1().min_h(0).rounded(RADIUS.panel).overflow_y_scrollbar().p(6).track_focus(this.treeFocus).track_scroll(this.treeScroll)
         .on_key_down((e,cx)=>{
           if(e.key==='f10'&&e.modifiers?.shift){this.actions?.showSelected(cx);cx.stop_propagation();return;}
          if(e.key==="up"||e.key==="down"){this.cursor=Math.max(0,Math.min(this.visibleRows.length-1,this.cursor+(e.key==="down"?1:-1)));const row=this.visibleRows[this.cursor];if(row&&!row.dir)this.show(row.path,cx);cx.stop_propagation();}
          else if(["left","right","enter"].includes(e.key)){const row=this.visibleRows[this.cursor];if(row?.dir){if(e.key==="enter"||(e.key==="right"&&!this.folders.has(row.path))||(e.key==="left"&&this.folders.has(row.path)))this.toggle(row.path,cx);}else if(row)this.show(row.path,cx);cx.stop_propagation();}
        }).children(this.rows("", 0, [], t))
       .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(11).text_color(t.dim).child(this.error || (this.loading && !this.entries.has("") ? "Loading files…" : this.root ? "No files" : "Select a worktree"))))
       .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))));
    const preview = this.editor.render(cx);
    const cursorIndex = this.visibleRows.findIndex(row => row.path === cursorPath);
    if(!this.reviewCompact)this.cursor = cursorIndex >= 0 ? cursorIndex : Math.max(0, Math.min(this.cursor, this.visibleRows.length - 1));
    return workspaceFrame("workbench-files", t).overflow_hidden().relative()
      .track_focus(this.editor.dragHandle)
      .when(Boolean(this.actions),e=>e.on_mouse_down("right",(event,cx)=>this.actions.popup.position(event,cx)).child(this.actions.layer(t)))
      .on_key_down((event,cx)=>{if(event.key==="escape"&&this.editor.drag){cx.stop_propagation();this.editor.cancelDrag(cx);}})
      .on_window_mouse_move((event,cx)=>this.editor.updateDrag(event,cx))
      .on_window_mouse_up("left",(event,cx)=>this.editor.finishDrag(event,cx))
       .on_size_change((size,cx)=>{
        if(this.editor.drag&&this.dragSize&&(size.width!==this.dragSize.width||size.height!==this.dragSize.height))this.editor.cancelDrag(cx);
         this.dragSize=size;
         const compact=compactReview(size.height/(Number(settings().zoom)||1));
         if(compact!==Boolean(this.reviewCompact)) {
           this.reviewCompact=compact;
           if(compact){this.editor.flush(cx);for(const state of this.editor.states.values())state.blur?.();}
           cx.notify();
         }
      })
      .child(workspaceColumns(tree, preview))
      .when(Boolean(this.editor.drag?.active),e=>e.child(this.editor.dragPreview()));
  }

  async close() { this.context?.watch?.pending?.cancel(); this.actions?.close(); this.treeScroll?.release?.(); await this.editor.close(); }

}
