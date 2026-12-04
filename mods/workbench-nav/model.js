// Pure grouping: Git common directory identifies a project; checkout path
// identifies a review context. Terminal selection never changes that context.
export const basename = path => (path || "").replace(/\/+$/, "").split("/").pop() || "Home";
export const locationKey = (on, cwd) => JSON.stringify([on || null, cwd || ""]);

export function parseWorktrees(text) {
  const trees = [];
  let current;
  for (const field of text.split("\0")) {
    if (field.startsWith("worktree ")) { current = { path: field.slice(9), branch: "detached" }; trees.push(current); }
    else if (current && field.startsWith("branch ")) current.branch = field.slice(7).replace(/^refs\/heads\//, "");
    else if (current && field === "bare") current.bare = true;
    else if (current && field.startsWith("prunable")) current.prunable = true;
  }
  return trees.filter(tree => !tree.bare && !tree.prunable);
}

export function tabLocations(spaces, panes) {
  return spaces.flatMap(space => space.tabs.map(tab => {
    const own = panes.filter(pane => pane.tab === tab.id && pane.terminal);
    const lead = own.find(pane => pane.focused) || own.find(pane => pane.program?.agent) || own[0];
    const cwd = lead?.cwd || space.folder;
    return { space: space.id, spaceName: space.name, tab: tab.id, on: space.machine || null,
      cwd, key: locationKey(space.machine, cwd), active: space.active && tab.active };
  }));
}

export function buildProjects(locations, inventory, remembered=[], owners={}) {
  const result = new Map();
  for (const item of locations) {
    // Shells still at home inherit their space's known repository, when any.
    const own = inventory[item.key];
    const sibling = locations.find(other => other.space === item.space && inventory[other.key]?.common);
    const info = own?.common ? own : sibling ? inventory[sibling.key] : own;
    const identity = info?.common || info?.root || item.cwd;
    if (!identity) continue;
    const owner=remembered.find(p=>p.id===owners[item.tab]&&(p.on||null)===(item.on||null)) ||
      remembered.find(p=>(p.on||null)===(item.on||null)&&p.tabs.some(t=>t.tab===item.tab));
    const id = owner?.id||locationKey(item.on, identity);
    if (!result.has(id)) {
      const trees = info?.worktrees?.length ? info.worktrees : [{ path: info?.root || item.cwd, branch: "folder" }];
      result.set(id, owner?{...owner,tabs:[]}:{ id, name: basename(trees[0].path), on: item.on, common: info?.common || null,
        root: trees[0].path, worktrees: trees, tabs: [] });
    }
    const project = result.get(id);
    project.tabs.push({ ...item, root: own?.root || info?.root || item.cwd });
    if(!owner)for (const tree of info?.worktrees || []) if (!project.worktrees.some(t => t.path === tree.path)) project.worktrees.push(tree);
  }
  return [...result.values()];
}

export function reviewFor(project, saved) {
  if (!project) return null;
  const tree = project.worktrees.find(tree => tree.path === saved) || project.worktrees[0];
  return tree ? { project: project.id, cwd: tree.path, on: project.on, branch: tree.branch,
    main: tree.path === project.root, name: project.name } : null;
}

export function terminalLabel(tab, pane) {
  if (tab.named && tab.name !== pane?.program?.name) return tab.name;
  const title = (pane?.title || "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
  if (pane?.program?.agent && title && !title.includes("@") && !/^[~/]/.test(pane.title || "") && title !== pane.terminal) return title;
  return pane?.program?.name || (tab.named ? tab.name : `Terminal ${tab.index}`);
}

// Project-wide order spans spaces. Reordering must never move a core tab to
// another checkout or change the selected terminal/review context.
export function orderedTabs(tabs, saved = []) {
  const byId = new Map(tabs.map(tab => [tab.tab, tab]));
  const ids = [...new Set([...saved, ...tabs.map(tab => tab.tab)])];
  return ids.filter(id => byId.has(id)).map(id => byId.get(id));
}

export function reorderTabs(tabs, from, target, after = false) {
  const ids = tabs.map(tab => tab.tab);
  if (from === target || !ids.includes(from) || !ids.includes(target)) return ids;
  ids.splice(ids.indexOf(from), 1);
  ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, from);
  return ids;
}

export function orderedProjects(projects, saved = []) {
  const byId = new Map(projects.map(project => [project.id, project]));
  return [...new Set([...saved, ...projects.map(project => project.id)])]
    .filter(id => byId.has(id)).map(id => byId.get(id));
}

// Keep closed projects in their saved slots while the visible projects move.
export function projectOrder(catalog, visibleOrder) {
  const moving = new Set(visibleOrder);
  let next = 0;
  return catalog.map(project => moving.has(project.id) ? visibleOrder[next++] : project.id);
}

export function projectCatalog(discovered, remembered = [], orders = {}, projectsOrder = []) {
  const current = new Map(discovered.map(p => [p.id, p]));
  return orderedProjects([...remembered.map(p => current.get(p.id) || { ...p, tabs: [] }),
    ...discovered.filter(p => !remembered.some(old => old.id === p.id))]
    .map(p => ({ ...p, tabs: orderedTabs(p.tabs, orders[p.id]) })), projectsOrder);
}
