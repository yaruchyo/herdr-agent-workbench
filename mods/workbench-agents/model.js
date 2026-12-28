// AgentInfo owns attention state: a viewed completion is idle, not still done.
export const STATES = [
  {id:"blocked", label:"Needs input"},
  {id:"done", label:"Completed"},
  {id:"working", label:"Running"},
  {id:"idle", label:"Idle"},
  {id:"unknown", label:"Status unavailable"},
];
export const statusOf = value => value === "error" ? "blocked" :
  STATES.some(s => s.id === value) ? value : "unknown";
const clean = value => (value || "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|[✦✧⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✓✔◉●○]\s*[-·:]?\s*)+/u, "").trim();
const basename = path => (path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();

export function agentRows({agents = [], terminals = [], panes = [], spaces = [], catalog = [], closedProjects = [], terminalOwners = {}, machines = [{name:null,layout:'ready'}]}) {
  const paneByTerminal = new Map(panes.filter(p => p.terminal).map(p => [p.terminal, p]));
  const terminalByAddress = new Map(terminals.map(t => [t.address, t]));
  const tabs = new Map(spaces.flatMap(s => s.tabs.map(t => [t.id, {...t, space:s}])));
  const projectByTab = new Map(catalog.flatMap(p => p.tabs.map(t => [t.tab, p])));
  const projectById = new Map(catalog.map(p=>[p.id,p])), closed = new Set(closedProjects);
  const ready = new Set(machines.filter(m=>m.layout==='ready').map(m=>m.name||null));
  const machineOf = address => address.includes('/') ? address.slice(0,address.lastIndexOf('/')) : null;
  const tabFor = a => {
    const terminal=terminalByAddress.get(a.address), machine=machineOf(a.address);
    const label=terminal?.labels?.['herdr.tab'];
    // Core labels are machine-local; panes/agents already use qualified IDs.
    return paneByTerminal.get(a.address)?.tab || a.tab || (label ? machine ? `${machine}/${label}` : label : null);
  };
  const source = new Map(agents.map(a => [a.address, a]));
  // Include reported agents without a pane (including background sub-agents).
  for (const t of terminals) {
    if (t.state !== "live" || !t.program?.agent || source.has(t.address)) continue;
    const pane = paneByTerminal.get(t.address);
    source.set(t.address, {...t, pane:pane?.pane, tab:pane?.tab, status:t.status});
  }
  const projectFor = (a, visited = new Set()) => {
    if (!a || visited.has(a.address)) return null;
    visited.add(a.address);
    const tab = tabFor(a);
    return projectByTab.get(tab) || projectById.get(terminalOwners[tab]) || projectFor(terminalByAddress.get(a.address)?.parent ?
      source.get(terminalByAddress.get(a.address).parent) || terminalByAddress.get(terminalByAddress.get(a.address).parent) : null, visited);
  };
  const rows = [...source.values()].filter(a => {
    const terminal = terminalByAddress.get(a.address);
    // AgentInfo and terminal/layout snapshots can arrive separately on reconnect.
    // Missing is not live evidence; defer it rather than flashing a closed chat.
    return terminal?.state === "live" && ready.has(machineOf(a.address));
  }).map(a => {
    const pane = paneByTerminal.get(a.address), terminal = terminalByAddress.get(a.address);
    const tabId = tabFor(a), tab = tabs.get(tabId), project = projectFor(a);
    if (tabId && (!tab || !project)) return null;
    if (!tabId && terminal?.parent && !project) return null;
    const program = a.program || pane?.program || terminal?.program;
    const reportedTitle = clean(pane?.title || a.title || terminal?.name);
    const informative = reportedTitle && reportedTitle !== a.address && reportedTitle !== program?.name &&
      reportedTitle.toLowerCase() !== program?.key && !/^[~/]|^[A-Za-z]:[\\/]/.test(reportedTitle) && !reportedTitle.includes("@");
    const chatTitle = terminal.labels?.['workbench.history'] && terminal.labels['workbench.history-title'];
    const title = chatTitle || pane?.name || a.pane_name || (tab?.named && tab.name !== program?.name ? tab.name :
      informative ? reportedTitle : `${program?.name || "Agent"}${tab ? ` · Terminal ${tab.index || a.tab_index || tab.name}` : ""}`);
    const cwd = pane?.cwd || terminal?.cwd;
    const machine = project?.on || tab?.space.machine || (a.address.includes("/") ? a.address.split("/")[0] : null);
    return {address:a.address, pane:pane?.pane || null, tab:tabId || null,
      groupKey:project?.id || JSON.stringify([machine,tab?.space.id || a.space || cwd || "background"]),
      projectId:project?.id || null, project:project?.name || tab?.space.name || a.space_name || basename(cwd) || "Background",
      title, program, status:statusOf(a.status), cwd, machine, parent:terminal?.parent || null};
  }).filter(row=>row&&!closed.has(row.projectId));
  // Resolve against the full catalog first: otherwise a closed project's
  // agents and background children leak back into the list as unknown groups.
  // The catalog already follows project-tab order and carries each project's
  // live, reordered terminal tabs. Status and title never affect placement.
  const ordered = [], emitted = new Set();
  const append = row => {
    if (!row || emitted.has(row.address)) return;
    emitted.add(row.address);ordered.push(row);
    // A background child has no tab; put it directly after its parent.
    for (const child of rows) if (!child.tab && child.parent === row.address) append(child);
  };
  const inTabOrder = members => {
    for (const pane of panes) append(members.find(row => row.address === pane.terminal));
    for (const row of members) append(row);
  };
  for (const project of catalog) {
    for (const tab of project.tabs) inTabOrder(rows.filter(row => row.projectId === project.id && row.tab === tab.tab));
    for (const row of rows) if (row.projectId === project.id) append(row);
  }
  for (const group of projectGroups(rows)) inTabOrder(group.members);
  // Group fallback/background rows too, while retaining first-seen group order.
  return projectGroups(ordered).flatMap(group => group.members);
}

export function projectGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const id = row.groupKey || row.projectId || JSON.stringify([row.machine || null,row.project]);
    if (!groups.has(id)) groups.set(id,{id,name:row.project,machine:row.machine,members:[]});
    groups.get(id).members.push(row);
  }
  return [...groups.values()];
}

// One terminal tab is one moving block, including split panes and background
// helpers. Shell-only tabs have no sidebar block and remain in Navigation's order.
export function agentTabs(rows) {
  const byAddress = new Map(rows.map(row => [row.address, row])), groups = new Map();
  for (const row of rows) {
    let owner = row;
    const seen = new Set();
    while (!owner.tab && owner.parent && !seen.has(owner.address)) {
      seen.add(owner.address);
      const parent = byAddress.get(owner.parent);
      if (!parent) break;
      owner = parent;
    }
    const id = owner.tab || `agent:${owner.address}`;
    if (!groups.has(id)) groups.set(id,{id,tab:owner.tab || null,members:[]});
    groups.get(id).members.push(row);
  }
  return [...groups.values()];
}

// Every open project gets a heading (so its + stays reachable), in project order;
// fallback/background groups follow.
export function withProjects(groups, projects, closedProjects = [], machines = [{name:null,layout:'ready'}], preview = null) {
  if (preview && preview.length === projects.length) {
    const byProject = new Map(projects.map(p => [p.id,p]));
    if (preview.every(id => byProject.has(id))) projects = preview.map(id => byProject.get(id));
  }
  const closed=new Set(closedProjects), settled=new Set(machines.filter(m=>m.layout!=='loading').map(m=>m.name||null));
  projects=projects.filter(p=>!closed.has(p.id)&&settled.has(p.on||null));
  groups=groups.filter(g=>!closed.has(g.id)&&settled.has(g.machine||null));
  const byId = new Map(groups.map(group => [group.id, group]));
  const listed = projects.map(p => ({...(byId.get(p.id) || {id:p.id, name:p.name, machine:p.on || null, members:[]}), project:true}));
  const known = new Set(projects.map(p => p.id));
  return [...listed, ...groups.filter(group => !known.has(group.id))];
}

// Closing a row's terminal: the pane when its tab is split, otherwise the tab;
// a background agent without a pane is killed by address.
export function closeAction(row, panes) {
  if (!row.pane) return {command:"terminal.kill", args:{terminal:row.address}};
  const siblings = panes.filter(p => p.tab === row.tab && p.terminal);
  return siblings.length > 1 ? {command:"pane.close", args:{pane:row.pane}} : {command:"tab.close", args:{id:row.tab, confirmed:true}};
}

export const findNode = (node, id) => node?.id === id ? node :
  (node?.children || []).map(child => findNode(child, id)).find(Boolean);
