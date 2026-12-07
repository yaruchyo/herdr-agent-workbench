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

const ownerFor = (known, cwd) => known.filter(c => inside(cwd, c.path)).sort((a, b) => b.path.length - a.path.length)[0];
const labelFor = (owner, cwd) => {
  const root = clean(owner.project.root);
  return inside(cwd, root) ? cwd === root ? owner.project.name : cwd.slice(root.length + 1)
    : basename(owner.path) + cwd.slice(owner.path.length);
};

// Rows for one project-grouped list. `stacks` is `herdr-run status --json`:
// their services own their ports and keep their recipe order. Other listeners
// map to the most specific checkout; processes sharing one socket (a reload
// supervisor and its worker) are one row.
export function serviceRows(processes, stacks, {catalog = [], inventory = {}, closedProjects = []} = {}) {
  const known = checkouts(catalog, inventory, new Set(closedProjects));
  // Stopped servers of open projects stay listed so they can be started here.
  stacks = stacks.filter(s => s.services.some(v => v.state !== "stopped") || ownerFor(known, clean(s.project)));
  const owned = new Set(stacks.flatMap(s => s.services.filter(v => v.terminal).map(v => v.port)));
  const rows = [], merged = new Map();
  for (const process of processes) {
    if (!process.cwd || process.ports.every(port => owned.has(port))) continue;
    const owner = ownerFor(known, process.cwd);
    if (!owner) continue;
    const key = process.cwd + "|" + process.ports.join(",");
    if (merged.has(key)) { merged.get(key).pids.push(process.pid); continue; }
    const row = {key: process.pid, pids: [process.pid], program: process.program, cwd: process.cwd,
      label: labelFor(owner, process.cwd), branch: owner.branch, ports: process.ports,
      urls: process.ports.map(port => `http://localhost:${port}`), order: owner.order, projectId: owner.project.id,
      groupKey: owner.project.id, project: owner.project.name, machine: null};
    merged.set(key, row); rows.push(row);
  }
  stacks.forEach(stack => {
    const root = clean(stack.project), project = ownerFor(known, root)?.project;
    stack.services.forEach((service, index) => {
      const cwd = service.cwd ? clean(service.cwd) : null, owner = cwd && ownerFor(known, cwd);
      const ready = service.state === "ready";
      rows.push({...service, managed: true, key: `${stack.key}/${service.name}`, stack: stack.key, root,
        cwd, ports: ready ? [service.port] : [], urls: ready ? [service.url] : [],
        branch: owner?.branch || null, checkout: owner ? labelFor(owner, cwd) : cwd || "",
        order: project ? known.find(c => c.project === project).order : Infinity, rank: index,
        projectId: project?.id || null, groupKey: project?.id || "stack:" + stack.key,
        project: project?.name || basename(root), machine: null});
    });
  });
  // A stack keeps its recipe order above the project's other listeners.
  return rows.sort((a, b) => a.order - b.order || Boolean(b.managed) - Boolean(a.managed) ||
    (a.managed ? a.rank - b.rank : a.label.localeCompare(b.label) || (a.ports[0] || 0) - (b.ports[0] || 0)));
}

// What the stack header says: what runs, what is selected and what is happening.
export function stackSummary(stack, selected) {
  const transition = stack.transition || {}, phase = transition.phase || (stack.workspace ? "ready" : "stopped");
  const busy = ["preparing", "switching", "recovering"].includes(phase);
  return {
    preview: stack.workspace || null, selected: selected || null, phase, busy,
    target: busy || phase === "failed" ? transition.target || null : null,
    error: phase === "failed" ? transition.error || "" : "",
    running: Boolean(stack.workspace), desired: stack.desired || "stopped",
    mismatch: Boolean(selected && stack.workspace && selected !== stack.workspace),
  };
}
