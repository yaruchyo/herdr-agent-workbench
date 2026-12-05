import { exec, readTextFile, appHome, shared, setShared, machines } from "herdr";

const get = name => shared(`agent-workbench.${name}`);
const put = (name, value) => setShared(`agent-workbench.${name}`, value);

export class RepositoryDiscovery {
  constructor() { this.running = new Set(); this.checked = new Map(); }
  refresh(cx) {
    if (get("git-busy")) return;
    // Migrate old caches, including closed projects. Full refs belong to the Git
    // panel; workspace consumers only need local branches and checkout metadata.
    if (!this.compacted) {
      const inventory = get("repositories") || {};
      let changed = false;
      for (const scan of Object.values(inventory)) for (const repo of scan.repositories || []) {
        if (repo.refs?.some(ref => ref.kind !== 'local')) {
          repo.refs = repo.refs.filter(ref => ref.kind === 'local'); changed = true;
        }
      }
      if (changed) put("repositories", inventory);
      this.compacted = true;
    }
    const revision = get("repositories-refresh") || 0;
    const ready=new Set(machines().filter(m=>m.layout==='ready').map(m=>m.name||null));
    const closed=new Set(get('closed-projects')||[]);
    const projects = (get("projects") || []).filter(p=>ready.has(p.on||null)&&!closed.has(p.id));
    // A single owner, two scans at most, and a one-minute cache even on failure.
    for (const project of projects) {
      if (this.running.size >= 2) break;
      const checked = this.checked.get(project.id);
      if (this.running.has(project.id) || (checked?.revision === revision && Date.now() - checked.at < 60000)) continue;
      this.running.add(project.id);
      put("repository-scanning", [...this.running]);
      cx.spawn(async cx => {
        try {
          this.source ||= await readTextFile(`${appHome()}/mods/workbench-nav/discover_repositories.py`);
          const result = await exec("python3", ["-c", this.source, project.root], {on: project.on, timeout: 30000});
          if (result.code !== 0) throw Error(result.stderr || "Repository discovery failed");
          const scan = JSON.parse(result.stdout), inventory = get("repositories") || {};
          // Retain history inventory until the Git panel refreshes it. Discovery
          // owns filesystem roots, not ref/status-cache lifetime.
          for(const repo of scan.repositories){const old=inventory[project.id]?.repositories.find(r=>r.id===repo.id);
            if(old?.refs)repo.refs=old.refs.filter(ref=>ref.kind==='local');
            repo.worktrees=repo.worktrees.map(tree=>{const previous=old?.worktrees.find(w=>w.path===tree.path);return previous?{...previous,...tree}:tree;});}
          if (!scan.complete) {
            // A timeout/offline subdirectory cannot silently remove existing targets.
            for (const repo of inventory[project.id]?.repositories || [])
              if (!scan.repositories.some(r => r.id === repo.id)) scan.repositories.push(repo);
          }
          // No writes to shared Git inventory during staging/checkout/commit.
          if (!get("git-busy")) put("repositories", {...inventory, [project.id]: {...scan, on: project.on || null}});
          else this.checked.delete(project.id);
        } catch (error) {
          const inventory = get("repositories") || {}, old = inventory[project.id];
          if (!get("git-busy")) put("repositories", {...inventory, [project.id]: {...old, root: project.root, on: project.on || null,
            repositories: old?.repositories || [], warnings: [String(error)], complete: false}});
        } finally {
          if (!get("git-busy")) this.checked.set(project.id, {revision, at: Date.now()});
          this.running.delete(project.id); put("repository-scanning", [...this.running]); cx.notify();
          this.refresh(cx);
        }
      });
    }
  }
}
