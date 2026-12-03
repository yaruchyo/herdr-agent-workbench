// GENERATED from ui/repositories.js; run scripts/sync-workbench-ui.py after changes.
import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { shared, setShared, run } from "herdr";
import { RADIUS } from "./geometry.js";
import { repositoryReview, selectRepository, visibleRepositories } from "./repository-model.js";

const get = name => shared(`agent-workbench.${name}`);
const put = (name, value) => setShared(`agent-workbench.${name}`, value);
export const currentProject = () => (get("projects") || []).find(p => p.id === get("project"));
export function gitReview() {
  return repositoryReview(currentProject(), get("repositories"), get("git-selections"), get("review"), get("git-filters"));
}
export function chooseRepository(repository, cwd) {
  if (get("git-busy")) return false;
  const next = selectRepository(currentProject(), get("repositories"), get("git-selections"), repository, cwd, get("git-filters"));
  if (!next) return false;
  put("git-selections", next);
  return true;
}
export function chooseCheckoutIndex(index) {
  const targets = visibleRepositories(currentProject(),get("repositories"),get("git-filters"))
    .flatMap(repo => orderedWorktrees(repo).map(tree => ({repo, tree})));
  const target = targets[index];
  return target ? chooseRepository(target.repo.id, target.tree.path) : false;
}
function orderedWorktrees(repo) {
  const primary = repo.worktrees.find(w => w.path === repo.root) || repo.worktrees[0];
  return [primary, ...repo.worktrees.filter(w => w !== primary)].filter(Boolean);
}
export function refreshRepositories() {
  run("workbench-nav.refresh-repositories", {});
}
export function setRepositoryVisibility(projectId, ids, visible) {
  if (get("git-busy") || currentProject()?.id !== projectId) return false;
  const filters = get("git-filters") || {}, hidden = new Set(filters[projectId]?.hidden || []);
  const known = new Set((get("repositories")?.[projectId]?.repositories || []).map(r => r.id));
  for (const id of ids) if (known.has(id)) {if (visible) hidden.delete(id); else hidden.add(id);}
  put("git-filters", {...filters, [projectId]: {hidden: [...hidden]}});
  const selected = gitReview();
  if (selected?.repository) chooseRepository(selected.repository, selected.cwd);
  return true;
}
export function repositoryEmptyMessage() {
  const scan=get("repositories")?.[currentProject()?.id];
  return scan?.repositories?.length ? "No repositories selected" : scan ? "No Git repositories found" : "Waiting for repository discovery…";
}

// The native scroll area needs a definite viewport, not just a max-height.
// The scrollbar and area share an id; the retained handle belongs to the panel.
export function repositoryScrollArea(id, rows, empty, scroll, height=156) {
  return div().relative().h(Math.min(height, Math.max(28,rows.length*26))).min_h(0).flex_none()
    .child(v_flex().id(id).size_full().min_h(0).overflow_y_scroll().pr(12).gap(1)
      .when(Boolean(scroll),el=>el.track_scroll(scroll)).children(rows)
      .when(!rows.length,el=>el.child(empty)))
    .child(Scrollbar.vertical(id).mode("always").absolute().inset_0());
}
export function updateRepositoryWorktrees(context, worktrees) {
  if (!context?.repository) return false;
  const inventory = get("repositories") || {}, scan = inventory[context.project];
  if (!scan) return false;
  const repositories = scan.repositories.map(repo => repo.id === context.repository ? {...repo, worktrees} : repo);
  if (JSON.stringify(repositories) !== JSON.stringify(scan.repositories))
    put("repositories", {...inventory, [context.project]: {...scan, repositories}});
  return true;
}

// Every checkout is visible, including external linked worktrees. Large inventories scroll.
// The file tree/history below remains scoped to the highlighted repository + checkout.
export function repositoryPicker(id, t, changed, scroll, height=156) {
  const project = currentProject(), scan = get("repositories")?.[project?.id], selected = gitReview();
  const scanning = get("repository-scanning")?.includes(project?.id);
  const visible = visibleRepositories(project,get("repositories"),get("git-filters"));
  const rows = visible.flatMap(repo => {
    return orderedWorktrees(repo).map((tree, index) => {
      const active = selected?.repository === repo.id && selected.cwd === tree.path;
      return h_flex().id(`${id}-${repo.id}-${tree.path}`).h(25).flex_none().px(6).gap(5)
        .rounded(RADIUS.control).items_center().bg(active ? t.selected : t.background)
        .text_color(active ? t.foreground : t.muted).tooltip(`${repo.name}\n${tree.path}${tree.locked ? "\nLocked worktree" : ""}`)
        .when(!get("git-busy"), el => el.cursor_pointer().hover(s => s.bg(active ? t.selected : t.hover))
          .on_click((_e, cx) => {if (chooseRepository(repo.id, tree.path)) changed(cx);}))
        .child(div().flex_1().min_w(0).truncate().when(index === 0, el => el.font_semibold())
          .child(index === 0 ? repo.name : `  ↳ ${tree.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop()}`))
        .child(div().max_w(150).truncate().text_size(11).child(tree.branch || "detached"));
    });
  });
  return v_flex().flex_none().gap(2)
    .child(h_flex().h(23).px(6).items_center().gap(4)
      .child(div().flex_1().text_size(11).text_color(t.dim).child(scanning ? "Discovering repositories…" : `Repositories · ${visible.length}/${scan?.repositories?.length || 0}`))
      .child(div().id(`${id}-refresh`).px(5).rounded(RADIUS.control).text_size(11).text_color(t.muted).child("↻")
        .tooltip("Discover repositories and linked worktrees").cursor_pointer().hover(s => s.bg(t.hover))
        .on_click(() => refreshRepositories())))
    .child(repositoryScrollArea(id,rows,div().px(6).py(4).text_size(11).text_color(t.dim)
      .child(repositoryEmptyMessage()),scroll,height))
    .when(Boolean(scan?.warnings?.length), el => el.child(div().px(6).text_size(11).text_color(t.ansi3)
      .tooltip(scan.warnings.join("\n")).child("Discovery incomplete · hover for details")));
}
