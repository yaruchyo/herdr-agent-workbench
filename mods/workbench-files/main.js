// Project tree and autosaving tabbed editor pinned to the workbench review checkout.
import { View, div, svg } from "gpui-kit";
import { RADIUS, WORKSPACE } from "./geometry.js";
import { v_flex, h_flex, ScrollHandle, Input, InputState } from "gpui-base";
import { exec, watchFolder, theme, window, shared, checking, settings } from "herdr";
import { EditorArea } from "./editor.js";
import { FileActions } from "./file-actions.js";
import { fileIcon } from './file-icons.js';
import { createContextMenu } from "./context-menu.js";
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

const SEARCH_KINDS = [["files", "Files"], ["folders", "Folders"], ["contents", "Contents"]];

// Searches the selected checkout of each project repository, including collapsed
// folders. Git lists tracked and untracked files without ignored ones. Returns
// project-relative path → whether it is a folder.
export async function searchProject(context, repositories, query, kinds) {
  const relative = root => root === context.cwd ? '' : inside(root, context.cwd) ? root.slice(context.cwd.length + 1) : null;
  const roots = repositories.map(repo => relative(repo.root)).filter(root => root !== null);
  if (!roots.length) roots.push('');
  const needle = query.toLowerCase(), matches = new Map(), seen = new Set();
  const named = path => path.slice(path.lastIndexOf('/') + 1).toLowerCase().includes(needle);
  await Promise.all(roots.map(async root => {
    const prefix = root ? `${root}/` : '';
    const git = async args => {
      const result = await exec("git", ["--no-optional-locks", ...args], { cwd: physicalPath(context, root), on: context.on });
      if (result.code > 1) throw new Error(result.stderr.trim() || "Search failed");
      // Nested repositories report their own files.
      return result.stdout.split("\0").filter(path => path && !path.endsWith('/')).map(path => prefix + path)
        .filter(path => !roots.some(other => other.length > root.length && inside(path, other)));
    };
    if (kinds.files || kinds.folders) for (const file of await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])) {
      if (kinds.files && named(file)) matches.set(file, false);
      if (kinds.folders) for (let folder = parentPath(file); folder && !seen.has(folder); folder = parentPath(folder)) {
        seen.add(folder);
        if (named(folder)) matches.set(folder, true);
      }
    }
    if (kinds.contents) for (const file of await git(["grep", "-z", "-l", "-I", "-i", "-F", "--untracked", "-e", query])) matches.set(file, false);
  }));
  return matches;
}

// Matches plus their parent folders, in the same shape as the browsed tree.
export function searchTree(matches) {
  const entries = new Map(), folders = new Set(), added = new Set();
  for (const [path, dir] of matches) {
    for (let child = path, folder = dir; child && !added.has(child); child = parentPath(child), folder = true) {
      added.add(child);
      const parent = parentPath(child);
      if (!entries.has(parent)) entries.set(parent, []);
      entries.get(parent).push({ name: child.slice(parent ? parent.length + 1 : 0), dir: folder });
      if (parent) folders.add(parent);
    }
  }
  for (const rows of entries.values()) rows.sort(entryOrder);
  return { entries, folders };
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
    this.search = null; this.searchKinds = { files: true, folders: true, contents: false };
    this.searchInput = InputState.new({ placeholder: "Search project…" });
    this.searchInput.on("change", (_e, cx) => this.runSearch(cx));
    this.filterMenu = false; this.filterFocus = cx.focus_handle(); this.filterPopup = createContextMenu(WORKSPACE.outerInset);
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
      if (this.search) this.runSearch(cx);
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

  // The tree on screen: search results while searching, otherwise the browsed folders.
  tree() {
    return this.search ? this.search.results || { entries: new Map(), folders: new Set() } : this;
  }

  runSearch(cx) {
    const text = this.searchInput.value().trim(), context = this.context;
    const previous = this.search?.context === context ? this.search.results : null;
    const request = this.search = text ? { text, context, results: previous, loading: Boolean(context?.cwd) } : null;
    cx.notify();
    if (!request?.loading) return;
    cx.spawn(async cx => {
      await cx.sleep(200);
      if (this.search !== request) return;
      let results = null, error = null;
      try {
        const repositories = shared("agent-workbench.repositories")?.[context.space]?.repositories || [];
        results = searchTree(await searchProject(context, repositories, text, this.searchKinds));
      } catch (e) { error = String(e.message || e); }
      if (this.search !== request || !this.current(context)) return;
      Object.assign(request, { results: results || request.results, error, loading: false });
      cx.notify();
    });
  }

  toggleSearchKind(kind, cx) {
    const kinds = { ...this.searchKinds, [kind]: !this.searchKinds[kind] };
    if (!Object.values(kinds).some(Boolean)) return;
    this.searchKinds = kinds;
    this.runSearch(cx);
  }

  toolbarDropdown(t, id, label, icon, open, show, enabled = true) {
    const color = open ? t.foreground : t.muted;
    return h_flex().id(id).h(24).px(4).gap(2).flex_none().items_center().rounded(RADIUS.control)
      .tooltip(label).text_color(color).when(open,e=>e.bg(t.selected))
      .when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(open?t.selected:t.hover))
        .on_mouse_down('left',(event,cx)=>{
          // Use the rendered state: outside dismissal can fire before this press.
          this.actions.dismiss(cx,false);
          this.filterMenu=false;
          if(open){this.treeFocus.focus();cx.notify();return;}
          this.dropdownAnchor=event?.bounds;
          show(event,cx);
        }))
      .child(icon.text_color(color))
      .child(svg('mods/workbench-nav/icons/triangleDown.svg').size(6).text_color(color));
  }

  filterMenuPanel(t) {
    const dismiss = cx => { this.filterMenu = false; cx.notify(); };
    return v_flex().id("project-search-menu").p(6).gap(2).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .text_size(12).text_color(t.foreground).track_focus(this.filterFocus)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down_out((_e, cx) => dismiss(cx))
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); dismiss(cx); } })
      .children(SEARCH_KINDS.map(([kind, label]) => h_flex().id(`project-search-${kind}`).h(28).px(6).gap(8).items_center().whitespace_nowrap()
        .rounded(RADIUS.control).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleSearchKind(kind, cx))
        .child(div().size(16).flex_none().rounded(RADIUS.checkbox).border_1().flex().items_center().justify_center()
          .border_color(this.searchKinds[kind] ? t.foreground : t.input)
          .when(this.searchKinds[kind], e => e.bg(t.foreground).child(svg("mods/workbench-git/check.svg").size(11).text_color(t.background))))
        .child(label)));
  }

  toggle(path, cx) {
    if (this.search) {
      const folders = this.tree().folders;
      if (folders.has(path)) folders.delete(path); else folders.add(path);
      cx.notify(); return;
    }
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
  // Editor tab activation and plain tree clicks both start a fresh selection.
  set file(path) {
    this.anchor = this.lead = path;
    this.selectedPaths = new Set(path ? [path] : []);
  }
  get file() { return this.lead; }
  selectedRow() { return this.visibleRows?.find(row => row.path === this.file); }
  extendSelection(path, event, cx) {
    const {shift,platform}=event.modifiers||{};
    if(!shift&&!platform)return false;
    cx.stop_propagation();this.treeFocus.focus();
    const rows=this.visibleRows,index=rows.findIndex(row=>row.path===path);
    const start=rows.findIndex(row=>row.path===this.anchor);
    this.cursor=index;
    if(shift && start>=0){
      if(!platform)this.selectedPaths.clear();
      for(const row of rows.slice(Math.min(start,index),Math.max(start,index)+1))this.selectedPaths.add(row.path);
    }else{
      this.anchor=path;
      if(platform&&this.selectedPaths.has(path))this.selectedPaths.delete(path);
      else this.selectedPaths.add(path);
    }
    this.lead=this.selectedPaths.has(path)?path:[...this.selectedPaths].at(-1)||null;
    cx.notify();return true;
  }
  selectAll(cx) {
    this.selectedPaths=new Set(this.visibleRows.map(row=>row.path));
    this.anchor=this.lead=this.visibleRows[this.cursor]?.path||this.visibleRows[0]?.path||null;
    cx.stop_propagation();cx.notify();
  }
  selectRow(path, cx) {
    this.file = path;
    this.cursor = this.visibleRows.findIndex(row => row.path === path);
    this.treeFocus.focus();cx.notify();
  }
  createMenu(event, cx) {
    const row = this.selectedRow();
    const folder = !row ? '' : row.dir ? row.path : parentPath(row.path);
    this.actions.show(folder, true, cx, event, true);
  }
  show(path, cx) {
    if (!path || !cx) return;
    this.editor.open(path.startsWith("/") ? path : this.physical(path), cx);
  }
  deletedPaths(paths,cx) {
    this.file=null;
    this.queueTreeRefresh(paths);
    this.context.catchUp=true;
    this.refresh(cx);
    if(this.search)this.runSearch(cx);
    cx.notify();
  }
  fileActionCompleted(menu, action, result, cx) {
    const source = menu.relative, destination = result.path ? this.logical(result.path) : null;
    const created = action === 'new-file' || action === 'new-folder';
    if (created) {
      if (this.search) { this.searchInput.set_value(''); this.search = null; }
      for (let folder=source; folder; folder=parentPath(folder)) {
        this.folders.add(folder);
        this.context.dirtyFolders.add(folder);
      }
      const siblings = this.entries.get(source) || [];
      const name = destination.split('/').pop();
      if (!siblings.some(entry=>entry.name===name)) {
        this.entries.set(source,[...siblings,{name,dir:action==='new-folder'}].sort(entryOrder));
      }
      this.file = destination;
      this.cursorPath = destination;
    }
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
    if (this.search) this.runSearch(cx);
    cx.notify();
    if (action === 'rename' || action === 'duplicate') this.revealFile(result.path,cx);
    if (created) {
      if (action === 'new-file') this.show(result.path,cx);
      this.scrollToPath(destination,cx);
    }
  }
  scrollToPath(path,cx) {
    const context=this.context;
    cx.timer.after(30,cx=>{
      if(!this.current(context)||this.file!==path)return;
      const index=this.visibleRows.findIndex(row=>row.path===path);
      if(index>=0){this.cursor=index;this.treeScroll.scroll_to_item(index);cx.notify();}
    });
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
        this.selectRow(path,cx);this.scrollToPath(path,cx);
      } catch(error){this.error=String(error);cx.notify();}
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    const { entries, folders } = this.tree();
    for (const entry of entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = folders.has(path), real = this.physical(path);
      this.visibleRows.push({path,dir:entry.dir});
      const selected=this.selectedPaths?.has(path);
      const row = h_flex().id(`file-${path}`).h(24).flex_none().pl(8 + depth * 16).pr(8).gap(5).items_center()
        .when(!selected,e=>e.rounded(RADIUS.control))
        .cursor_pointer().bg(selected?t.selected:t.background).hover(s => s.bg(selected?t.selected:t.hover))
        .when(real !== `${this.root}/${path}`, e => e.tooltip(real))
        .on_mouse_down('left',(event,cx)=>{
          if(this.extendSelection(path,event,cx))return;
          this.selectRow(path,cx);
          if(entry.dir){cx.stop_propagation();this.toggle(path,cx);}
          else this.editor.startDrag(this.physical(path),null,event,cx,true);
        })
        .child(entry.dir ? svg(`mods/workbench-nav/icons/${open ? "chevronDown" : "chevronRight"}.svg`).size(16).flex_none().text_color(t.dim) : div().w(16).flex_none())
        .child(entry.dir ? svg('mods/workbench-nav/icons/folder.svg').size(16).flex_none().text_color(t.muted) : fileIcon(path,t))
        .child(div().flex_1().min_w(0).truncate().child(entry.name));
      out.push(this.actions ? this.actions.target(path,entry.dir,row) : row);
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    // Join adjacent highlights in display order, including across folder boundaries.
    if (depth === 0 && this.selectedPaths?.size) {
      const selected = i => this.selectedPaths.has(this.visibleRows[i]?.path);
      for (let i=0; i<out.length; i++) {
        if (!selected(i)) continue;
        if (!selected(i-1)) out[i].rounded_t(RADIUS.control);
        if (!selected(i+1)) out[i].rounded_b(RADIUS.control);
      }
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
    const shown = this.tree(), empty = !shown.entries.get("")?.length;
    const notice = this.search ? this.search.error || (empty ? (this.search.loading ? "Searching…" : "No matches") : null)
      : this.error || (empty ? (this.loading && !this.entries.has("") ? "Loading files…" : this.root ? "No files" : "Select a worktree") : null);
    const createOpen = Boolean(this.actions.menu?.createOnly && !this.actions.menu.prompt);
    const header = panelHeader("project-tree-header", t).px(6).gap(4)
        .child(div().flex_1().min_w(0).h(24).px(6).border_1().border_color(t.input).rounded(RADIUS.control)
          .child(Input.new(this.searchInput).size_full().text_size(12)))
        .child(this.toolbarDropdown(t,'project-search-filter','Search in',svg('mods/workbench-nav/icons/filter.svg').size(12),
          this.filterMenu,(event,cx)=>{this.filterPopup.open(event);this.filterMenu=true;this.filterFocus.focus();cx.notify();}))
        .child(div().id("project-collapse").size(24).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).tooltip("Collapse All").cursor_pointer().hover(e=>e.bg(t.hover))
          .on_click((_e,cx)=>{this.tree().folders.clear();if(this.context)this.context.treeRevision=(this.context.treeRevision||0)+1;cx.notify();}).child(svg("mods/workbench-nav/icons/collapseAll.svg").size(16).text_color(t.muted)))
        .child(this.toolbarDropdown(t,'project-create','New File or Folder',div().text_size(17).child('+'),
          createOpen,(event,cx)=>this.createMenu(event,cx),Boolean(this.root && !this.on && window()?.platform==='macos')));
    const tree = panelShell("project-tree-panel", t)
      .child(this.actions ? this.actions.target('',true,header) : header)
        .when(!this.reviewCompact,e=>e.child(v_flex().id("workbench-files-tree").flex_1().min_h(0).rounded(RADIUS.panel).overflow_y_scrollbar().p(6).track_focus(this.treeFocus).track_scroll(this.treeScroll)
         .on_mouse_down('left',(_event,cx)=>this.selectRow(null,cx))
         .on_mouse_down('right',(event,cx)=>{
           if(this.actions.rowPress){this.actions.rowPress=false;return;}
           this.selectRow(null,cx);this.actions.show('',true,cx,event);
         })
         .on_key_down((e,cx)=>{
           if(e.keystroke==='cmd-a'||(e.key==='a'&&e.modifiers?.platform)){this.selectAll(cx);return;}
           if(e.key==='f10'&&e.modifiers?.shift){this.actions?.showSelected(cx);cx.stop_propagation();return;}
          if(e.key==="up"||e.key==="down"){this.cursor=Math.max(0,Math.min(this.visibleRows.length-1,this.cursor+(e.key==="down"?1:-1)));const row=this.visibleRows[this.cursor];if(row)this.selectRow(row.path,cx);if(row&&!row.dir)this.show(row.path,cx);cx.stop_propagation();}
          else if(["left","right","enter"].includes(e.key)){const row=this.visibleRows[this.cursor],folders=this.tree().folders;if(row?.dir){if(e.key==="enter"||(e.key==="right"&&!folders.has(row.path))||(e.key==="left"&&folders.has(row.path)))this.toggle(row.path,cx);}else if(row)this.show(row.path,cx);cx.stop_propagation();}
        }).children(this.rows("", 0, [], t))
       .when(Boolean(notice), el => el.child(div().p(8).text_size(11).text_color(t.dim).child(notice)))
       .when(!this.search && this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))));
    const preview = this.editor.render(cx);
    const cursorIndex = this.visibleRows.findIndex(row => row.path === cursorPath);
    if(!this.reviewCompact){
      this.cursor = cursorIndex >= 0 ? cursorIndex : Math.max(0, Math.min(this.cursor, this.visibleRows.length - 1));
      if(this.selectedPaths?.size>1){
        const visible=new Set(this.visibleRows.map(row=>row.path));
        for(const path of this.selectedPaths)if(!visible.has(path))this.selectedPaths.delete(path);
        if(!visible.has(this.lead))this.lead=[...this.selectedPaths].at(-1)||null;
      }
    }
    return workspaceFrame("workbench-files", t).overflow_hidden().relative()
      .track_focus(this.editor.dragHandle)
      .when(Boolean(this.actions),e=>e.on_mouse_down("right",(event,cx)=>this.actions.popup.position(event,cx)).child(this.actions.layer(t)))
      .on_mouse_down("left",(event,cx)=>{
        const button=this.dropdownAnchor;this.dropdownAnchor=null;
        const popup=this.filterMenu?this.filterPopup:this.actions.popup;
        if(button && event.bounds){
          const local_position={x:button.x-event.bounds.x,y:button.y+button.height-event.bounds.y};
          popup.position({...event,local_position},cx);
        }else popup.position(event,cx);
      })
      .child(this.filterPopup.layer("project-search-popup", this.filterMenu ? this.filterMenuPanel(t) : null))
      .on_key_down((event,cx)=>{if(event.key==="escape"&&this.editor.drag){cx.stop_propagation();this.editor.cancelDrag(cx);}})
      .on_window_mouse_move((event,cx)=>this.editor.updateDrag(event,cx))
      .on_window_mouse_up("left",(event,cx)=>this.editor.finishDrag(event,cx))
       .on_size_change((size,cx)=>{
        if(this.editor.drag&&this.dragSize&&(size.width!==this.dragSize.width||size.height!==this.dragSize.height))this.editor.cancelDrag(cx);
         this.dragSize=size;
         const compact=compactReview(size.height/(Number(settings().zoom)||1));
         if(compact!==Boolean(this.reviewCompact)) {
           this.reviewCompact=compact;
           if(compact){this.searchInput.blur();this.filterMenu=false;this.editor.flush(cx);for(const state of this.editor.states.values())state.blur?.();}
           cx.notify();
         }
      })
      .child(workspaceColumns(tree, preview))
      .when(Boolean(this.editor.drag?.active),e=>e.child(this.editor.dragPreview()));
  }

  async close() { this.context?.watch?.pending?.cancel(); this.searchInput?.release(); this.filterFocus?.release?.(); this.actions?.close(); this.treeScroll?.release?.(); await this.editor.close(); }

}
