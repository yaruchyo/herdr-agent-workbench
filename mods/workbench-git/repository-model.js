// GENERATED from ui/repository-model.js; run scripts/sync-workbench-ui.py after changes.
// Pure selection rules shared by both Git panels. Project/editor context is separate.
export function visibleRepositories(project, inventory, filters) {
  const hidden = new Set(filters?.[project?.id]?.hidden || []);
  return (inventory?.[project?.id]?.repositories || []).filter(repo => !hidden.has(repo.id));
}

export function repositoryReview(project, inventory, selections, review, filters) {
  if (!project) return null;
  const scan = inventory?.[project.id];
  if (!scan) return !filters?.[project.id] && review?.project === project.id ? review : null;
  const saved = selections?.[project.id];
  const repos = visibleRepositories(project, inventory, filters);
  const repo = repos.find(r => r.id === saved?.repository) ||
    repos.find(r => r.worktrees.some(w => w.path === review?.cwd)) || repos[0];
  if (!repo) return null;
  const tree = repo.worktrees.find(w => w.path === saved?.checkouts?.[repo.id]) ||
    repo.worktrees.find(w => w.path === review?.cwd) ||
    repo.worktrees.find(w => w.path === repo.root) || repo.worktrees[0];
  return tree ? {project: project.id, repository: repo.id, cwd: tree.path, on: project.on || null,
    name: repo.name, branch: tree.branch, main: tree.path === repo.root} : null;
}

export function selectRepository(project, inventory, selections, repository, cwd, filters) {
  const repo = visibleRepositories(project, inventory, filters).find(r => r.id === repository);
  if (!repo?.worktrees.some(w => w.path === cwd)) return null;
  const old = selections?.[project.id];
  return {...selections, [project.id]: {repository, checkouts: {...old?.checkouts, [repository]: cwd}}};
}
