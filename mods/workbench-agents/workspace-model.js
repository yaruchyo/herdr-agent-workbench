// GENERATED from ui/workspace-model.js; run scripts/sync-workbench-ui.py after changes.
// A feature workspace maps repository identities to exact checkout paths.
// Missing or ambiguous repositories never fall back to another feature/main.
const base=p=>(p||'').replace(/[\\/]+$/,'').split(/[\\/]/).pop();
const parent=p=>p.replace(/[\\/][^\\/]+[\\/]*$/,'');
export function featureWorkspaces(project,repositories=[],registered=[]) {
  if(!project)return [];
  const groups=new Map();
  const ensure=(id,name,root=null)=>{if(!groups.has(id))groups.set(id,{id,name,root,members:[],missing:[],ambiguous:[]});return groups.get(id);};
  const claimed=new Set();
  for(const workspace of registered){
    const group=ensure(workspace.id,workspace.name,workspace.root);
    for(const member of workspace.members||[]){
      const repo=repositories.find(r=>r.id===member.repository),tree=repo?.worktrees.find(w=>w.path===member.cwd);
      if(tree&&(!workspace.id.startsWith('branch:')||tree.branch===workspace.name)){group.members.push({...member,name:repo.name,branch:tree.branch,on:project.on||null,general:tree.path===repo.worktrees[0]?.path});claimed.add(JSON.stringify([repo.id,tree.path]));}
    }
  }
  for(const repo of repositories){
    const primary=repo.worktrees[0];
    for(const ref of repo.refs||[])if(ref.kind==='local')ensure('branch:'+ref.name,ref.name);
    for(const tree of repo.worktrees){
      if(tree.available===false||tree.prunable||tree.bare)continue;
      if(claimed.has(JSON.stringify([repo.id,tree.path])))continue;
      const detached=!tree.branch||tree.branch==='detached';
      // Conventional workspace/.worktrees/<feature>/<repository> layouts also
      // identify legacy detached sets. External detached checkouts stay distinct.
      const folder=parent(tree.path),conventional=base(tree.path)===base(repo.root);
      const id=detached?`detached:${conventional?folder:tree.path}`:`branch:${tree.branch}`;
      const name=detached?`${base(conventional?folder:tree.path)} (detached)`:tree.branch;
      const group=ensure(id,name,tree===primary?project.root:conventional?folder:null);
      group.members.push({repository:repo.id,name:repo.name,cwd:tree.path,branch:tree.branch,on:project.on||null,general:tree===primary});
    }
  }
  for(const group of groups.values()){
    for(const repo of repositories){
      const matches=group.members.filter(m=>m.repository===repo.id);
      if(matches.length>1){group.ambiguous.push({repository:repo.id,name:repo.name,paths:matches.map(m=>m.cwd)});group.members=group.members.filter(m=>m.repository!==repo.id);}
      else if(!matches.length)group.missing.push(repo.name);
    }
    if(group.root&&group.members.some(m=>!m.general&&parent(m.cwd)!==group.root)&&!registered.some(w=>w.id===group.id))group.root=null;
  }
  return [...groups.values()].sort((a,b)=>a.name==='main'?-1:b.name==='main'?1:a.name.localeCompare(b.name));
}
export function workspaceSelection(project,inventory,registered,selections,filters) {
  const repos=inventory?.[project?.id]?.repositories||[];
  const checkouts=checkoutWorkspaces(project,repos,registered?.[project?.id]||[]);
  const saved=selections?.[project?.id];
  let selected=checkouts.find(w=>w.id===saved);
  // A vanished path selection must never silently route writes to another checkout.
  if(!selected&&saved?.startsWith('checkout:'))selected={id:saved,name:'Unavailable worktree',members:[],missing:[],ambiguous:[],unavailable:true};
  // Branch workspaces scan every ref, so build them only for a saved branch selection.
  if(!selected&&saved)selected=featureWorkspaces(project,repos,registered?.[project?.id]||[]).find(w=>w.id===saved||saved==='main'&&w.id==='branch:main');
  selected||=checkouts[0];
  if(!selected)return null;
  const hidden=new Set(filters?.[project.id]?.hidden||[]);
  return {...selected,project:project.id,on:project.on||null,
    members:selected.members.filter(m=>!hidden.has(m.repository)),
    missing:selected.missing.filter(name=>repos.some(r=>r.name===name&&!hidden.has(r.id))),
    ambiguous:selected.ambiguous.filter(r=>!hidden.has(r.repository))};
}
export const workspaceKey=w=>JSON.stringify(w?[w.project,w.id,w.members.map(m=>[m.repository,m.cwd,m.branch])]:null);

const cleanPath=p=>(p||'').replace(/\\/g,'/').replace(/\/+$/,'');
const inside=(path,root)=>path===root||path.startsWith(root+'/');
const usable=tree=>tree.available!==false&&!tree.unavailable&&!tree.prunable&&!tree.bare;
const checkoutId=(kind,path)=>'checkout:'+JSON.stringify([kind,path]);

// Physical checkouts, not refs: branch switches/renames cannot change these IDs.
// Like Herdr's shipped Worktree dialog, the project checkout comes first and
// external/detached checkouts retain their exact paths. Coordinated repositories
// share a row only when their directory layout identifies the same workspace.
export function checkoutWorkspaces(project,repositories=[],registered=[]) {
  if(!project)return [];
  const root=cleanPath(project.root),groups=new Map();
  const primary={id:checkoutId('project',root),name:'Project checkout',root:project.root,primary:true,members:[],missing:[],ambiguous:[]};
  groups.set(primary.id,primary);
  for(const repo of repositories){
    const projectPath=cleanPath(repo.root),relative=inside(projectPath,root)?projectPath.slice(root.length).replace(/^\//,''):null;
    for(const tree of repo.worktrees||[]){
      if(!usable(tree))continue;
      const path=cleanPath(tree.path),general=path===cleanPath(repo.worktrees[0]?.path);
      let group=path===projectPath?primary:null;
      if(!group){
        const saved=registered.find(w=>w.root&&cleanPath(w.root)!==root&&inside(path,cleanPath(w.root))&&
          w.members?.some(m=>m.repository===repo.id&&cleanPath(m.cwd)===path));
        const candidate=saved?cleanPath(saved.root):relative===''?path:
          relative&&path.endsWith('/'+relative)?path.slice(0,-relative.length-1):null;
        const folder=candidate&&candidate!==root&&candidate!=='/'?candidate:null;
        const id=checkoutId(folder?'workspace':'tree',folder||path);
        if(!groups.has(id))groups.set(id,{id,name:base(folder||path),root:folder||tree.path,members:[],missing:[],ambiguous:[]});
        group=groups.get(id);
        // Explicit mappings with two checkouts of one repo stay individually usable.
        if(group.members.some(m=>m.repository===repo.id)){
          const individual=checkoutId('tree',path);
          if(!groups.has(individual))groups.set(individual,{id:individual,name:base(path),root:tree.path,members:[],missing:[],ambiguous:[]});
          group=groups.get(individual);
        }
      }
      group.members.push({repository:repo.id,name:repo.name,cwd:tree.path,branch:tree.branch||'detached',on:project.on||null,general,
        dirty:tree.dirty,statusError:tree.statusError,locked:tree.locked});
    }
  }
  for(const group of groups.values()){
    group.members.sort((a,b)=>a.name.localeCompare(b.name)||a.cwd.localeCompare(b.cwd));
    group.missing=repositories.filter(r=>!group.members.some(m=>m.repository===r.id)).map(r=>r.name);
    // A feature is named by its exact branch (feature/x), not its folder name.
    const branches=[...new Set(group.members.map(m=>m.branch))];
    if(group!==primary&&branches.length===1&&branches[0]&&branches[0]!=='detached')group.name=branches[0];
  }
  return [primary,...[...groups.values()].filter(w=>w!==primary).sort((a,b)=>a.name.localeCompare(b.name)||a.root.localeCompare(b.root))];
}
