// GENERATED from ui/repositories.js; run scripts/sync-workbench-ui.py after changes.
import { div } from "gpui-kit";
import { v_flex, Scrollbar } from "gpui-base";
import { shared, setShared, run } from "herdr";
import { repositoryReview, selectRepository } from "./repository-model.js";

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
