// octo-git: a commit view (the change tree, checkboxes = staged) beside one
// scrolling side-by-side diff of every changed file, with review comments
// that go to a coding agent. It lives in its space's "Octo Git" tab; the key opens
// that tab, or brings it back. The octo-git layout gives it the terminals' spot
// instead, with a button beside the tab bar.
import { View, div, svg, image } from "gpui-kit";
import { RADIUS } from "./geometry.js";
import { frostedSelection } from "./selection.js";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Scrollbar, ScrollHandle, v_virtual_list, VirtualListScrollHandle, Popup } from "gpui-base";
import { spaces, panes, focused, agents, knownAgents, exec, hc, run, readTextFile, watchFolder, theme, settings, props, closeOverlay, shared, setShared, layout, nextCommand, checking, appHome, window } from "herdr";
import { buildTree, flattenTree, dirPaths, filterFiles } from "./tree.js";
import { splitDiff, sideBySide, unified, addedLines, countLines, gaps, withContext, fileLines } from "./diff.js";
import { anchorOf, wrapText, reviewPrompt, fingerprint, viewedPaths } from "./review.js";
import { BranchMenu } from "./branch-menu.js";
import { markBlocks, wordParts } from "./change-model.js";
import { StagingQueue } from "./staging.js";
import { panelShell, panelHeader, panelBody, workspaceFrame, workspaceColumns, compactReview } from "./panel.js";
import { gitReview, refreshRepositories, repositoryEmptyMessage } from "./repositories.js";
import {activeWorkspace,activeWorkspaceKey,workspaceProject} from './workspaces.js';
import {WorkspaceChanges} from './workspace-controller.js';
import {groupedChanges,normalizeGrouping} from './workspace-changes.js';
import {SplitView} from './split-view.js';

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotePath=false"];
const MAX_FILES = 1000, MAX_ROWS = 1500, MAX_NEW = 200, MAX_NEW_CHARS = 400000;
// Files open by default until the diff holds this many rows; later ones start folded.
const ROW_BUDGET = 6000;
// Herdr 0.1.18 accepts at most 10,000 variable-size virtual-list entries.
const MAX_VISIBLE_ROWS = 10000;
const SIZE = { header: 26, hunk: 24, line: 20, notice: 28, gap: 6 };
// Rows in a virtual list can't have their own click handlers, so a click in the
// diff is placed by its x (px from the list's left edge) against these.
// A file header: chevron, then the checkbox.
const HEADER_PAD = 10, CHEVRON = 12, GAP = 8, BOX = 16;
const CHECK_X = HEADER_PAD + CHEVRON + GAP;
// The header's comment icon sits this far from the right edge; a click within
// COMMENT_ZONE px of it comments on the whole file.
const HEADER_RIGHT = 24, COMMENT_ZONE = 60;
// Left of the comment zone, GitHub's "Viewed" checkbox: a fixed-width button.
const VIEWED = 84;
// The name starts after the checkbox and a 14px file icon. It and the folder are
// 13px mono (≈ 7.8px a character), so the copy button after them is placed, and
// its click found, from their lengths.
const NAME_X = CHECK_X + BOX + GAP + 14 + GAP, HEADER_CHAR = 7.8, COPY = 22;
// A header's change bar: this many 8px blocks, 2px apart.
const STAT = { blocks: 5, size: 8, gap: 2 };
// A line's half: colour bar, line number, the + shown on hover, then the code.
// A click on that gutter comments on the line.
const BAR = 3, NUM = 40, PLUS = 22, GUTTER = BAR + NUM + PLUS;
// The unified view's one column numbers both sides: old, then new.
const UGUTTER = BAR + 2 * NUM + PLUS;
const CENTER = 28;
// Comment cards and the comment box sit in the half their line is on, indented
// to the code (whole-file ones span both). Card text is wrapped here (12px mono
// ≈ 7.2px a character) so each row's height is known before it's drawn.
// `space` is the room kept above a card and below it.
const CARD = { margin: 12, pad: 12, head: 30, line: 18, char: 7.2, icon: 24, space: 6 };
// The comment box: three rows, its buttons right-aligned in the last.
const DRAFT = { head: 34, body: 112, foot: 46, save: 84, cancel: 72, gap: 8 };
// Review comments per repo, kept in shared state so they outlast the tab. The
// key keeps the mod's first name ("git-ui"), so comments saved then still show.
const REVIEWS = "git-ui.reviews";
// Files marked "Viewed", per repo: { path: fingerprint of its changes then }.
const VIEWED_KEY = "octo-git.viewed";
const GROUPING_KEY = "agent-workbench.commit-grouping";
const GROUPING_OPTIONS = [["directory", "Directory"], ["repository", "Repository"], ["status", "Status"]];
const MESSAGE_HEIGHT_KEY = "agent-workbench.commit-message-height";
const MESSAGE_SIZE = { min: 32, max: 400, handle: 6, padding: 8, gap: 8, actions: 28, tree: 72 };

const icon = (name) => `mods/workbench-git/${name}.svg`;
const jb = (name) => svg(`mods/workbench-nav/icons/${name}.svg`).size(16).text_color(theme().muted);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Where the active space is, as Herdr's sidebar has it: the focused terminal's
// live folder when it's in this space, else its first terminal's, else where the
// space was made.
function location() {
  const space = spaces().find((s) => s.active), f = focused(), ps = panes();
  const here = Boolean(space) && f?.space === space.id, tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const pane = here && f.pane ? ps.find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || (here ? f.cwd : null) || ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space?.folder, on };
}

// The octo-git layout gives octo-git the terminals' spot instead of a tab: a stack
// VIEW whose children are "main" (the tab's terminals) and "git" (this mod, with
// props { view: true }). The button beside the tab bar (props { button: true })
// flips it.
const VIEW = "review-view";
function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}
const viewStack = () => { const stack = findNode(layout(), VIEW); return stack?.children?.some((c) => c.id === "git") ? stack : null; };

// The key (mod.open) and the button land here. With the view, it flips between
// Git and the terminals; otherwise it shows the space's Octo Git tab, made from
// where the focused pane is the first time.
function openTab() {
  const stack = viewStack();
  if (stack) return run("layout.select", { stack: VIEW, child: stack.active === "git" ? "main" : "git" });
  const space = spaces().find((s) => s.active);
  if (!space) return;
  const ids = new Set(space.tabs.map((t) => t.id));
  const pane = panes().find((p) => p.mod === "octo-git" && ids.has(p.tab));
  if (pane) return run("tab.select", { id: pane.tab });
  const { cwd, on } = location();
  run("tab.new", { space: space.id, name: "Octo Git", mod: "workbench-git", props: { folder: cwd, on, space: space.id } });
}

// Porcelain XY → what the tree shows and whether the checkbox is full, partial or empty.
function fileOf(entry) {
  const x = entry[0], y = entry[1], path = entry.slice(3), untracked = x === "?";
  const conflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
  const status = conflict ? "U" : untracked || x === "A" ? "A" : x === "D" || y === "D" ? "D" : "M";
  const inIndex = !untracked && !conflict && x !== " ", inTree = untracked || conflict || y !== " ";
  return { path, status, untracked, staged: inIndex && !inTree ? "all" : inIndex ? "some" : "none", add: 0, del: 0, binary: false };
}

export default class GitUi extends View {
  get busy() { return Boolean(this._busy); }
  set busy(value) {
    this._busy = Boolean(value);
    if (this.pinned) {
      if(this._busy){this.operationToken ||= `commit-${Date.now()}-${Math.random()}`;setShared("agent-workbench.git-operation",this.operationToken);setShared("agent-workbench.git-busy",true);}
      else if(this.operationToken&&shared("agent-workbench.git-operation")===this.operationToken){setShared("agent-workbench.git-operation",null);setShared("agent-workbench.git-busy",false);this.operationToken=null;}
    }
  }

  init(_props, cx) {
    const p = _props || props() || {};
    if (p.overlay) { this.launcher = true; openTab(); closeOverlay(p.overlay); return; }
    if (p.button) { this.asButton = true; return; }
    this.pinned = true;
    this.busy = false;
    this.where = this.pinned ? this.reviewLocation() : p.folder ? { cwd: p.folder, on: p.on ?? null } : location();
    this.space = p.space ?? focused()?.space ?? null;
    // In the view (no tab of its own), it follows the active space, and the
    // repo of the terminal you were in when Git was shown.
    this.view = Boolean(p.view || this.pinned);
    if (this.view) this.space = spaces().find((s) => s.active)?.id ?? null;
    this.files = []; this.byPath = new Map(); this.diffs = new Map();
    this.collapsedDirs = new Set(); this.openFiles = new Map();
    this.items = []; this.sizes = []; this.headerIndex = new Map();
    this.tree = buildTree([]); this.treeRows = [];
    this.grouping=normalizeGrouping(shared(GROUPING_KEY));this.groupingOpen=false;this.groupingCursor=0;
    this.groupingFocus=cx.focus_handle();this.groupingClosedAt=0;
    // The tree's filter. Folders closed while filtering are kept apart and
    // forgotten when the text changes, so the matches always show first.
    this.query = ""; this.filterCollapsed = new Set();
    this.filterInput = InputState.new({ placeholder: "Filter files…" });
    this.filterInput.on("change", (_e, cx) => this.setQuery(this.filterInput.value(), cx));
    this.filterInput.on("focus", (_e, cx) => { this.filtering = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.filtering = false; cx.notify(); });
    this.scroll = VirtualListScrollHandle.new();
    this.repositoryScroll = ScrollHandle.new();
    this.treeFocus = cx.focus_handle();
    this.treeCursor = 0;
    this.diffFocus=cx.focus_handle();this.highlighted=new Set();this.details=new Map();this.detailRequest=0;
    this.histories=new Map();this.stagedView=false;this.editMenu=null;this.rollbackDialog=null;
    this.stagingQueue=null;
    // "split" or "unified"; the items the list last drew, top to bottom; whether
    // the file panel (tree and commit box) shows.
    this.layout = "split"; this.top = 0; this.bottom = 0; this.panel = true;
    this.message = "";
    this.textarea = TextareaState.new({ placeholder: "Commit message" });
    this.textarea.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.textarea.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.textarea.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.textarea.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    // Lines shown around the changes, per file: new-file ranges, and the file's
    // text they come from (read on the first expand, again on each reload).
    this.revealed = new Map(); this.sources = new Map();
    this.diffWidth = 0; this.diffHeight = 0; this.keyIndex = new Map(); this.commentCount = new Map(); this.order = [];
    this.draft = null; this.commentText = ""; this.submitting = false; this.closedAt = 0; this.known = []; this.target = null;
    this.commentInput = TextareaState.new({ placeholder: "Leave a comment" });
    this.commentInput.on("change", (_e, cx) => {
      const had = Boolean(this.commentText.trim());
      this.commentText = this.commentInput.value();
      if (had !== Boolean(this.commentText.trim())) cx.notify();
    });
    this.noteInput = TextareaState.new({ placeholder: "Leave a note for the agent (optional)" });
    this.branches = new BranchMenu(this, cx);
    this.loadedAt = 0;
    this.workspace=new WorkspaceChanges(this);
    this.splitView=new SplitView(this);
    if(!checking())this.refresh(cx);
    // A Git tab in the background only notes that something changed, and
    // catches up when it's shown again.
    cx.timer.every(2000, (cx) => {
      if (this.shown() && (this.stale || Date.now() - this.loadedAt >= 10000)) this.refresh(cx);
    });
    if (this.view) cx.timer.every(250, (cx) => this.follow(cx));
    if (!checking()) cx.spawn(async cx => { for (;;) {
      const command=(await nextCommand()).split(".").pop();
      if(command==="next-change")this.stepChange(1,cx);
      else if(command==="previous-change")this.stepChange(-1,cx);
      else if(command==="next-file")this.moveFile(1,cx);
      else if(command==="previous-file")this.moveFile(-1,cx);
      else if(command==="refresh"){refreshRepositories();this.refresh(cx);}
      else if(command==="show-diff")this.showDiff(cx);
      else if(command==="rollback")this.askRollback(cx);
      else if(command==="review-staged")this.reviewStaged(cx);
      else if(command==="group-by")this.toggleGroupingMenu(cx);
      else if(command==="group-directory")this.toggleGrouping("directory",cx);
      else if(command==="group-repository")this.toggleGrouping("repository",cx);
      else if(command==="group-status")this.toggleGrouping("status",cx);
      else if(command==="dismiss"){this.editMenu=null;this.rollbackDialog=null;this.dismissGrouping(cx);}
      else if(command==="source"&&this.selected){const file=this.workspace?.file(this.selected);setShared("agent-workbench.open-file",{root:file?.member.cwd||this.root,path:file?.rawPath||this.selected,on:this.on,project:shared("agent-workbench.project"),at:Date.now()});run("workbench-nav.files",{});}
    }});
  }

  shown() {
    if (this.view) return viewStack()?.active === "git";
    if (!this.space) return true;
    const space = spaces().find((s) => s.id === this.space), tab = space?.active && space.tabs.find((t) => t.active);
    return Boolean(tab && panes().some((p) => p.tab === tab.id && p.mod === "octo-git"));
  }

  reviewLocation() {
    if(this.workspace){const member=this.workspace.file(this.selected)?.member||activeWorkspace()?.members[0];return {cwd:member?.cwd||null,on:member?.on||null};}
    const selected = gitReview();
    return { cwd: selected?.cwd || null, on: selected?.on || null };
  }

  matchesReview() {
    if(this.workspace)return this.workspace.current()&&!this.loading&&(!shared("agent-workbench.git-busy")||this.busy);
    return (!shared("agent-workbench.git-busy") || this.busy) && (!this.pinned || (this.root === this.reviewLocation().cwd && this.on === this.reviewLocation().on && !this.loading));
  }

  // The view: shown again or in another space, it takes that space's repo (see
  // location()). Herdr's tab bar can't bring the terminals back, so another tab
  // chosen in the same space while Git shows does that here.
  follow(cx) {
    if(this.workspace)return this.workspace.follow(cx);
    if (this.pinned) {
      const where = this.reviewLocation();
      if (where.cwd !== this.where.cwd || where.on !== this.where.on) {
        this.where = where;
        this.root = null;
        this.forget();
        this.setFiles([], new Map());
        this.message = ""; this.textarea.set_value("");
        this.note = null; this.done = null; this.error = null; this.branch = ""; this.head = "";
        this.branches.open = false; this.branches.dialog = null;
        this.refresh(cx);
      }
      return;
    }
    const visible = this.shown(), space = spaces().find((s) => s.active), tab = space?.tabs.find((t) => t.active)?.id ?? null;
    const moved = space?.id === this.viewSpace && tab !== this.viewTab;
    this.viewTab = tab;
    if (visible && moved && this.wasShown) { run("layout.select", { stack: VIEW, child: "main" }); this.wasShown = false; return; }
    if (visible && (!this.wasShown || space?.id !== this.viewSpace)) {
      const where = location(), id = space?.id ?? null;
      if (id !== this.space || where.cwd !== this.where.cwd || where.on !== this.where.on) { this.space = id; this.where = where; this.refresh(cx); }
    }
    this.viewSpace = space?.id ?? null;
    this.wasShown = visible;
  }

  // The button at the tab bar's right end, drawn like its Files and Changes
  // buttons on the bar's own background and bottom border.
  renderButton() {
    const t = theme(), on = viewStack()?.active === "git";
    return h_flex().size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("octo-git-button").h(26).px(8).gap(5).flex_none().items_center().rounded(RADIUS.control)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .when(on,e=>frostedSelection(e,t,26))
        .hover((s) => s.bg(on ? t.selected : t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openTab())
        .child(svg(icon("branch")).size(14)).child("Octo Git"));
  }

  // Another repo: what was opened, expanded or selected in the last one goes.
  forget() {
    this.messageSizeDrag=null;
    if(this.splitView){this.splitView.cache.clear();this.splitView.model=null;this.splitView.drag=null;}
    this.collapsedDirs = new Set(); this.openFiles = new Map(); this.revealed = new Map(); this.sources = new Map();
    this.selected = null; this.draft = null; this.query = ""; this.filterInput.set_value(""); this.filterCollapsed = new Set();
    this.branches.refs = { local: [], remote: [], tags: [] }; this.branches.recent = [];
    this.details?.clear();this.detailRequest++;this.highlighted=new Set();this.editMenu=null;this.rollbackDialog=null;this.stagedView=false;this.keepSelected=null;this.groupingOpen=false;
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.pendingWatch?.cancel();
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watched === root) {
          const pending = watchFolder(root);
          this.pendingWatch = pending;
          await pending;
          if (this.watched !== root) break;
          if (this.shown()) this.refresh(cx); else this.stale = true;
        }
      } catch { if (this.watched === root) this.watched = null; }
    });
  }

  refresh(cx) {
    if(this.workspace)return this.workspace.refresh(cx);
    if (this.loading || this.busy || (shared("agent-workbench.git-busy") && !this.busy)) { this.again = true; return; }
    const { cwd, on } = this.where;
    if (!cwd) { this.root=null;this.setFiles([],new Map());this.error = repositoryEmptyMessage(); cx.notify(); return; }
    this.loading = true; this.again = false; this.stale = false; this.loadedAt = Date.now();
    cx.spawn(async (cx) => {
      try { await this.load(cwd, on, cx); }
      catch (e) { this.error = String(e?.message ?? e); }
      finally {
        this.loading = false;
        if (this.stagingQueue) this.drainStaging(cx);
        else if (this.again) this.refresh(cx);
        cx.notify();
      }
    });
  }

  async load(cwd, on, cx) {
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
    if (this.pinned && (cwd !== this.reviewLocation().cwd || on !== this.reviewLocation().on)) return;
    if (top.code !== 0) { this.root = null; this.setFiles([], new Map()); this.error = `Not a git repository: ${cwd}`; return; }
    const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
    const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
    if (status.code !== 0) throw new Error(status.stderr.trim());
    const hasHead = (await git(["rev-parse", "--verify", "-q", "HEAD"])).code === 0;
    const branch = (await git(["branch", "--show-current"])).stdout.trim();
    const head = branch || !hasHead ? "" : (await git(["rev-parse", "--short", "HEAD"])).stdout.trim();
    // A merge or rebase stopped partway leaves these behind; the bar under the header offers Abort and Continue.
    const gitDir = (await git(["rev-parse", "--absolute-git-dir"])).stdout.trim();
    const exists = async (name) => (await readTextFile(`${gitDir}/${name}`, { on }).catch(() => null)) !== null;
    const progress = await exists("MERGE_HEAD") ? "merge" : await exists("rebase-merge/head-name") || await exists("rebase-apply/head-name") ? "rebase" : null;
    const entries = status.stdout.split("\0").filter(Boolean);
    const files = entries.slice(0, MAX_FILES).map(fileOf), byPath = new Map(files.map((f) => [f.path, f]));

    const numstats = hasHead ? [["diff", "HEAD"]] : [["diff", "--cached"], ["diff"]];
    for (const args of numstats) {
      const r = await git([...args, "--numstat", "-z", "--no-renames"]);
      if (r.code !== 0) throw new Error(r.stderr.trim());
      for (const entry of r.stdout.split("\0")) {
        const [a, d, ...rest] = entry.split("\t"), file = byPath.get(rest.join("\t"));
        if (!file) continue;
        file.add += Number(a) || 0; file.del += Number(d) || 0; file.binary = a === "-";
      }
    }

    // One `git diff` for every tracked file; new files are read whole.
    let blocks = new Map(), tooBig = false;
    if (hasHead) {
      try {
        const r = await git(["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U3"]);
        if (r.code !== 0) throw new Error(r.stderr);
        blocks = splitDiff(r.stdout);
      } catch { tooBig = true; }
    }
    const diffs = new Map();
    for (const file of files) file.sig = fingerprint(`${file.status}:${file.add}:${file.del}`);
    const fresh = files.filter((f) => f.untracked || (!hasHead && f.status === "A"));
    await Promise.all(fresh.map(async (file, i) => {
      if (i >= MAX_NEW) return diffs.set(file.path, { notice: `Not read: more than ${MAX_NEW} new files` });
      const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
      if (text === null) return diffs.set(file.path, { notice: "Cannot preview this file (binary, too large or unreadable)" });
      if (text.includes("\0")) return diffs.set(file.path, { notice: "Binary file" });
      file.add = countLines(text); file.sig = fingerprint(text);
      diffs.set(file.path, this.rowsOf(addedLines(text.slice(0, MAX_NEW_CHARS))));
    }));
    for (const file of files) {
      if (diffs.has(file.path)) continue;
      const block = blocks.get(file.path);
      if (file.binary || block?.binary) diffs.set(file.path, { notice: "Binary file" });
      else if (tooBig) diffs.set(file.path, { notice: "The diff is too large to show" });
      else if (!block?.lines.length) diffs.set(file.path, { notice: "No text changes" });
      else { diffs.set(file.path, this.rowsOf(block.lines)); file.sig = fingerprint(block.lines.join("\n")); }
    }

    const sources = new Map();
    await Promise.all([...this.revealed.keys()].filter((path) => byPath.has(path)).map(async (path) => {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text !== null) sources.set(path, fileLines(text));
    }));

    if (this.pinned && (cwd !== this.reviewLocation().cwd || on !== this.reviewLocation().on)) return;
    if (this.root && (root !== this.root || on !== this.on)) this.forget();
    this.root = root; this.on = on; this.hasHead = hasHead; this.branch = branch; this.head = head; this.progress = progress;
    this.limited = entries.length > MAX_FILES; this.error = null; this.sources = sources;
    this.setFiles(files, diffs);
    if (this.pinned) setShared("agent-workbench.git-context", { root, on, branch, files: files.length });
    this.watch(root, cx);
    if(this.selected&&!this.stagingQueue)await this.loadDetail(this.selected,cx);
  }

  rowsOf(lines) {
    const cap = (rows) => rows.length > MAX_ROWS ? { rows: rows.slice(0, MAX_ROWS), more: true } : { rows };
    return { split: cap(sideBySide(lines, MAX_ROWS + 1)), unified: cap(unified(lines, MAX_ROWS + 1)) };
  }

  setFiles(files, diffs) {
    // No staging writer runs while a full refresh is loading. Adopt its fresh
    // index state, then overlay every click queued during the read.
    if(this.stagingQueue&&this.stagingContext(this.stagingQueue)){
      this.stagingQueue.observe(files);this.stagingQueue.paint(files);
    }
    this.files = files; this.diffs = diffs; this.byPath = new Map(files.map((f) => [f.path, f]));
    if (!this.selected||(!this.byPath.has(this.selected)&&this.keepSelected!==this.selected)) this.selected = files[0]?.path || null;
    if(this.highlighted){this.highlighted=new Set([...this.highlighted].filter(path=>this.byPath.has(path)));}
    for (const path of this.openFiles.keys()) if (!this.byPath.has(path)) this.openFiles.delete(path);
    for (const path of this.revealed.keys()) if (!this.byPath.has(path)) this.revealed.delete(path);
    this.rebuild();
  }

  // The files marked "Viewed" whose changes are still the ones that were marked.
  get viewed() { return viewedPaths(this.reviewKey ? shared(VIEWED_KEY)?.[this.reviewKey] : null, this.files); }

  // As on GitHub: a viewed file folds, and unmarking it opens it again. Marks
  // that no longer match are dropped as they're saved.
  toggleViewed(path, cx) {
    const file = this.byPath.get(path);
    if (!file || !this.reviewKey) return;
    const all = { ...(shared(VIEWED_KEY) ?? {}) }, marks = {};
    for (const p of this.viewed) if (p !== path) marks[p] = this.byPath.get(p).sig;
    if (!this.viewed.has(path)) marks[path] = file.sig;
    if (Object.keys(marks).length) all[this.reviewKey] = marks; else delete all[this.reviewKey];
    setShared(VIEWED_KEY, all);
    this.openFiles.delete(path);
    this.rebuild();
    cx.notify();
  }

  get reviewKey() { return this.root ? `${this.on ?? ""}:${this.root}` : null; }
  get comments() { return (this.reviewKey && shared(REVIEWS)?.[this.reviewKey]) || []; }

  saveComments(list) {
    const all = { ...(shared(REVIEWS) ?? {}) };
    if (list.length) all[this.reviewKey] = list; else delete all[this.reviewKey];
    setShared(REVIEWS, all);
    this.rebuild();
  }

  // Where a card or the comment box spans, in px from the list's left edge:
  // "L" and "R" are the halves of the diff, "full" both. Unified, a line's
  // comments span the one column, indented to the code.
  span(place) {
    const width = this.diffWidth, half = (width - CENTER) / 2;
    if (place !== "full" && this.layout === "unified") return { left: UGUTTER, right: width - CARD.margin };
    if (place === "L") return { left: GUTTER, right: half - CARD.margin };
    if (place === "R") return { left: half + CENTER + GUTTER, right: width - CARD.margin };
    return { left: CARD.margin, right: width - CARD.margin };
  }

  // The tree and the diff's rows follow the files, what's folded, the comments
  // and the comment being written.
  rebuildTree() {
    if(this.workspace){
      const result=groupedChanges(this.files,this.query.trim()?this.filterCollapsed:this.collapsedDirs,this.query,this.grouping,
        activeWorkspace()?.root||workspaceProject()?.root||"");
      this.treeRows=result.rows;this.fileOrder=result.order;this.tree={paths:result.order};return result.order;
    }
    const tree = buildTree(this.files), filtered = Boolean(this.query.trim());
    this.tree = filtered ? buildTree(filterFiles(this.files, this.query)) : tree;
    const shownFiles=filtered?filterFiles(this.files,this.query):this.files;
    const collapsed=filtered?this.filterCollapsed:this.collapsedDirs;
    this.treeRows=[];
    for(const [group,title,files] of [
      ["tracked","Changes",shownFiles.filter(f=>!f.untracked)],
      ["unversioned","Unversioned Files",shownFiles.filter(f=>f.untracked)]
    ]){
      if(!files.length&&group==="unversioned")continue;
      const groupTree=buildTree(files);
      const groupCollapsed=new Set([...collapsed].filter(p=>p.startsWith(`${group}:`)).map(p=>p.slice(group.length+1)));
      const rows=flattenTree(groupTree,groupCollapsed);
      for(const row of rows){row.key=`${group}:${row.key}`;row.group=group;if(row.root)row.label=title;}
      this.treeRows.push(...rows);
    }
    const allFiles = flattenTree(tree, new Set()).filter((r) => r.kind === "file").map((r) => r.file.path);
    this.fileOrder = allFiles;
    return allFiles;
  }

  rebuild() {
    const allFiles=this.rebuildTree();
    const order = this.selected && (allFiles.includes(this.selected)||this.details?.has(this.selected)) ? [this.selected] : [];
    const items = [], sizes = [], headerIndex = new Map(), keyIndex = new Map(), commentCount = new Map();
    const push = (item, size) => { keyIndex.set(item.key, items.length); items.push(item); sizes.push(size); };
    const draft = this.draft;
    let drafted = false;
    const pushDraft = (place) => {
      drafted = true;
      push({ kind: "draft", part: "head", key: "d:head", place }, CARD.space + DRAFT.head);
      push({ kind: "draft", part: "body", key: "d:body", place }, DRAFT.body);
      push({ kind: "draft", part: "foot", key: "d:foot", place }, DRAFT.foot + CARD.space);
    };
    // A card being edited turns into the comment box, in its place.
    const pushComment = (comment, place, tone, detached) => {
      if (draft?.id === comment.id) return pushDraft(place);
      const { left, right } = this.span(place);
      const lines = wrapText(comment.text, Math.max(12, Math.floor((right - left - 2 - 2 * CARD.pad) / CARD.char)));
      push({ kind: "card", part: "head", key: `c:${comment.id}:head`, comment, place, tone, detached }, CARD.space + CARD.head);
      push({ kind: "card", part: "body", key: `c:${comment.id}:body`, comment, place, tone, lines }, lines.length * CARD.line + 18 + CARD.space);
    };
    const comments = this.comments;
    for (const c of comments) commentCount.set(c.path, (commentCount.get(c.path) ?? 0) + 1);
    let budget = ROW_BUDGET;
    // Kept for drawing: the headers and the toolbar's count read it every frame.
    const viewed = this.viewedNow = this.viewed;
    for (const path of order) {
      const entry = this.diffs.get(path) ?? { notice: "Loading…" }, diff = entry[this.layout] ?? entry, rows = diff.rows ?? [];
      const open = this.openFiles.get(path) ?? true;
      if (open) budget -= rows.length;
      headerIndex.set(path, items.length);
      // Filename is shown once in the editor title, not again inside the patch.
      if (open) {
        const lines = this.sources.get(path) ?? null;
        const shown = withContext(rows, gaps(rows, { total: lines?.length ?? null, cut: Boolean(diff.more) }), { revealed: this.revealed.get(path), lines });
        // Each line comment goes under its line, in that line's half; whole-file
        // comments, and ones whose line has left the diff, go under the header.
        const atLine = new Map();
        for (const row of shown) {
          if (row.kind !== "line") continue;
          if (row.right) atLine.set(`R${row.right.number}`, []);
          if (row.left?.type === "del") atLine.set(`L${row.left.number}`, []);
        }
        for (const c of comments) {
          if (c.path !== path) continue;
          const list = atLine.get(anchorOf(c));
          if (list) list.push(c); else pushComment(c, "full", "accent", c.line != null);
        }
        if (draft && !draft.id && draft.path === path && draft.line == null) pushDraft("full");
        if (diff.notice||entry.notice) push({ kind: "notice", key: `n:${path}`, text: diff.notice||entry.notice }, SIZE.notice);
        const under = (side, number, tone) => {
          for (const c of atLine.get(`${side}${number}`)) pushComment(c, side, tone, false);
          if (draft && !draft.id && draft.path === path && draft.side === side && draft.line === number) pushDraft(side);
        };
        // A diff row keeps its key (`r:`) whatever is shown around it.
        shown.forEach((row) => {
          const key = row.kind === "expand" ? `e:${path}:${row.dir}:${row.from}` : row.context ? `x:${path}:${row.context}` : `r:${path}:${row.index}`;
          if(row.kind!=="hunk")push({ ...row, key, path }, row.kind === "line" ? SIZE.line : SIZE.hunk);
          if (row.kind !== "line") return;
          if (row.left?.type === "del") under("L", row.left.number, "ansi1");
          if (row.right) under("R", row.right.number, row.right.type === "add" ? "ansi2" : "accent");
        });
        if (diff.more) push({ kind: "notice", key: `m:${path}`, text: `Showing the first ${MAX_ROWS.toLocaleString()} lines` }, SIZE.notice);
        // Its line left the diff while it was being written: keep it on screen.
        if (draft && !draft.id && draft.path === path && !drafted) pushDraft("full");
      }
      push({ kind: "gap", key: `g:${path}` }, SIZE.gap);
    }
    // Context expansion and review comments also consume entries. Fold large
    // diffs as needed, keeping the selected file and active draft open last.
    // Every file stays in the tree and keeps its header in the diff view.
    if (items.length > MAX_VISIBLE_ROWS) {
      let count = items.length;
      const candidates = order.map((path, i) => {
        const start = headerIndex.get(path);
        const end = i + 1 < order.length ? headerIndex.get(order[i + 1]) : items.length;
        return { path, saved: end - start - 2, protected: path === this.selected || path === draft?.path };
      }).filter(file => file.saved > 0)
        .sort((a, b) => Number(a.protected) - Number(b.protected) || b.saved - a.saved);
      for (const file of candidates) {
        this.openFiles.set(file.path, false);
        count -= file.saved;
        if (count <= MAX_VISIBLE_ROWS) break;
      }
      if (count < items.length) return this.rebuild();
    }
    this.items = items; this.sizes = sizes; this.headerIndex = headerIndex;
    this.keyIndex = keyIndex; this.commentCount = commentCount; this.order = order;
  }

  stagingContext(queue=this.stagingQueue) {
    const review=this.reviewLocation();
    return Boolean(queue)&&queue.root===this.root&&queue.on===this.on&&
      (!this.pinned||(queue.root===review.cwd&&queue.on===review.on));
  }

  // Accept input during our own staging writes and reads. Other Git mutations
  // keep their existing exclusion, and a different checkout is never targeted.
  stage(all, add, cx) {
    if(this.workspace)return this.workspace.stage(all,add,cx);
    const review=this.reviewLocation();
    if(!this.root||(this.pinned&&(this.root!==review.cwd||this.on!==review.on)))return;
    if(this.stagingQueue&&!this.stagingContext())return;
    if(!this.stagingQueue&&(this.busy||shared("agent-workbench.git-busy")))return;
    const paths = all.filter((path) => { const f = this.byPath.get(path); return f && f.staged !== (add ? "all" : "none"); });
    if(!paths.length)return;
    if(!this.stagingQueue)this.stagingQueue=new StagingQueue(this.root,this.on,this.files);
    this.stagingQueue.request(paths,add);this.stagingQueue.paint(this.files);
    this.rebuildTree();
    this.busy = true; this.note = null; this.done = null;
    this.drainStaging(cx);cx.notify();
  }

  toggleStage(paths,cx) {
    // Read live intent, not the cloned file/folder captured by a prior render.
    const files=paths.map(path=>this.byPath.get(path)).filter(Boolean);
    if(files.length)this.stage(files.map(file=>file.path),!files.every(file=>file.staged==="all"),cx);
  }

  drainStaging(cx) {
    const queue=this.stagingQueue;
    if(!queue||queue.running||this.loading)return;
    queue.running=true;
    cx.spawn(async cx=>{
      const current=()=>this.stagingQueue===queue&&this.stagingContext(queue);
      const git=args=>exec("git",["--literal-pathspecs",...args],{cwd:queue.root,on:queue.on});
      try {
        while(current()) {
          const batch=queue.nextBatch();
          if(batch.length){
            let command=["add","-A"];
            if(!batch[0].add){
              const head=await git([...READ,"rev-parse","--verify","-q","HEAD"]);
              if(head.code!==0&&head.code!==1)throw Error(head.stderr.trim()||"Cannot read HEAD");
              command=head.code===0?["restore","--staged"]:["rm","--cached","-r","-q"];
            }
            if(!current())break;
            const result=await git([...command,"--",...batch.map(item=>item.path)]);
            if(result.code!==0)throw Error((result.stderr||result.stdout).trim());
            queue.complete(batch);
          }else{
            const version=queue.version;
            const result=await git([...READ,"status","--porcelain=v1","-z","--no-renames","--untracked-files=all"]);
            if(result.code!==0)throw Error((result.stderr||result.stdout).trim());
            if(!current())break;
            queue.verify(result.stdout.split("\0").filter(Boolean).map(fileOf),version);
            queue.paint(this.files);this.rebuildTree();cx.notify();
            if(!queue.targets.size)break;
          }
        }
      }catch(error){
        if(current()){
          this.note=`Staging failed: ${error.message||error}`;
          queue.targets.clear();queue.paint(this.files);this.rebuildTree();
        }
      }finally{
        if(this.stagingQueue===queue){
          this.stagingQueue=null;this.busy=false;
          this.refresh(cx);cx.notify();
        }
      }
    });
  }

  // With `push`, the push dialog opens once the commit is made (Commit and Push…).
  commit(cx, push = false) {
    if(this.workspace)return this.workspace.commit(cx,push);
    const message = this.message.trim();
    if (!message || !this.root || this.busy || !this.matchesReview() || !this.files.some((f) => f.staged !== "none")) return;
    const root = this.root, on = this.on;
    this.busy = true; this.note = null; this.done = null;
    cx.spawn(async (cx) => {
      let made = false;
      try {
        const r = await exec("git", ["commit", "-m", message], { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        this.done = r.stdout.split("\n")[0];
        this.message = ""; this.textarea.set_value("");
        made = true;
      } catch (e) { this.note = `Commit failed: ${e?.message ?? e}`; }
      finally { this.busy = false; this.refresh(cx); cx.notify(); }
      if (made && push) this.branches.pushCurrent(cx);
    });
    cx.notify();
  }

  setQuery(query, cx) {
    if (query === this.query) return;
    this.query = query; this.filterCollapsed = new Set();
    this.rebuild();
    cx.notify();
  }

  // Closing a folder closes every folder under it too, and they stay closed
  // when it opens again.
  toggleDir(row, cx) {
    const collapsed = this.query.trim() ? this.filterCollapsed : this.collapsedDirs;
    if (row.open) for (const path of dirPaths(row.node)) collapsed.add(`${row.group}:${path}`);
    else collapsed.delete(`${row.group}:${row.node.path}`);
    this.rebuild();
    cx.notify();
  }

  // Where a header's copy button sits, in px from the list's left edge: after the
  // folder path, or as far along as the counts and comment icon leave room for.
  copyX(file) {
    const slash = file.path.lastIndexOf("/"), name = file.path.length - slash - 1, folder = slash + 1;
    const counts = [file.add > 0 && `+${file.add}`, file.del > 0 && `−${file.del}`].filter(Boolean);
    const stat = file.add + file.del ? GAP + STAT.blocks * (STAT.size + STAT.gap) - STAT.gap : 0;
    const right = counts.reduce((w, c) => w + GAP + c.length * HEADER_CHAR, 0) + stat + GAP + VIEWED + GAP + COMMENT_ZONE + HEADER_RIGHT;
    const text = name * HEADER_CHAR + (folder ? 10 + folder * HEADER_CHAR : 0);
    return NAME_X + Math.max(0, Math.min(text + 10, this.diffWidth - NAME_X - right - COPY));
  }

  // The path relative to the repo; the button shows a check for a moment.
  copyPath(path, cx) {
    cx.write_to_clipboard(this.workspace?.file(path)?.rawPath||path);
    this.copied = path;
    cx.timer.after(1500, (cx) => { if (this.copied === path) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // An expander shows its lines from the file as it is now (the diff's new
  // side), read the first time.
  expand(item, cx) {
    const path = item.path;
    this.revealed.set(path, [...(this.revealed.get(path) ?? []), [item.from, item.to]]);
    if (this.sources.has(path)) { this.rebuild(); cx.notify(); return; }
    const file=this.workspace?.file(path),root = file?.member.cwd||this.root, on = file?.member.on||this.on;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${root}/${file?.rawPath||path}`, { on }).catch(() => null);
      this.sources.set(path, text === null ? [] : fileLines(text));
      this.rebuild();
      cx.notify();
    });
  }

  toggleFile(path, cx) {
    const item = this.items[this.headerIndex.get(path)];
    this.openFiles.set(path, !item?.open);
    this.rebuild();
    cx.notify();
  }

  // A tree click: open that file's diff and bring its header to the top.
  reveal(path, cx) {
    if(path===this.selected&&this.openFiles.get(path)!==false&&this.items.some(item=>item.path===path)){
      this.treeCursor=Math.max(0,this.treeRows.findIndex(row=>row.file?.path===path));
      cx.notify();return;
    }
    if(path!==this.selected){this.stagedView=false;this.copySelection=null;this.keepSelected=null;}
    this.selected = path;
    this.workspace?.selectTarget();
    this.openFiles.set(path, true); this.rebuild();
    this.scroll.scroll_to_item(0,"top");
    this.treeCursor = Math.max(0,this.treeRows.findIndex(row=>row.file?.path===path));
    cx.notify();
    if(this.details&&!this.stagingQueue)this.loadDetail(path,cx);
  }

  async editorCall(request,root=this.root,on=this.on) {
    if(!this.editorSource)this.editorSource=await readTextFile(`${appHome()}/mods/workbench-git/change_ops.py`);
    if(!this.editorSource)throw Error("Change editor helper is unavailable");
    const r=await exec("python3",["-c",this.editorSource,JSON.stringify(request)],{cwd:root,on,timeout:30000});
    if(r.code!==0)throw Error(r.stderr.trim()||"Python 3 is required for interactive change editing");
    const result=JSON.parse(r.stdout);
    if(!result.ok)throw Error(result.error||"Change editing failed");
    return result;
  }

  async loadDetail(path,cx) {
    this.workspace?.selectTarget();
    const file=this.workspace?.file(path),root=file?.member.cwd||this.root,on=file?.member.on||this.on,staged=this.stagedView,request=++this.detailRequest;
    const workspaceContext=this.workspace?.context;
    this.detailLoading=true;
    try {
      const detail=await this.editorCall({action:"snapshot",path:file?.rawPath||path,staged},root,on);
      if(this.workspace&&workspaceContext!==activeWorkspaceKey())return;
      if(request!==this.detailRequest||root!==this.root||on!==this.on||path!==this.selected||root!==this.reviewLocation().cwd)return;
      if(this.details.get(path)?.token!==detail.token)this.copySelection=null;
      detail.stagedView=staged;this.details.set(path,detail);
      const entry=this.rowsOf(detail.lines);
      for(const mode of ["split","unified"])entry[mode].rows=markBlocks(entry[mode].rows,detail.blocks);
      if(!detail.lines.length)entry.notice=staged?"No staged text changes":"No text changes";
      for(const mode of ["split","unified"])for(const row of entry[mode].rows)if(row.kind==="line"&&row.left&&row.right&&row.left.type==="del"&&row.right.type==="add"){
        row.left.parts=wordParts(row.left.text,row.right.text);row.right.parts=wordParts(row.right.text,row.left.text);
      }
      this.diffs.set(path,entry);this.sources.set(path,fileLines(detail.newText));this.changeList=null;
      this.rebuild();this.detailError=null;
      setShared("agent-workbench.change-editor",{root,path,staged,blocks:detail.blocks.length,ready:true});
      if(this.restoreTop!=null){this.scroll.scroll_to_item(Math.min(this.restoreTop,Math.max(0,this.items.length-1)),"top");this.restoreTop=null;}
    }catch(error){if(request===this.detailRequest){this.details.delete(path);this.detailError=String(error.message||error);setShared("agent-workbench.change-editor",{root,path,staged,ready:false,error:this.detailError});this.diffs.set(path,{notice:this.detailError});this.rebuild();}}
    finally{if(request===this.detailRequest)this.detailLoading=false;cx.notify();}
  }

  history() {
    const key=this.reviewKey;
    if(!this.histories.has(key))this.histories.set(key,{undo:[],redo:[]});
    return this.histories.get(key);
  }

  performEdit(request,label,cx,historyDirection=null) {
    if(this.busy||this.loading||this.detailLoading||!this.matchesReview())return;
    const root=this.root,on=this.on,history=this.history(),top=this.top;
    if(this.workspace&&request.files){
      const targets=request.files.map(f=>({...f,target:this.workspace.file(f.path)}));
      if(targets.some(f=>!f.target||f.target.member.cwd!==root)){this.note="Select files from one checkout for this edit.";cx.notify();return;}
      request={...request,files:targets.map(({target,...f})=>({...f,path:target.rawPath}))};
    }
    this.busy=true;this.note=null;this.editMenu=null;this.rollbackDialog=null;
    cx.spawn(async cx=>{
      try {
        const result=await this.editorCall(request,root,on);
        if(historyDirection){history[historyDirection].pop();history[historyDirection==="undo"?"redo":"undo"].push(result.record);}
        else {history.undo.push(result.record);history.redo=[];if(history.undo.length>50)history.undo.shift();}
        this.keepSelected=this.selected;this.restoreTop=top;this.copySelection=null;this.done=label;
        setShared("agent-workbench.refresh",Date.now());
      }catch(error){this.note=String(error.message||error);}
      finally{this.busy=false;this.refresh(cx);cx.notify();}
    });cx.notify();
  }

  revertBlock(item,cx) {
    const detail=this.details.get(item.path);
    if(!detail||detail.stagedView||item.block==null)return;
    this.performEdit({action:"revert",files:[{path:item.path,token:detail.token,block:item.block}]},"Change reverted",cx);
  }

  undoEdit(direction,cx) {
    const record=this.history()[direction].at(-1);if(!record)return;
    // Every inverse operation returns a new exact snapshot record. Undoing
    // that inverse is redo, including staging state and file creation/deletion.
    this.performEdit({action:"undo",record},direction==="undo"?"Rollback undone":"Rollback redone",cx,direction);
  }

  askRollback(cx) {
    if(this.busy||!this.matchesReview())return;
    const paths=[...(this.highlighted.size?this.highlighted:new Set(this.selected?[this.selected]:[]))];
    if(!paths.length)return;
    const root=this.root,on=this.on;
    const selectedFiles=this.workspace?paths.map(p=>this.workspace.file(p)):null;
    if(selectedFiles?.some(f=>!f||f.member.cwd!==root)){this.note="Select files from one checkout to roll back together.";cx.notify();return;}
    this.rollbackDialog={paths,loading:true,root,on};
    cx.spawn(async cx=>{
      try{const result=await this.editorCall({action:"prepare",paths:selectedFiles?selectedFiles.map(f=>f.rawPath):paths},root,on);
        if(selectedFiles)result.files=result.files.map(f=>({...f,path:selectedFiles.find(s=>s.rawPath===f.path)?.path||f.path}));
        if(this.rollbackDialog?.root===root&&this.rollbackDialog.on===on&&this.root===root&&this.on===on){this.rollbackDialog.files=result.files;this.rollbackDialog.loading=false;}}
      catch(error){this.note=String(error.message||error);this.rollbackDialog=null;}
      cx.notify();
    });cx.notify();
  }

  selectFile(path,event,cx) {
    if(event?.modifiers?.secondary||event?.modifiers?.platform){
      this.highlighted.has(path)?this.highlighted.delete(path):this.highlighted.add(path);
    }else if(event?.modifiers?.shift&&this.selected){
      const a=this.fileOrder.indexOf(this.selected),b=this.fileOrder.indexOf(path);
      this.highlighted=new Set(this.fileOrder.slice(Math.min(a,b),Math.max(a,b)+1));
    }else this.highlighted=new Set([path]);
    this.treeFocus.focus();this.reveal(path,cx);
  }

  selectFolder(row,event,cx) {
    const paths=row.node.paths;
    if(event?.modifiers?.secondary||event?.modifiers?.platform){
      const all=paths.every(path=>this.highlighted.has(path));
      for(const path of paths)all?this.highlighted.delete(path):this.highlighted.add(path);
    }else if(event?.modifiers?.shift){
      for(const path of paths)this.highlighted.add(path);
    }else{
      // Focus the group without selecting all of its descendants.
      this.highlighted=new Set();
    }
    this.treeFocus.focus();this.treeCursor=this.treeRows.findIndex(r=>r.key===row.key);cx.notify();
  }

  clickFileName(path,event,cx) {
    // Browsing a file never stages it; inclusion belongs to checkboxes and Space.
    this.selectFile(path,event,cx);
  }

  showDiff(cx) {
    if(!this.selected)return;
    if(this.layout==="split"&&this.splitView){this.splitView.jump(1,cx,true);return;}
    this.diffFocus.focus();
    const index=this.items.findIndex(i=>i.kind==="line"&&(i.blockFirst||i.left?.type==="del"||i.right?.type==="add"));
    if(index>=0)this.scroll.scroll_to_item(index,"center");cx.notify();
  }

  reviewStaged(cx) {if(this.selected){this.stagedView=!this.stagedView;this.copySelection=null;this.loadDetail(this.selected,cx);cx.notify();}}

  changeMenu(item,cx,event) {
    const detail=this.details.get(this.selected),history=this.history();
    const blockToken=detail?.token;
    this.editMenu={root:this.root,on:this.on,path:this.selected,position:event?.position,zoom:Number(settings().zoom)||1,items:[
      ...(item?.block!=null&&!this.stagedView?[{label:"Revert this change",run:cx=>{
        if(blockToken===this.details.get(item.path)?.token)this.revertBlock(item,cx);
        else {this.note="The diff changed while the menu was open. Review the block again.";cx.notify();}
      }}]:[]),
      {label:"Rollback selected files…",run:cx=>this.askRollback(cx)},
      {label:this.stagedView?"Review working changes":"Review Staged Changes",run:cx=>this.reviewStaged(cx)},
      {label:"Show Diff",run:cx=>this.showDiff(cx)},
      {label:"Copy selected lines",enabled:Boolean(this.copySelection),run:cx=>this.copyLines(cx)},
      {label:"Copy original file",enabled:Boolean(detail),run:cx=>cx.write_to_clipboard(detail.oldText)},
      {label:"Copy displayed file",enabled:Boolean(detail),run:cx=>cx.write_to_clipboard(detail.newText)},
      {label:"Undo rollback",enabled:history.undo.length>0,run:cx=>this.undoEdit("undo",cx)},
      {label:"Redo rollback",enabled:history.redo.length>0,run:cx=>this.undoEdit("redo",cx)},
      ...(this.layout==="split"&&this.splitView?[
        {label:this.splitView.syncEnabled()?"Disable synchronized scrolling":"Synchronize scrolling",run:cx=>this.splitView.toggleSync(cx)},
        {label:this.splitView.model?.collapse?"Expand unchanged context":"Collapse unchanged context",run:cx=>this.splitView.toggleContext(cx)},
        {label:"Comment on selected line",enabled:Boolean(this.copySelection),run:cx=>{const s=this.copySelection;if(s)this.splitView.addComment(s.side,s.end-1,cx);}}
      ]:[]),
      {label:this.layout==="split"?"Unified view":"Side-by-side view",run:cx=>this.setLayout(this.layout==="split"?"unified":"split",cx)}
    ]};cx.notify();
  }

  positionChangeMenu(event,cx) {
    const menu=this.editMenu,point=event.local_position;
    if(!menu?.position||!point||menu.position.x!==event.position.x||menu.position.y!==event.position.y)return;
    // The secondary press bubbles from a file/diff row to this view. Its
    // local coordinates already exclude the window's position on any monitor.
    // Popup styles use unzoomed pixels; native Popup handles window-edge fitting.
    menu.point={x:point.x/menu.zoom,y:point.y/menu.zoom};
    cx.stop_propagation();cx.notify();
  }

  copyLines(cx) {
    const s=this.copySelection,detail=this.details.get(this.selected);if(!s||!detail)return;
    const lines=fileLines(s.side==="L"?detail.oldText:detail.newText);
    cx.write_to_clipboard(lines.slice(Math.min(s.start,s.end)-1,Math.max(s.start,s.end)).join("\n"));
  }

  dragLines(event,cx) {
    if(!this.lineDrag||event.pressed_button!=="left")return;
    const zoom=Number(settings().zoom)||1,x=event.local_position.x/zoom,y=event.local_position.y/zoom;
    if(Math.hypot(x-this.lineDrag.x,y-this.lineDrag.y)<4)return;
    let position=(this.scroll.offset()?.y||0)+Math.max(0,y),index=0;
    while(index<this.sizes.length-1&&position>=this.sizes[index])position-=this.sizes[index++];
    const item=this.items[index];if(item?.kind!=="line")return;
    const half=(this.diffWidth-CENTER)/2,side=this.lineDrag.side;
    if(this.layout==="split"&&((side==="L"&&x>=half)||(side==="R"&&x<half+CENTER)))return;
    const cell=side==="L"?item.left:item.right;if(!cell)return;
    this.copySelection={side,start:this.lineDrag.start,end:cell.number};this.lineDrag.moved=true;cx.notify();
  }

  pointerDown(event) {
    const zoom=Number(settings().zoom)||1,x=(event.local_position?.x??0)/zoom,y=(event.local_position?.y??0)/zoom;
    this.downX=x;this.shiftDown=event.modifiers.shift;this.lineDrag=null;this.suppressClick=false;
    let position=(this.scroll.offset()?.y||0)+y,index=0;
    while(index<this.sizes.length-1&&position>=this.sizes[index])position-=this.sizes[index++];
    const item=this.items[index];
    this.pressedChange={token:this.details.get(this.selected)?.token,block:item?.block,path:this.selected};
    if(item?.kind!=="line")return;
    const half=(this.diffWidth-CENTER)/2,side=this.layout==="unified"?(item.right?"R":"L"):x<half?"L":"R";
    const start=side==="L"?GUTTER:half+CENTER+GUTTER;
    if(x<(this.layout==="unified"?UGUTTER:start))return;
    const cell=side==="L"?item.left:item.right;
    if(cell)this.lineDrag={x,y,side,start:cell.number,moved:false};
  }

  editLayer(t) {
    const dialog=this.rollbackDialog,menu=this.editMenu;
    const atPointer=Boolean(menu&&!dialog),point=menu?.point;
    const anchor=div().id("change-action-anchor").h(0).when(atPointer,e=>e.w(0)).when(!atPointer,e=>e.w_full());
    return Popup.new("change-action-popup",anchor).anchor("top_left")
      .when(atPointer,e=>e.absolute().left(point?.x||0).top(point?.y||0).w(0).h(0))
      .when(Boolean(dialog||(menu&&point)),e=>e.content(
      v_flex().w(dialog?440:260).p(12).gap(8).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left",(_e,cx)=>cx.stop_propagation())
        .on_mouse_down("right",(_e,cx)=>cx.stop_propagation())
        .on_mouse_down_out((_e,cx)=>{this.editMenu=null;this.rollbackDialog=null;cx.notify();})
        .when(Boolean(dialog),e=>e.child(div().font_semibold().child("Rollback selected files"))
          .child(div().text_size(12).text_color(t.muted).child("Restore tracked files and their staged content to the last commit. Added files remain on disk as unversioned files."))
           .child(v_flex().id("rollback-paths").max_h(180).overflow_y_scrollbar().children(dialog.paths.map(path=>div().py(2).text_size(12).truncate().child(this.workspace?.file(path)?.rawPath||path))))
          .child(h_flex().gap(8)
            .child(this.button("rollback-cancel","Cancel","plain",true,cx=>{this.rollbackDialog=null;cx.notify();},t))
            .child(this.button("rollback-confirm",dialog.loading?"Loading…":"Rollback","solid",!dialog.loading&&!this.busy,cx=>{
              if(dialog.root===this.root&&dialog.on===this.on)this.performEdit({action:"rollback",files:dialog.files},"Selected files rolled back",cx);
            },t))))
        .when(Boolean(menu),e=>e.children(menu.items.map((item,i)=>div().id(`change-menu-${i}`).h(27).px(8).rounded(RADIUS.control).flex().items_center().text_size(12)
          .text_color(item.enabled===false?t.dim:t.foreground)
          .when(item.enabled!==false,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{
            this.editMenu=null;if(menu.root===this.root&&menu.on===this.on&&menu.path===this.selected)item.run(cx);cx.notify();
          })).child(item.label))))));
  }

  editorKey(e,cx) {
    if(this.messageSizeDrag&&e.key==="escape"){this.messageSizeDrag=null;cx.stop_propagation();cx.notify();return;}
    if(this.groupingOpen){this.groupingKey(e,cx);return;}
    if(this.typing||this.filtering||this.draft)return;
    if(e.keystroke==="cmd-z"){this.undoEdit("undo",cx);cx.stop_propagation();}
    else if(e.keystroke==="cmd-shift-z"){this.undoEdit("redo",cx);cx.stop_propagation();}
    else if(e.keystroke==="cmd-c"&&this.copySelection){this.copyLines(cx);cx.stop_propagation();}
    else if(e.key==="escape"){this.editMenu=null;this.rollbackDialog=null;this.copySelection=null;cx.notify();}
  }

  moveFile(by,cx) {
    const order=this.fileOrder||[],index=order.indexOf(this.selected);
    const path=order[index+by];if(path){this.highlighted=new Set([path]);this.reveal(path,cx);}
  }

  treeKey(e,cx) {
    if(this.messageSizeDrag&&e.key==="escape"){this.messageSizeDrag=null;cx.stop_propagation();cx.notify();return;}
    if(this.groupingOpen){this.groupingKey(e,cx);return;}
    if(this.typing || this.filtering)return;
    const rows=this.treeRows;
    if(e.key==="up"||e.key==="down"){
      this.treeCursor=Math.max(0,Math.min(rows.length-1,this.treeCursor+(e.key==="down"?1:-1)));
      const row=rows[this.treeCursor];if(row?.kind==="file"){this.highlighted=new Set([row.file.path]);this.reveal(row.file.path,cx);}
      cx.stop_propagation();cx.notify();
    }else if(e.key==="left"||e.key==="right"){
      const row=rows[this.treeCursor];if(row?.kind==="dir"&&((e.key==="left"&&row.open)||(e.key==="right"&&!row.open)))this.toggleDir(row,cx);
      cx.stop_propagation();
    }else if(e.key==="space"||e.key===" "){
      const row=rows[this.treeCursor];if(row?.kind==="file")this.toggleStage([row.file.path],cx);
      else if(row?.node)this.toggleStage(row.node.paths,cx);
      cx.stop_propagation();
    }else if(e.key==="enter"){
      const row=rows[this.treeCursor];if(row?.kind==="file"){this.highlighted=new Set([row.file.path]);this.reveal(row.file.path,cx);}
    }else if(e.key==="escape"){
      const pane=panes().find(p=>p.focused&&p.terminal);if(pane)run("pane.focus",{pane:pane.pane});
    }
  }

  // The list scrolls an item only to its nearer edge, so one that's `below` the
  // top would stop at the bottom. It goes first to just past it, which leaves
  // it above the top, then back to it a moment later.
  scrollToTop(index, below, cx) {
    if (!below) return this.scroll.scroll_to_item(index, "top");
    let end = index, height = this.sizes[index];
    while (end + 1 < this.sizes.length && height <= this.diffHeight) height += this.sizes[++end];
    this.scroll.scroll_to_item(end, "top");
    cx.timer.after(40, (cx) => { this.scroll.scroll_to_item(index, "top"); cx.notify(); });
  }

  // The file the toolbar acts on: the one picked in the tree or with the arrows
  // while its header is on screen (the last file's can't always reach the top),
  // otherwise the one at the top of the diff.
  currentFile() {
    const picked = this.headerIndex.get(this.selected);
    if (picked !== undefined && picked >= this.top && picked < this.bottom) return this.selected;
    // A file's last item is its gap: with just that showing, the next file is on top.
    const top = this.items[this.top]?.kind === "gap" ? this.top + 1 : this.top;
    let path = null;
    for (const p of this.order) { if (this.headerIndex.get(p) > top) break; path = p; }
    return path;
  }

  // Where each change (a run of added or removed lines) starts, in the diff's
  // order, folded files' too: { path, row }.
  changes() {
    const cache = this.changeList;
    if (cache?.layout === this.layout && cache.diffs === this.diffs) return cache.starts;
    const changed = (row) => row?.kind === "line" && (row.left?.type === "del" || row.right?.type === "add");
    const starts = [];
    for (const path of this.order) {
      const rows = this.diffs.get(path)?.[this.layout]?.rows ?? [];
      rows.forEach((row, i) => { if (changed(row) && !changed(rows[i - 1])) starts.push({ path, row: i }); });
    }
    this.changeList = { layout: this.layout, diffs: this.diffs, starts };
    return starts;
  }

  // The change ↑ (-1) or ↓ (1) goes to: counted from the last one gone to while
  // it's on screen, else from the top of the diff. A folded file's changes
  // count as just under its header.
  changeTarget(by) {
    const at = this.keyIndex.get(this.change);
    const from = at !== undefined && at >= this.top && at < this.bottom ? at : this.top;
    const place = (c) => this.keyIndex.get(`r:${c.path}:${c.row}`) ?? this.headerIndex.get(c.path) + 0.5;
    const starts = this.changes();
    if (by > 0) return starts.find((c) => place(c) > from);
    for (let i = starts.length - 1; i >= 0; i--) if (place(starts[i]) < from) return starts[i];
  }

  // Its file unfolds, and the change's first line comes to the middle.
  stepChange(by, cx) {
    if(this.layout==="split"&&this.splitView){this.splitView.jump(by,cx);return;}
    const target = this.changeTarget(by);
    if (!target) return;
    if (this.openFiles.get(target.path)===false) { this.openFiles.set(target.path, true); this.rebuild(); }
    this.change = `r:${target.path}:${target.row}`; this.selected = target.path;
    const index = this.keyIndex.get(this.change);
    if (index !== undefined) this.scroll.scroll_to_item(index, "center");
    cx.notify();
  }

  foldAll(open, cx) {
    for (const path of this.order) this.openFiles.set(path, open);
    this.rebuild();
    cx.notify();
  }

  // Switching keeps the file at the top in view. Where its header now is isn't
  // known, so it takes the way for one below the top, which works either way.
  setLayout(layout, cx) {
    if (layout === this.layout) return;
    const path = this.currentFile();
    this.layout = layout;
    this.rebuild();
    const index = this.headerIndex.get(path);
    if (index !== undefined) this.scrollToTop(index, true, cx);
    cx.notify();
  }

  clickDiff(key, cx) {
    if(this.suppressClick||this.lineDrag?.moved){this.suppressClick=false;return;}
    const item = this.items[this.keyIndex.get(key)], x = this.downX ?? -1;
    if (item?.kind === "line") return this.clickLine(item, x, cx);
    if (item?.kind === "expand") return this.expand(item, cx);
    if (item?.kind === "card") return this.clickCard(item, x, cx);
    if (item?.kind === "draft" && item.part === "foot") return this.clickDraftButtons(item, x, cx);
    if (item?.kind !== "header") return;
    // File inclusion lives in the Commit tree; the single-file header is informational.
    return;
  }

  // The gutter of a half comments on its line: a removed line on the left (L),
  // any line of the new file on the right (R). Unified, the one gutter does.
  clickLine(item, x, cx) {
    const half=(this.diffWidth-CENTER)/2,right=half+CENTER;
    const pressed=this.pressedChange;
    const same=pressed?.path===item.path&&pressed.block===item.block&&pressed.token===this.details.get(item.path)?.token;
    if(this.layout==="split"&&x>=half&&x<right){if(same&&item.blockFirst&&!this.stagedView)this.revertBlock(item,cx);return;}
    if(this.layout==="unified"&&x<BAR+PLUS&&item.blockFirst&&!this.stagedView){if(same)this.revertBlock(item,cx);return;}
    const side=this.layout==="unified"?(item.right?"R":"L"):x<half?"L":"R",chosen=side==="L"?item.left:item.right;
    if(chosen&&x>=(side==="R"&&this.layout==="split"?right+GUTTER:this.layout==="unified"?UGUTTER:GUTTER)){
      const old=this.copySelection;
      this.copySelection={side,start:this.shiftDown&&old?.side===side?old.start:chosen.number,end:chosen.number};
      this.diffFocus.focus();cx.notify();return;
    }
    const cell = this.layout === "unified" ? (x >= 0 && x < UGUTTER ? item.right ?? item.left : null)
      : x >= 0 && x < GUTTER && item.left?.type === "del" ? item.left
      : x >= right && x < right + GUTTER ? item.right : null;
    if (!cell) return;
    this.openDraft({ path: item.path, side: cell === item.right ? "R" : "L", line: cell.number, code: cell.text.trim().slice(0, 200) }, cx);
  }

  // The bin at the right of a card's head deletes it; anywhere else edits it.
  clickCard(item, x, cx) {
    const end = this.span(item.place).right - 7;
    if (item.part === "head" && x >= end - CARD.icon - 2 && x <= end + 2) return this.deleteComment(item.comment.id, cx);
    this.openDraft(item.comment, cx);
  }

  clickDraftButtons(item, x, cx) {
    const save = this.span(item.place).right - 1 - CARD.pad - DRAFT.save, cancel = save - DRAFT.gap - DRAFT.cancel;
    if (x >= save && x <= save + DRAFT.save) return this.saveDraft(cx);
    if (x >= cancel && x <= cancel + DRAFT.cancel) this.cancelDraft(cx);
  }

  // One comment box at a time. One with unsaved text stays, and so does the one
  // already on this line: the click brings it back into view.
  openDraft(target, cx) {
    const d = this.draft;
    const same = d && (target.id ? d.id === target.id : !d.id && d.path === target.path && d.side === target.side && d.line === target.line);
    if (d && (same || this.commentText.trim())) return this.showDraft(cx);
    this.draft = { ...target };
    this.commentText = target.text ?? "";
    this.commentInput.set_value(this.commentText);
    this.showDraft(cx);
  }

  // Its file unfolds, and the list scrolls just enough to show the whole box.
  showDraft(cx) {
    this.openFiles.set(this.draft.path, true);
    this.rebuild();
    const foot = this.keyIndex.get("d:foot");
    if (foot !== undefined) this.scroll.scroll_to_item(foot);
    this.commentInput.focus();
    cx.notify();
  }

  saveDraft(cx) {
    const text = this.commentText.trim(), d = this.draft;
    if (!d || !text || !this.reviewKey) return;
    const comment = { id: d.id ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, path: d.path, side: d.side, line: d.line, code: d.code, text };
    const list = this.comments;
    this.draft = null;
    this.saveComments(d.id ? list.map((c) => c.id === d.id ? comment : c) : [...list, comment]);
    cx.notify();
  }

  cancelDraft(cx) {
    this.draft = null;
    this.rebuild();
    cx.notify();
  }

  deleteComment(id, cx) {
    if (this.draft?.id === id) this.draft = null;
    this.saveComments(this.comments.filter((c) => c.id !== id));
    cx.notify();
  }

  openSubmit(cx) {
    this.submitting = true; this.sendError = null;
    const on = this.on;
    cx.spawn(async (cx) => {
      try { this.known = (await knownAgents({ on })).filter((a) => a.installed); }
      catch { this.known = []; }
      cx.notify();
    });
    this.noteInput.focus();
    cx.notify();
  }

  closeSubmit(cx) {
    this.submitting = false;
    cx.notify();
  }

  // Where a review can go: the agents running in this space (not one waiting on
  // a question: the review would land in its answer), or a new one in its own tab.
  targets() {
    const project = this.pinned ? (shared("agent-workbench.projects") || []).find(p => p.id === shared("agent-workbench.project")) : null;
    const running = agents().filter((a) => project ? project.tabs.some(t => t.tab === a.tab) : a.space === this.space).map((a) => {
      const tab = /^\d+$/.test(a.tab_name) ? `tab ${a.tab_name}` : a.tab_name, blocked = a.status === "blocked";
      return { key: a.address, address: a.address, label: `${a.program?.name ?? a.app ?? "Agent"} · ${tab}`, program: a.program, status: a.status, enabled: !blocked, hint: blocked ? "needs an answer first" : "" };
    });
    const fresh = this.known.map((a) => ({ key: `new:${a.key}`, run: a.run, label: `New ${a.name}`, program: a, enabled: true, hint: "new tab" }));
    return [...running, ...fresh];
  }

  // Sends the review as one message: pasted into a running agent (`hc send`), or as
  // a new agent tab's first message. Comments clear only once it went out.
  send(target, cx) {
    if (this.sending) return;
    const text = reviewPrompt({ root: this.root, branch: this.branch, note: this.noteInput.value(), comments: this.comments, order: this.order });
    this.sending = true; this.sendError = null;
    cx.spawn(async (cx) => {
      try {
        if (target.address) {
          const r = await hc(["send", target.address, text]);
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc send exited ${r.code}`);
          run("agent.focus", { terminal: target.address });
        } else {
          run("tab.new", { ...(this.space ? { space: this.space } : {}), folder: this.root, argv: target.run, task: text, name: "Review" });
        }
        if (this.comments.length) this.saveComments([]);
        this.submitting = false; this.noteInput.set_value("");
      } catch (e) { this.sendError = `Send failed: ${e?.message ?? e}`; }
      finally { this.sending = false; cx.notify(); }
    });
    cx.notify();
  }

  checkbox(state, t) {
    return div().size(BOX).flex_none().rounded(RADIUS.checkbox).border_1().flex().items_center().justify_center()
      .border_color(state === "none" ? t.input : t.foreground)
      .when(state !== "none", (e) => e.bg(t.foreground).child(svg(icon(state === "all" ? "check" : "minus")).size(11).text_color(t.background)));
  }

  statusColor(file, t) {
    return file.untracked ? t.ansi5 : file.status === "A" ? t.ansi2 : file.status === "D" ? t.ansi1 : file.status === "U" ? t.ansi3 : t.ansi4;
  }

  repositoryMarker(node, t) {
    // The common Git directory keeps a repository's color stable across worktrees.
    let hash=0;
    for(const char of node.repositoryId||node.cwd||node.name)hash=(Math.imul(hash,31)+char.codePointAt(0))>>>0;
    const colors=[t.ansi4,t.ansi2,t.ansi5,t.ansi3,t.ansi6,t.ansi1];
    return div().size(16).flex_none().flex().items_center().justify_center()
      .child(div().size(10).rounded(RADIUS.detail).bg(colors[hash%colors.length]));
  }

  treeRow(row, t) {
    const pad = 6 + row.depth * 16;
    if (row.kind === "dir") {
      const node = row.node, n = node.paths.length;
      return h_flex().id(row.key).h(24).flex_none().pl(pad).pr(10).gap(5).items_center().rounded(RADIUS.control).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((e,cx)=>this.selectFolder(row,e,cx))
        .child(div().id(`expand-${row.key}`).w(16).h(24).flex_none().flex().items_center().cursor_pointer()
          .tooltip(`${row.open?"Collapse":"Expand"} ${node.repository?"repository":"folder"}`)
          .on_click((_e,cx)=>{cx.stop_propagation();this.treeFocus.focus();const live=this.treeRows.find(r=>r.key===row.key);if(live){this.treeCursor=this.treeRows.indexOf(live);this.toggleDir(live,cx);}})
          .child(jb(row.open ? "chevronDown" : "chevronRight").text_color(t.dim)))
        .child(div().id(`c${row.key}`).flex_none().cursor_pointer().on_click((_e, cx) => { cx.stop_propagation();this.treeFocus.focus();this.treeCursor=this.treeRows.findIndex(r=>r.key===row.key);this.toggleStage(node.paths,cx); }).child(this.checkbox(node.staged, t)))
        .when(!row.root, (e) => e.child(node.repository?this.repositoryMarker(node,t):jb("folder").flex_none().text_color(t.muted)))
        .when(Boolean(node.cwd),e=>e.tooltip(node.cwd))
        .child(div().min_w(0).truncate().when(row.root, (e) => e.font_semibold()).child(row.root ? row.label || "Changes" : node.name))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(plural(n, "file")));
    }
    const file = row.file;
    return h_flex().id(row.key).h(24).flex_none().pl(pad + 16).pr(10).gap(5).items_center().rounded(RADIUS.control).cursor_pointer()
      .tooltip(file.member?`${file.member.cwd}/${file.rawPath}`:file.path)
      .when(this.selected === file.path||this.highlighted?.has(file.path), (e) => e.bg(t.selected)).hover((s) => s.bg(this.selected === file.path||this.highlighted?.has(file.path)?t.selected:t.hover))
      .on_click((e, cx) => this.clickFileName(file.path,e,cx))
      .on_mouse_down("right",(event,cx)=>{if(!this.highlighted.has(file.path))this.highlighted=new Set([file.path]);if(this.selected!==file.path)this.reveal(file.path,cx);this.treeFocus.focus();this.changeMenu(null,cx,event);})
      .child(div().id(`c${row.key}`).flex_none().cursor_pointer().on_click((_e, cx) => { cx.stop_propagation();this.treeFocus.focus();this.treeCursor=this.treeRows.findIndex(r=>r.file?.path===file.path);this.toggleStage([file.path],cx); }).child(this.checkbox(file.staged, t)))
      .child(jb("file").flex_none().text_color(t.muted))
      .child(div().min_w(0).truncate().text_color(this.statusColor(file, t)).child(file.name))
      .when(Boolean(file.secondary),e=>e.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(file.secondary)));
  }

  // One half of a line, or the unified view's one column (its `numbers`: old and
  // new). Where it can take a comment, a + shows over its gutter while the
  // pointer is on it (a hover style: rows can't have handlers).
  side(cell, t, marked, commentable, numbers = [cell?.number], other=null, side="R") {
    if (!cell) return div().flex_1().min_w(0).h_full().rounded(RADIUS.control).bg(t.raised);
    const color = cell.type === "add" ? t.ansi2 : cell.type === "del" ? t.ansi1 : null;
    const selection=this.copySelection,selected=selection?.side===side&&cell.number>=Math.min(selection.start,selection.end)&&cell.number<=Math.max(selection.start,selection.end);
    return div().flex_1().min_w(0).h_full().relative()
      .child(h_flex().size_full().items_center().rounded(RADIUS.control).when(Boolean(color), (e) => e.bg(color + "2a")).when(marked, (e) => e.bg(t.selected)).when(selected, (e) => e.bg(t.selection))
        .child(div().w(BAR).h_full().flex_none().rounded(RADIUS.detail).when(Boolean(color), (e) => e.bg(color)))
        .children(numbers.map((n) => div().w(NUM).flex_none().pr(6).text_right().text_color(color ?? t.dim).child(n == null ? "" : String(n))))
        .child(div().w(PLUS).flex_none())
        .child(h_flex().flex_1().min_w(0).overflow_hidden().children((cell.parts||[{text:cell.text,changed:false}]).map(part=>
          div().flex_none().when(part.changed,e=>e.bg(color+"55").rounded(RADIUS.detail)).child(part.text)))))
      .when(commentable, (e) => e.child(h_flex().absolute().inset_0().items_center().pl(BAR + NUM * numbers.length + 2).opacity(0).hover((s) => s.opacity(1))
        .child(div().size(17).rounded(RADIUS.control).bg(t.hover).flex().items_center().justify_center()
          .child(svg(icon("plus")).size(11).text_color(t.foreground)))));
  }

  // A card or the comment box's row, in the half its line is on (unified: the
  // one column, indented to the code).
  placed(place, content, t) {
    const unified = this.layout === "unified";
    const inner = div().size_full().pl(place === "full" ? CARD.margin : unified ? UGUTTER : GUTTER).pr(CARD.margin).child(content);
    if (place === "full" || unified) return inner;
    const blank = div().flex_1().min_w(0).h_full(), half = div().flex_1().min_w(0).h_full().child(inner);
    return h_flex().size_full()
      .child(place === "L" ? half : blank)
      .child(div().w(CENTER).h_full().flex_none().bg(t.chrome))
      .child(place === "R" ? half : blank);
  }

  card(item, t) {
    const c = item.comment, tone = t[item.tone] ?? t.accent;
    if (item.part === "body") {
      return v_flex().size_full().pb(CARD.space).child(v_flex().size_full().px(CARD.pad).py(8).rounded_b(RADIUS.panel).border_b(1).border_l(1).border_r(1).border_color(tone + "88").bg(t.surface)
        .children(item.lines.map((line) => div().h(CARD.line).flex_none().truncate().text_color(t.foreground).child(line || " "))));
    }
    const label = c.line == null ? "Whole file" : `${anchorOf(c)}${item.detached ? " · no longer in the diff" : ""}`;
    const tool = (name) => div().size(CARD.icon).flex_none().rounded(RADIUS.control).flex().items_center().justify_center().hover((s) => s.bg(t.hover))
      .child(svg(icon(name)).size(13).text_color(t.muted));
    return v_flex().size_full().pt(CARD.space).child(h_flex().size_full().pl(CARD.pad).pr(6).gap(8).items_center().rounded_t(RADIUS.panel).border_t(1).border_l(1).border_r(1)
      .border_color(tone + "88").bg(tone + "1a").text_size(11).cursor_pointer()
      .child(svg(icon("comment")).size(12).flex_none().text_color(tone))
      .child(div().flex_none().text_color(tone).child(label))
      .when(Boolean(item.detached && c.code), (e) => e.child(div().min_w(0).truncate().text_color(t.dim).child(c.code)))
      .child(div().flex_1())
      .child(h_flex().flex_none().gap(2).child(tool("pencil")).child(tool("trash"))));
  }

  draftRow(item, t) {
    const d = this.draft, frame = (el) => el.border_l(1).border_r(1).border_color(t.muted).bg(t.surface);
    if (item.part === "head") {
      const where = d.line == null ? "the whole file" : `line ${d.side}${d.line}`;
      return v_flex().size_full().pt(CARD.space).child(frame(h_flex().size_full().px(CARD.pad).gap(8).items_center().rounded_t(RADIUS.panel).border_t(1))
        .child(svg(icon("comment")).size(13).flex_none().text_color(t.foreground))
        .child(div().flex_none().font_semibold().child(`${d.id ? "Edit comment" : "Add a comment"} on ${where}`)));
    }
    if (item.part === "body") {
      return frame(div().size_full().px(CARD.pad).pb(4))
        .child(div().size_full().px(10).py(6).rounded(RADIUS.control).border_1().border_color(t.input).bg(t.background).cursor_text()
          .child(Textarea.new(this.commentInput).size_full().text_size(12).text_color(t.foreground)));
    }
    const canSave = Boolean(this.commentText.trim());
    const button = (label, width, solid, enabled) => div().w(width).h(28).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).text_size(12)
      .when(solid, (e) => e.bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim))
      .when(!solid, (e) => e.border_1().border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .when(enabled, (e) => e.cursor_pointer()).child(label);
    return v_flex().size_full().pb(CARD.space).child(frame(h_flex().size_full().px(CARD.pad).gap(DRAFT.gap).items_center().rounded_b(RADIUS.panel).border_b(1))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child("Plain text, sent to the agent as written"))
      .child(button("Cancel", DRAFT.cancel, false, true))
      .child(button(d.id ? "Update" : "Comment", DRAFT.save, true, canSave)));
  }

  diffItem(item, t) {
    if (item.kind === "gap") return div().w_full().h(SIZE.gap);
    if (item.kind === "notice") return div().w_full().h(SIZE.notice).px(16).flex().items_center().text_color(t.dim).child(item.text);
    if (item.kind === "hunk") return div().w_full().h(SIZE.hunk);
    if (item.kind === "expand") {
      // The whole row expands; the button sits in the line-number gutter.
      return h_flex().w_full().h(SIZE.hunk).items_center().rounded(RADIUS.control).bg(t.surface).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(div().w(this.layout === "unified" ? UGUTTER : GUTTER).h_full().flex_none().flex().items_center().justify_center().rounded(RADIUS.control).bg(t.hover)
          .child(svg(icon(`expand-${item.dir}`)).size(16).text_color(t.foreground)))
        .child(div().flex_1().min_w(0).px(10).truncate().text_color(t.dim).text_size(11).child(Number.isFinite(item.to)?`${Math.max(0,item.to-item.from+1)} unchanged lines` : "Show more unchanged lines"));
    }
    if (item.kind === "card") return div().w_full().h(this.sizes[this.keyIndex.get(item.key)]).child(this.placed(item.place, this.card(item, t), t));
    if (item.kind === "draft") return div().w_full().h(this.sizes[this.keyIndex.get(item.key)]).child(this.placed(item.place, this.draftRow(item, t), t));
    if (item.kind === "line") {
      // The line the comment box is open on is marked, and shows no +.
      const d = this.draft, boxed = (side, cell) => Boolean(d && d.path === item.path && d.line != null && d.side === side && cell?.number === d.line);
      if (this.layout === "unified") {
        const cell = item.right ?? item.left, marked = boxed(item.right ? "R" : "L", cell);
        return h_flex().w_full().h(SIZE.line).relative().child(this.side(cell, t, marked, !marked, [item.left?.number, item.right?.number],null,item.right?"R":"L"))
          .when(item.blockFirst&&!this.stagedView&&this.details?.has(item.path),e=>e.child(div().absolute().left(0).top(0).w(24).h(SIZE.line).flex().items_center().justify_center().bg(t.chrome).text_color(t.muted).child(jb("right"))));
      }
      const left = item.left?.type === "del", markedL = left && boxed("L", item.left), markedR = boxed("R", item.right);
      return h_flex().w_full().h(SIZE.line)
        .child(this.side(item.left, t, markedL, left && !markedL,[item.left?.number],item.right,"L"))
        .child(div().w(CENTER).h_full().flex_none().flex().items_center().justify_center().bg(t.chrome)
          .when(item.blockFirst&&!this.stagedView&&this.details?.has(item.path),e=>e.cursor_pointer().child(svg("mods/workbench-nav/icons/right.svg").size(16).text_color(this.busy||this.detailLoading?t.dim:t.muted))))
        .child(this.side(item.right, t, markedR, Boolean(item.right) && !markedR,[item.right?.number],item.left,"R"));
    }
    const file = this.byPath.get(item.path);
    if (!file) return div().w_full().h(SIZE.header);
    return h_flex().w_full().h(SIZE.header).px(10).gap(7).items_center().rounded(RADIUS.panel).bg(t.chrome)
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(file.path))
      .child(div().text_size(11).text_color(t.ansi2).child(`+${file.add}`))
      .child(div().text_size(11).text_color(t.ansi1).child(`−${file.del}`));
  }

  legacyFileHeader(item,t) {
    const file=this.byPath.get(item.path);if(!file)return div();
    const slash = file.path.lastIndexOf("/"), name = file.path.slice(slash + 1), folder = slash < 0 ? "" : file.path.slice(0, slash + 1);
    const count = this.commentCount.get(file.path) ?? 0;
    const copyAt = this.copyX(file) - NAME_X, copied = this.copied === file.path, viewed = this.viewedNow?.has(file.path) ?? false;
    return h_flex().w_full().h(SIZE.header).pl(HEADER_PAD).pr(HEADER_RIGHT).gap(GAP).items_center().bg(t.chrome).border_t(1).border_b(1).border_color(t.border).text_size(13).cursor_pointer()
      .child(svg(icon(item.open ? "chevron-down" : "chevron-right")).size(CHEVRON).flex_none().text_color(t.dim))
      .child(this.checkbox(file.staged, t))
      .child(svg(icon("file")).size(14).flex_none().text_color(t.muted))
      .child(h_flex().flex_1().min_w(0).h_full().gap(10).items_center().relative()
        .child(div().flex_none().text_color(this.statusColor(file,t)).child(name))
        .when(Boolean(folder), (e) => e.child(div().min_w(0).truncate().text_color(t.dim).child(folder)))
        .child(div().w(COPY).flex_none())
        // Over the name and path, a layer that shows the copy button while the
        // pointer is on it (a hover style: rows can't have handlers).
        .child(h_flex().absolute().top_0().left_0().h_full().w(copyAt + COPY).pl(copyAt).items_center()
          .when(!copied, (e) => e.opacity(0).hover((s) => s.opacity(1)))
          .child(div().size(COPY).flex_none().rounded(RADIUS.control).flex().items_center().justify_center().hover((s) => s.bg(t.hover))
            .child(svg(icon(copied ? "check" : "copy")).size(13).text_color(copied ? t.ansi2 : t.muted)))))
      .when(file.add > 0, (e) => e.child(div().flex_none().text_color(t.ansi2).child(`+${file.add}`)))
      .when(file.del > 0, (e) => e.child(div().flex_none().text_color(t.ansi1).child(`−${file.del}`)))
      .when(file.add + file.del > 0, (e) => e.child(this.statBar(file, t)))
      .child(h_flex().w(VIEWED).h(24).flex_none().px(8).gap(6).items_center().rounded(RADIUS.control).border_1()
        .border_color(viewed ? t.muted : t.border).bg(viewed ? t.selected : t.chrome).hover((s) => s.bg(viewed ? t.selected : t.hover))
        .child(div().size(14).flex_none().rounded(RADIUS.checkbox).border_1().border_color(viewed ? t.foreground : t.input).bg(viewed ? t.foreground : t.background).flex().items_center().justify_center()
          .when(viewed, (e) => e.child(svg(icon("check")).size(11).text_color(t.background))))
        .child(div().text_size(12).text_color(viewed ? t.foreground : t.muted).child("Viewed")))
      .child(h_flex().w(COMMENT_ZONE).flex_none().gap(4).items_center().justify_end()
        .when(count > 0, (e) => e.child(div().text_size(11).text_color(t.foreground).child(String(count))))
        .child(svg(icon("comment")).size(14).text_color(count ? t.foreground : t.dim)));
  }

  // Added and removed lines as a share of five blocks, rounded down; the rest
  // stay neutral.
  statBar(file, t) {
    const total = file.add + file.del, adds = Math.floor(STAT.blocks * file.add / total), dels = Math.floor(STAT.blocks * file.del / total);
    return h_flex().flex_none().gap(STAT.gap).items_center()
      .children(Array.from({ length: STAT.blocks }, (_, i) => div().size(STAT.size).rounded(RADIUS.detail)
        .bg(i < adds ? t.ansi2 : i < adds + dels ? t.ansi1 : t.input)));
  }

  button(id, label, kind, enabled, action, t) {
    return div().id(id).h(28).px(12).flex().flex_none().items_center().rounded(RADIUS.control).text_size(12)
      .when(kind === "solid", (e) => e.bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim))
      .when(kind === "plain", (e) => e.border_1().border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .when(enabled, (e) => e.cursor_pointer().on_click((_e, cx) => action(cx)))
      .child(label);
  }

  syncGrouping() {
    const next=normalizeGrouping(shared(GROUPING_KEY));
    if(GROUPING_OPTIONS.every(([key])=>this.grouping?.[key]===next[key]))return;
    const focused=this.treeRows[this.treeCursor],key=focused?.key,path=focused?.file?.path||this.selected;
    this.grouping=next;this.rebuildTree();
    const index=this.treeRows.findIndex(row=>path?row.file?.path===path:row.key===key);
    this.treeCursor=Math.max(0,index);
  }

  toggleGrouping(option,cx) {
    if(!GROUPING_OPTIONS.some(([key])=>key===option))return;
    const next=normalizeGrouping(shared(GROUPING_KEY));next[option]=!next[option];
    setShared(GROUPING_KEY,next);this.syncGrouping();cx.notify();
  }

  toggleGroupingMenu(cx) {
    if(Date.now()-this.groupingClosedAt<100)return;
    if(this.groupingOpen){this.dismissGrouping(cx);return;}
    this.groupingOpen=true;this.groupingCursor=0;this.groupingFocus.focus();cx.notify();
  }

  dismissGrouping(cx) {
    if(this.groupingOpen){this.groupingClosedAt=Date.now();this.groupingOpen=false;this.treeFocus.focus();}
    cx.notify();
  }

  groupingKey(e,cx) {
    if(e.key==="escape"){cx.stop_propagation();this.dismissGrouping(cx);}
    else if(e.key==="up"||e.key==="down"){
      this.groupingCursor=(this.groupingCursor+(e.key==="down"?1:GROUPING_OPTIONS.length-1))%GROUPING_OPTIONS.length;
      cx.stop_propagation();cx.notify();
    }else if(e.key==="enter"||e.key==="space"||e.key===" "){
      cx.stop_propagation();this.toggleGrouping(GROUPING_OPTIONS[this.groupingCursor][0],cx);
    }
  }

  groupingMenu(t) {
    const trigger=div().id("commit-group-by").h(26).px(4).gap(2).flex_none().flex().items_center().rounded(RADIUS.control)
      .tooltip("Group By").cursor_pointer().when(this.groupingOpen,e=>frostedSelection(e,t,26))
      .hover(s=>s.bg(this.groupingOpen?t.selected:t.hover)).on_click((_e,cx)=>this.toggleGroupingMenu(cx))
      .child(svg(icon("group-by")).size(16).text_color(this.groupingOpen?t.foreground:t.muted))
      .child(jb("chevronDown").size(10));
    return Popup.new("commit-group-by-popup",trigger).anchor("top_left").when(this.groupingOpen,popup=>popup.content(
      v_flex().w(190).p(6).gap(2).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
        .text_size(12).text_color(t.foreground).track_focus(this.groupingFocus)
        .on_mouse_down_out((_e,cx)=>this.dismissGrouping(cx)).on_key_down((e,cx)=>this.groupingKey(e,cx))
        .children(GROUPING_OPTIONS.map(([key,label],index)=>h_flex().id(`group-by-${key}`).h(28).px(6).gap(8).items_center().rounded(RADIUS.control)
          .when(this.groupingCursor===index,e=>e.bg(t.selected)).cursor_pointer().hover(s=>s.bg(this.groupingCursor===index?t.selected:t.hover))
          .on_hover((hovered,cx)=>{if(hovered){this.groupingCursor=index;cx.notify();}})
          .on_click((_e,cx)=>{this.groupingCursor=index;this.toggleGrouping(key,cx);})
          .child(this.checkbox(this.grouping[key]?"all":"none",t)).child(label)))));
  }

  // Icon-only header above the Commit file tree.
  toolbar(t) {
    const tool=(id,name,tip,enabled,action)=>div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.control)
      .tooltip(tip).text_color(enabled?t.muted:t.dim).when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>action(cx))).child(jb(name));
    return panelHeader("commit-tree-header", t).px(6).gap(2)
      .child(tool("refresh-diff","refresh","Refresh Changes and Repositories",!this.busy,cx=>{refreshRepositories();this.refresh(cx);}))
      .child(div().id("rollback-files").size(26).rounded(RADIUS.control).flex().items_center().justify_center().tooltip("Rollback selected files")
        .text_color(this.selected&&!this.busy?t.muted:t.dim).when(this.selected&&!this.busy,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>this.askRollback(cx)))
        .child(svg(icon("rollback")).size(16)))
      .child(tool("show-diff","diff","Show Diff",Boolean(this.selected),cx=>this.showDiff(cx)))
      .child(this.groupingMenu(t));
  }

  legacyToolbar(t) {
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const file = this.byPath.get(this.currentFile()), name = file?.path.split("/").pop();
    const anyOpen = this.order.some((path) => this.items[this.headerIndex.get(path)]?.open);
    const ready = Boolean(this.root) && !this.busy && this.matchesReview();
    const tool = (id, iconName, tip, enabled, active, action) => div().id(id).size(28).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
      .tooltip(tip)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx)))
      .when(active, (e) => frostedSelection(e,t,28).hover(s=>s.bg(t.selected)))
      .child(svg(icon(iconName)).size(16).text_color(active ? t.foreground : enabled ? t.muted : t.dim));
    const action = (id, label, tip, enabled, run) => div().id(id).h(28).px(8).flex().flex_none().items_center().rounded(RADIUS.control).text_size(13)
      .text_color(enabled ? t.foreground : t.dim)
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => run(cx)))
      .child(label);
    const divider = () => div().w(1).h(18).flex_none().mx(6).bg(t.border);
    const total = this.files.length, seen = this.viewedNow?.size ?? 0;
    return h_flex().id("octo-git-toolbar").h(40).flex_none().px(8).gap(2).items_center().border_b(1).border_color(t.border)
      .child(tool("octo-git-panel", "panel-left", this.panel ? "Hide files" : "Show files", true, false, (cx) => { this.panel = !this.panel; cx.notify(); }))
      .child(divider())
      .child(tool("octo-git-fold", "chevrons-up-down", anyOpen ? "Collapse all files" : "Expand all files", this.order.length > 0, false, (cx) => this.foldAll(!anyOpen, cx)))
      .child(tool("octo-git-unified", "rows", "Unified view", true, this.layout === "unified", (cx) => this.setLayout("unified", cx)))
      .child(tool("octo-git-split", "columns", "Split view", true, this.layout === "split", (cx) => this.setLayout("split", cx)))
      .child(div().flex_1())
      .when(total > 0, (e) => e.child(h_flex().gap(8).items_center()
        .child(div().w(48).h(4).flex_none().rounded(RADIUS.detail).bg(t.input).child(div().h_full().rounded(RADIUS.detail).bg(t.muted).w(Math.round((48 * seen) / total))))
        .child(div().text_size(12).text_color(t.muted).child(`${seen} / ${total} viewed`)))
        .child(divider()))
      .child(div().text_size(12).text_color(t.ansi2).child(`+${add.toLocaleString()}`))
      .child(div().ml(6).text_size(12).text_color(t.ansi1).child(`−${del.toLocaleString()}`))
      .child(divider())
      .child(tool("octo-git-prev", "arrow-up", "Previous change", Boolean(this.changeTarget(-1)), false, (cx) => this.stepChange(-1, cx)))
      .child(tool("octo-git-next", "arrow-down", "Next change", Boolean(this.changeTarget(1)), false, (cx) => this.stepChange(1, cx)))
      .child(divider())
      .child(action("octo-git-stage", "Stage", file ? `Stage ${name}` : "", ready && Boolean(file) && file.staged !== "all", (cx) => this.stage([this.currentFile()], true, cx)))
      .child(action("octo-git-unstage", "Unstage", file ? `Unstage ${name}` : "", ready && Boolean(file) && file.staged !== "none", (cx) => this.stage([this.currentFile()], false, cx)))
      .child(divider())
      .child(action("octo-git-stage-all", "Stage All", "Stage every changed file", ready && this.files.some((f) => f.staged !== "all"), (cx) => this.stage(this.files.map((f) => f.path), true, cx)));
  }

  agentIcon(program, t) {
    if (!program?.icon) return div().size(14).flex_none();
    return program.tint ? svg(program.icon).size(14).flex_none().text_color(t.foreground) : image(program.icon).size(14).flex_none();
  }

  // The header's button and the "Finish your review" popover under it. It's a bare
  // Popup with its opening and closing done here: a Popover binds Space and Enter
  // to toggle itself, which closes it while you type the note.
  review(t) {
    const comments = this.comments, files = new Set(comments.map((c) => c.path)).size;
    const targets = this.targets();
    const chosen = targets.find((x) => x.key === this.target && x.enabled) ?? targets.find((x) => x.enabled);
    const trigger = h_flex().id("octo-git-review").h(28).px(10).gap(6).items_center().rounded(RADIUS.control).text_size(12).cursor_pointer()
      .bg(t.solid).text_color(t.solid_foreground)
      // A press on the button while it's open has already closed it (below).
      .on_mouse_down("left", (_e, cx) => {
        if (Date.now() - this.closedAt < 50) return;
        if (this.submitting) this.closeSubmit(cx); else this.openSubmit(cx);
      })
      .child(svg(icon("comment")).size(13).text_color(t.solid_foreground))
      .child("Submit review")
      .when(comments.length > 0, (e) => e.child(div().px(6).rounded(RADIUS.control).bg(t.background).text_color(t.foreground).text_size(11).child(String(comments.length))));
    const option = (x) => h_flex().id(`octo-git-to-${x.key}`).h(32).flex_none().px(8).gap(9).items_center().rounded(RADIUS.control)
      .when(x === chosen, (e) => e.bg(t.selected))
        .when(x.enabled && !this.sending, (e) => e.cursor_pointer().hover((s) => s.bg(x === chosen ? t.selected : t.hover)).on_click((_e, cx) => { this.target = x.key; cx.notify(); }))
      .when(!x.enabled, (e) => e.text_color(t.dim))
        .child(div().size(14).flex_none().rounded(RADIUS.circle).border_1().border_color(x === chosen ? t.foreground : t.input).flex().items_center().justify_center()
          .when(x === chosen, (e) => e.child(div().size(6).rounded(RADIUS.circle).bg(t.foreground))))
      .child(this.agentIcon(x.program, t))
      .child(div().flex_1().min_w(0).truncate().child(x.label))
      .when(Boolean(x.status), (e) => e.child(div().size(7).flex_none().rounded(RADIUS.circle).bg(t[x.status] ?? t.idle)))
      .when(Boolean(x.hint), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(x.hint)));
    const panel = v_flex().id("octo-git-review-panel").w(460).p(14).gap(10).bg(t.popover).border_1().border_color(t.border).rounded(RADIUS.panel).shadow_lg().text_size(13).text_color(t.foreground)
      .on_mouse_down_out((_e, cx) => { this.closedAt = Date.now(); this.closeSubmit(cx); })
      .on_key_down((e, cx) => { if (e.key === "escape") this.closeSubmit(cx); })
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().font_semibold().child("Finish your review"))
        .child(div().id("octo-git-review-close").size(24).rounded(RADIUS.control).flex().items_center().justify_center().cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.closeSubmit(cx)).child(svg(icon("x")).size(14).text_color(t.muted))))
      .child(div().text_size(12).text_color(t.muted).child(comments.length
        ? `${plural(comments.length, "comment")} on ${plural(files, "file")} go with it.`
        : "No comments: the agent reviews all uncommitted changes itself."))
      .child(div().id("octo-git-note").h(96).px(10).py(6).rounded(RADIUS.control).border_1().border_color(t.input).bg(t.background).cursor_text()
        .child(Textarea.new(this.noteInput).size_full().text_size(13).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("Send to"))
      .child(v_flex().id("octo-git-targets").max_h(230).gap(2).overflow_y_scrollbar()
        .children(targets.map(option))
        .when(!targets.length, (e) => e.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("Looking for agents…"))))
      .when(Boolean(this.sendError), (e) => e.child(div().text_size(11).text_color(t.ansi1).child(this.sendError)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child(this.sending ? "Sending…" : ""))
        .child(this.button("octo-git-send-cancel", "Cancel", "plain", true, (cx) => this.closeSubmit(cx), t))
        .child(this.button("octo-git-send", "Submit review", "solid", Boolean(chosen) && !this.sending, (cx) => this.send(chosen, cx), t)));
    return Popup.new("octo-git-review-popup", trigger).anchor("top_right")
      .when(this.submitting, (e) => e.content(panel));
  }

  commitMessageLimit() {
    const overhead=MESSAGE_SIZE.handle+2*MESSAGE_SIZE.padding+MESSAGE_SIZE.gap+(this.messageFooterHeight??MESSAGE_SIZE.actions)+MESSAGE_SIZE.tree;
    return Math.max(MESSAGE_SIZE.min,Math.min(MESSAGE_SIZE.max,(this.messageAreaHeight??Infinity)-overhead));
  }

  commitMessageHeight() {
    const saved=shared(MESSAGE_HEIGHT_KEY),preferred=this.messageSizeDrag?.height??(Number.isFinite(saved)?saved:MESSAGE_SIZE.min);
    return Math.max(MESSAGE_SIZE.min,Math.min(this.commitMessageLimit(),preferred));
  }

  messageFits() {
    const minimum = MESSAGE_SIZE.min + MESSAGE_SIZE.handle + 2 * MESSAGE_SIZE.padding + MESSAGE_SIZE.gap
      + (this.messageFooterHeight ?? MESSAGE_SIZE.actions) + MESSAGE_SIZE.tree;
    return (this.messageAreaHeight ?? Infinity) >= minimum;
  }

  measureMessageArea(size,cx) {
    const zoom=Number(settings().zoom)||1,height=size.height/zoom,width=size.width/zoom;
    if(Math.abs(height-(this.messageAreaHeight??-1))<0.5&&Math.abs(width-(this.messageAreaWidth??-1))<0.5)return;
    this.messageAreaHeight=height;this.messageAreaWidth=width;this.messageSizeDrag=null;
    if(!this.messageFits())this.textarea?.blur?.();
    cx.notify();
  }

  startMessageResize(event,cx) {
    if (!this.messageFits()) return;
    const height=this.commitMessageHeight();
    this.messageSizeDrag={y:event.position.y,start:height,height,zoom:Number(settings().zoom)||1,project:shared("agent-workbench.project")};
    this.treeFocus.focus();cx.stop_propagation();cx.notify();
  }

  moveMessageResize(event,cx) {
    const drag=this.messageSizeDrag;if(!drag)return;
    if(event.pressed_button!=="left"||drag.zoom!==(Number(settings().zoom)||1)||drag.project!==shared("agent-workbench.project")||window()?.active===false){
      this.messageSizeDrag=null;cx.notify();return;
    }
    const height=Math.max(MESSAGE_SIZE.min,Math.min(this.commitMessageLimit(),drag.start+(drag.y-event.position.y)/drag.zoom));
    if(drag.height!==height){drag.height=height;cx.notify();}
  }

  finishMessageResize(event,cx) {
    this.moveMessageResize({...event,pressed_button:"left"},cx);
    const drag=this.messageSizeDrag;if(!drag)return;
    this.messageSizeDrag=null;
    if(Math.abs(drag.height-drag.start)>=0.5)setShared(MESSAGE_HEIGHT_KEY,Math.round(drag.height));
    cx.notify();
  }

  messageResizeHandle(t) {
    return div().id("commit-message-resize").h(MESSAGE_SIZE.handle).w_full().flex_none().flex().items_center().cursor_row_resize()
      .tooltip("Drag up to enlarge the commit message; drag down to shrink")
      .bg(this.messageSizeDrag?t.hover:t.background).hover(s=>s.bg(t.hover))
      .on_mouse_down("left",(event,cx)=>this.startMessageResize(event,cx))
      .child(div().h(1).w_full().bg(this.messageSizeDrag?t.muted:t.border));
  }

  render(cx) {
    if (this.launcher) return div();
    if (this.asButton) return this.renderButton();
    if(this.editMenu&&(this.editMenu.zoom!==(Number(settings().zoom)||1)||this.editMenu.root!==this.root||this.editMenu.on!==this.on||this.editMenu.path!==this.selected||window()?.active===false))this.editMenu=null;
    if(this.messageSizeDrag&&(this.messageSizeDrag.zoom!==(Number(settings().zoom)||1)||window()?.active===false||!this.shown()))this.messageSizeDrag=null;
    this.syncGrouping();
    const t = theme();
    const compact = Boolean(this.reviewCompact);
    const staged = this.files.filter((f) => f.staged !== "none").length;
    const canCommit = Boolean(this.message.trim() && staged && this.root && !this.busy && this.matchesReview());
    const empty = this.files.length?null:this.loading?"Loading changes…":this.error||(!activeWorkspace()?.members.length?"No included checkouts in this workspace":"No uncommitted changes");

    const commitBox = v_flex().w_full().flex_none().min_h(0).p(MESSAGE_SIZE.padding).gap(MESSAGE_SIZE.gap).rounded(RADIUS.panel).bg(t.background)
      .child(div().id("octo-git-message").h(this.commitMessageHeight()).flex_none().min_h(0).px(8).py(6).rounded(RADIUS.control).border_1().border_color(this.typing ? t.muted : t.border).cursor_text()
        .child(Textarea.new(this.textarea).size_full().text_size(12).line_height("16px").text_color(t.foreground)))
      .child(v_flex().id("commit-message-footer").w_full().flex_none().gap(MESSAGE_SIZE.gap)
        .on_size_change((size,cx)=>{const height=size.height/(Number(settings().zoom)||1);if(Math.abs(height-(this.messageFooterHeight??-1))>=0.5){this.messageFooterHeight=height;cx.notify();}})
      .child(h_flex().h(MESSAGE_SIZE.actions).flex_none().gap(8).items_center()
        .child(div().id("octo-git-commit").h(28).px(12).flex().flex_none().items_center().rounded(RADIUS.control).text_size(12)
          .bg(canCommit ? t.solid : t.raised).text_color(canCommit ? t.solid_foreground : t.dim)
          .when(canCommit, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx))
          .child(this.stagingQueue ? "Staging…" : this.busy ? "Working…" : "Commit"))
        .child(div().id("octo-git-commit-push").h(28).px(10).flex().flex_none().items_center().rounded(RADIUS.control).text_size(12).border_1().border_color(t.border)
          .text_color(canCommit ? t.foreground : t.dim)
          .when(canCommit, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover))).on_click((_e, cx) => this.commit(cx, true))
          .child("Commit and Push…"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(`${staged} staged`)))
      .when(Boolean(this.note), (e) => e.child(div().max_h(64).overflow_y_scrollbar().text_size(11).line_height("16px").text_color(t.ansi1).child(this.note)))
      .when(Boolean(this.done), (e) => e.child(div().h(16).flex_none().text_size(11).line_height("16px").text_color(t.dim).truncate().child(this.done))));

    const noMatch = !empty && Boolean(this.query.trim()) && !this.tree.paths.length;
    const filter = h_flex().id("octo-git-filter").h(28).flex_none().mx(6).mt(5).px(8).gap(6).items_center().rounded(RADIUS.control).border_1()
      .border_color(this.filtering ? t.muted : t.input).bg(t.background).cursor_text()
      .on_click(() => this.filterInput.focus())
      .child(svg(icon("search")).size(14).flex_none().text_color(t.dim))
      .child(Input.new(this.filterInput).flex_1().min_w(0).text_size(13).text_color(t.foreground))
      .when(Boolean(this.query), (e) => e.child(div().id("octo-git-filter-clear").size(20).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.filterInput.set_value(""); this.setQuery("", cx); })
        .child(svg(icon("x")).size(12).text_color(t.muted))));

    // Only the file list flexes with the outer panel. Message height changes on
    // its own handle, never through the native splitter's proportional resizing.
    const left = () => panelShell("commit-tree-panel", t).child(this.toolbar(t))
      .when(!compact&&Boolean(this.error&&this.files.length),e=>e.child(div().px(6).text_size(11).text_color(t.ansi1).child(this.error)))
      .when(!compact,e=>e.child(v_flex().id("commit-message-area").flex_1().min_h(0).overflow_hidden()
        .on_size_change((size,cx)=>this.measureMessageArea(size,cx))
      .child(v_flex().flex_1().min_h(0).rounded(RADIUS.panel)
        .child(filter)
        .child(v_flex().id("octo-git-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).track_focus(this.treeFocus)
          .on_key_down((event,cx)=>this.treeKey(event,cx))
          .when(!empty && !noMatch, (e) => e.children(this.treeRows.map((row) => this.treeRow(row, t))))
          .when(Boolean(empty), (e) => e.child(div().p(8).text_color(t.dim).child(empty)))
          .when(noMatch, (e) => e.child(div().p(8).text_color(t.dim).child("No files match")))
          .when(Boolean(this.limited), (e) => e.child(div().p(8).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_FILES.toLocaleString()} changed files`)))))
       .when(this.messageFits(),e=>e.child(this.messageResizeHandle(t)).child(commitBox))));

    const items = this.items, sizes = this.sizes;
    const diff = compact ? div().flex_1().min_h(0) : this.layout==="split"&&this.splitView?this.splitView.render(t):panelBody("octo-git-diff-area", t).w_full()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
      // Comment rows wrap to this width, so a new width rebuilds them.
      .on_size_change((size, cx) => { const zoom=Number(settings().zoom)||1;this.diffHeight = size.height/zoom; if (Math.abs(size.width/zoom - this.diffWidth) >= 1) { this.diffWidth = size.width/zoom; this.rebuild(); cx.notify(); } })
      .track_focus(this.diffFocus)
      .on_mouse_down("left", (e) => {this.pointerDown(e);this.diffFocus.focus();})
      .on_window_mouse_move((e,cx)=>{if(e.pressed_button==="left")this.dragLines(e,cx);else this.lineDrag=null;})
      .on_window_mouse_up("left",(_e,cx)=>{if(this.lineDrag?.moved){this.suppressClick=true;this.lineDrag=null;cx.notify();}})
      // A hover style inside a virtual-list row doesn't redraw the window when the
      // pointer enters or leaves it, so the + would wait for some other redraw.
      // Redrawing on every move over the diff shows it at once.
      .on_mouse_move((e, cx) => {
        const zoom=Number(settings().zoom)||1,x=e.local_position.x/zoom;
        const half=(this.diffWidth-CENTER)/2;
        this.arrowHover=!this.stagedView&&(this.layout==="split"?x>=half&&x<half+CENTER:x<24);
        cx.notify();
      })
      .when(this.arrowHover,e=>e.tooltip("Revert this change — restore the original block"))
      .on_hover((_hovered, cx) => cx.notify())
      .child(v_virtual_list("octo-git-diff", items.length, items.length ? sizes : SIZE.line, (i) => items[i].key,
        (range) => {
          // What's on screen, for the toolbar's current file.
          this.top = range.start; this.bottom = range.end;
          return items.slice(range.start, range.end).map((item) => this.diffItem(item, t));
        })
        .track_scroll(this.scroll).on_item_click((key, cx) => this.clickDiff(key, cx))
        .on_item_secondary_click((key,event,cx)=>{this.diffFocus.focus();this.changeMenu(this.items[this.keyIndex.get(key)],cx,event);}).size_full())
      .child(Scrollbar.vertical("octo-git-diff").viewport_from_layout().absolute().inset_0());
    const right = panelShell("commit-preview-panel", t)
      .when(Boolean(this.selected),e=>e.child(panelHeader("commit-preview-header", t).px(10).gap(6)
        .child(jb("file")).child(div().flex_1().min_w(0).truncate().child(this.workspace?.file(this.selected)?`${this.workspace.file(this.selected).member.name}/${this.workspace.file(this.selected).rawPath}`:this.selected||"Diff"))
        .when(this.stagedView,e=>e.child(div().px(6).rounded(RADIUS.control).text_size(11).text_color(t.foreground).child("Staged")))
        .when(this.detailLoading,e=>e.child(div().text_size(11).text_color(t.dim).child("Refreshing…")))))
      .when(!compact&&Boolean(this.detailError),e=>e.child(div().px(8).text_size(11).text_color(t.dim).child(this.detailError)))
      .child(diff);

    const bar = this.branches.bar(t);
    return workspaceFrame("octo-git", t).relative().overflow_hidden()
      .on_mouse_down("right",(event,cx)=>this.positionChangeMenu(event,cx))
      .on_key_down((e,cx)=>this.editorKey(e,cx))
      .on_window_mouse_move((e,cx)=>this.moveMessageResize(e,cx))
      .on_window_mouse_up("left",(e,cx)=>this.finishMessageResize(e,cx))
      .on_size_change((size,cx) => {
        if(this.editMenu&&this.size&&(size.width!==this.size.width||size.height!==this.size.height)){this.editMenu=null;cx.notify();}
        this.size = size;
        const compact = compactReview(size.height / (Number(settings().zoom) || 1));
        if (compact !== Boolean(this.reviewCompact)) {
          this.reviewCompact = compact; this.messageSizeDrag = null;
          if (compact) { this.textarea?.blur(); this.filterInput?.blur(); }
          cx.notify();
        }
      })
      .child(this.branches.layer(t, this.size))
      .child(this.editLayer(t))
      .when(!compact&&Boolean(bar), (e) => e.child(bar))
      .when(this.panel, (e) => e.child(workspaceColumns(left(), right)))
      .when(!this.panel, (e) => e.child(div().flex_1().min_h(0).child(right)))
      .when(!compact&&Boolean(this.done)&&(this.history().undo.length>0||this.history().redo.length>0),e=>e.child(h_flex().h(28).px(8).gap(8).items_center().rounded(RADIUS.panel).bg(t.chrome)
        .child(div().text_size(11).text_color(t.muted).child(this.done))
        .child(this.button("edit-undo","Undo","plain",!this.busy&&this.history().undo.length>0,cx=>this.undoEdit("undo",cx),t))
        .when(this.history().redo.length>0,e=>e.child(this.button("edit-redo","Redo","plain",!this.busy,cx=>this.undoEdit("redo",cx),t)))));
  }

  close() {
    this.pendingWatch?.cancel();
    this.watched = null;
    this.scroll?.release();
    this.repositoryScroll?.release();
    this.filterInput?.release(); this.textarea?.release();
    this.commentInput?.release(); this.noteInput?.release();
    this.branches?.search?.release(); this.branches?.field?.release();
    if (this.pinned && this._busy && shared("agent-workbench.git-operation")===this.operationToken) {setShared("agent-workbench.git-busy", false);setShared("agent-workbench.git-operation",null);}
  }
}
