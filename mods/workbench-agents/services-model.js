// Pure service rules: no Herdr calls, no process access, no UI.
// macOS assigns 49152–65535 automatically; agents and helpers listen there.
export const EPHEMERAL_PORT = 49152;

const clean = path => (path || "").replace(/\/+$/, "") || "/";
const inside = (path, root) => path === root || path.startsWith(root === "/" ? "/" : root + "/");
const basename = path => clean(path).split("/").pop();

// `lsof -F` emits one field per line: p<pid>, c<command>, n<name>.
export function parseListeners(text) {
  const processes = new Map();
  let current = null;
  for (const line of (text || "").split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") {
      current = processes.get(value) || {pid: value, program: "", ports: new Set()};
      processes.set(value, current);
    } else if (current && line[0] === "c") current.program = value;
    else if (current && line[0] === "n") {
      const port = Number(value.slice(value.lastIndexOf(":") + 1));
      if (Number.isInteger(port) && port > 0 && port < EPHEMERAL_PORT) current.ports.add(port);
    }
  }
  return [...processes.values()].filter(p => p.ports.size)
    .map(p => ({...p, ports: [...p.ports].sort((a, b) => a - b)}));
}

export function parseFolders(text) {
  const folders = new Map();
  let pid = null;
  for (const line of (text || "").split("\n")) {
    if (line[0] === "p") pid = line.slice(1);
    else if (pid && line[0] === "n") folders.set(pid, clean(line.slice(1)));
  }
  return folders;
}

// Every local checkout known for an open project: its root, Git worktrees and
// nested repositories published by Navigation's discovery.
function checkouts(catalog, inventory, closed) {
  const result = [];
  catalog.forEach((project, order) => {
    if (project.on || closed.has(project.id)) return;
    const branches = new Map();
    // Navigation labels non-Git folders with the placeholder branch "folder".
    const add = tree => { if (tree?.path && !branches.has(clean(tree.path))) branches.set(clean(tree.path), tree.branch && tree.branch !== "folder" ? tree.branch : null); };
    (project.worktrees || []).forEach(add);
    for (const repo of inventory?.[project.id]?.repositories || []) (repo.worktrees || []).forEach(add);
    if (!branches.has(clean(project.root))) branches.set(clean(project.root), null);
    for (const [path, branch] of branches) result.push({project, order, path, branch});
  });
  return result;
}

// The most specific checkout owns a process, so nested repos and worktrees win.
export function serviceRows(processes, {catalog = [], inventory = {}, closedProjects = []} = {}) {
  const known = checkouts(catalog, inventory, new Set(closedProjects));
  const rows = [];
  for (const process of processes) {
    if (!process.cwd) continue;
    const owner = known.filter(c => inside(process.cwd, c.path))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!owner) continue;
    const root = clean(owner.project.root);
    const label = inside(process.cwd, root)
      ? process.cwd === root ? owner.project.name : process.cwd.slice(root.length + 1)
      : basename(owner.path) + process.cwd.slice(owner.path.length);
    rows.push({key: process.pid, pid: process.pid, program: process.program, cwd: process.cwd, label,
      branch: owner.branch, ports: process.ports, urls: process.ports.map(port => `http://localhost:${port}`),
      order: owner.order, projectId: owner.project.id, groupKey: owner.project.id,
      project: owner.project.name, machine: null});
  }
  return rows.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label) || a.ports[0] - b.ports[0]);
}
