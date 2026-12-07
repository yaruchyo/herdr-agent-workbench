// GENERATED from ui/workspaces.js; run scripts/sync-workbench-ui.py after changes.
import {shared,setShared,run} from 'herdr';
import {featureWorkspaces,checkoutWorkspaces,workspaceSelection,workspaceKey} from './workspace-model.js';
const get=k=>shared('agent-workbench.'+k);
export const workspaceProject=()=> {const id=get('project');return (get('projects')||[]).find(p=>p.id===id);};
export const allWorkspaces=()=>featureWorkspaces(workspaceProject(),get('repositories')?.[get('project')]?.repositories||[],get('feature-workspaces')?.[get('project')]||[]);
export const allCheckoutWorkspaces=()=>checkoutWorkspaces(workspaceProject(),get('repositories')?.[get('project')]?.repositories||[],get('feature-workspaces')?.[get('project')]||[]);
export const activeWorkspace=()=>workspaceSelection(workspaceProject(),get('repositories'),get('feature-workspaces'),get('workspace-selections'),get('git-filters'));
export const activeWorkspaceKey=()=>workspaceKey(activeWorkspace());
export function selectWorkspace(id,project=workspaceProject()) {
  if(get('git-busy')||!project)return false;
  const repos=get('repositories')?.[project.id]?.repositories||[],registered=get('feature-workspaces')?.[project.id]||[];
  if(![...checkoutWorkspaces(project,repos,registered),...featureWorkspaces(project,repos,registered)].some(w=>w.id===id))return false;
  // Review selection only: new terminals keep starting in the opened project.
  setShared('agent-workbench.workspace-selections',{...(get('workspace-selections')||{}),[project.id]:id});
  // Running services of the selected repositories follow it. Capture the whole
  // set now (repository filters only hide rows); the rail acts on it later.
  const full=workspaceSelection(project,get('repositories'),get('feature-workspaces'),get('workspace-selections'),{});
  const requests=get('preview-requests')||{};
  setShared('agent-workbench.preview-requests',{...requests,[project.id]:{root:project.root,on:project.on||null,
    at:Math.max(Date.now(),(requests[project.id]?.at||0)+1),workspace:{name:full?.name||'',members:(full?.unavailable?[]:full?.members||[]).map(m=>[m.repository,m.cwd])}}});
  run('workbench-agents.follow-worktree',{});
  return true;
}

// `herdr-run switch BRANCH` changed the servers: select the same feature here so
// Project and Commit follow. `main`/`master`/`primary` select the project checkout.
export function selectBranch(root,branch,removed=[]) {
  const clean=p=>(p||'').replace(/\/+$/,'');
  const project=(get('projects')||[]).find(p=>clean(p.root)===clean(root));
  if(!project)return false;
  // After `worktree remove`, only a selection that used a removed checkout falls back.
  if(removed.length){
    const current=workspaceSelection(project,get('repositories'),get('feature-workspaces'),get('workspace-selections'),{});
    if(current&&!current.unavailable&&!current.members.some(m=>removed.includes(clean(m.cwd))))return true;
  }
  const rows=checkoutWorkspaces(project,get('repositories')?.[project.id]?.repositories||[],get('feature-workspaces')?.[project.id]||[]);
  const row=['main','master','primary'].includes(branch)?rows[0]:rows.find(r=>!r.primary&&r.name===branch)||
    rows.find(r=>!r.primary&&r.members.some(m=>m.branch===branch));
  return row?selectWorkspace(row.id,project):false;
}

// The Project tree stays rooted at the opened project. `mounts` map each
// repository's normal folder to the checkout selected for it (longest wins), so
// a feature's repositories show its files while the others stay on primary.
// Repository filters only hide Commit rows; they never redirect the tree.
export function workspaceLocation() {
  const project=workspaceProject(),inventory=get('repositories'),selections=get('workspace-selections');
  if(!project||!inventory?.[project.id]&&!selections?.[project.id])return null;
  const selected=workspaceSelection(project,inventory,get('feature-workspaces'),selections,{});
  if(!selected)return null;
  const repositories=inventory?.[project.id]?.repositories||[];
  const mounts=repositories.map(repo=>({logical:repo.root,physical:selected.members.find(m=>m.repository===repo.id)?.cwd||repo.root}));
  return {cwd:selected.unavailable?null:project.root,on:project.on||null,project:project.id,name:selected.name,
    workspace:selected.primary?null:selected.id,mounts:mounts.filter(m=>m.physical!==m.logical).length?mounts:[]};
}
export function registerWorkspace(project,workspace) {
  const saved=get('feature-workspaces')||{};
  const prior=(saved[project.id]||[]).find(w=>w.id===workspace.id);
  const members=[...(prior?.members||[]).filter(m=>!workspace.members.some(n=>n.repository===m.repository)),...workspace.members];
  workspace={...workspace,members};
  setShared('agent-workbench.feature-workspaces',{...saved,[project.id]:[...(saved[project.id]||[]).filter(w=>w.id!==workspace.id),workspace]});
  const inventory=get('repositories')||{},scan=inventory[project.id];
  if(scan)setShared('agent-workbench.repositories',{...inventory,[project.id]:{...scan,repositories:scan.repositories.map(repo=>{
    const member=workspace.members.find(m=>m.repository===repo.id);
    if(!member)return repo;
    const known=repo.worktrees.some(w=>w.path===member.cwd);
    return {...repo,worktrees:known?repo.worktrees.map(w=>w.path===member.cwd?{...w,branch:member.branch}:w):[...repo.worktrees,{path:member.cwd,branch:member.branch}]};
  })}});
  run('workbench-nav.refresh-repositories',{});
}

export function renameWorkspaceBranches(project,oldName,newName,results) {
  const ids=new Set(results.filter(r=>r.ok).map(r=>r.repository));if(!ids.size)return;
  const oldId='branch:'+oldName,newId='branch:'+newName,all=get('feature-workspaces')||{},saved=all[project.id]||[];
  const previous=saved.find(w=>w.id===oldId),destination=saved.find(w=>w.id===newId);
  if(previous){
    const moved=previous.members.filter(m=>ids.has(m.repository)).map(m=>({...m,branch:newName})),remaining=previous.members.filter(m=>!ids.has(m.repository));
    const next=saved.filter(w=>w.id!==oldId&&w.id!==newId);
    if(remaining.length)next.push({...previous,members:remaining});
    if(moved.length)next.push({...previous,...destination,id:newId,name:newName,
      members:[...(destination?.members||[]).filter(m=>!ids.has(m.repository)),...moved]});
    else if(destination)next.push(destination);
    setShared('agent-workbench.feature-workspaces',{...all,[project.id]:next});
  }
  const inventory=get('repositories')||{},scan=inventory[project.id];
  if(scan)setShared('agent-workbench.repositories',{...inventory,[project.id]:{...scan,repositories:scan.repositories.map(repo=>!ids.has(repo.id)?repo:{...repo,
    refs:(repo.refs||[]).map(r=>r.kind==='local'&&r.name===oldName?{...r,name:newName,full:'refs/heads/'+newName}:r),
    worktrees:repo.worktrees.map(w=>w.branch===oldName?{...w,branch:newName}:w)})}});
  const selections=get('workspace-selections')||{};
  if(selections[project.id]===oldId||selections[project.id]==='main'&&oldName==='main')
    setShared('agent-workbench.workspace-selections',{...selections,[project.id]:newId});
  const stars=get('branch-stars')||{},savedStars=Array.isArray(stars[project.id])?stars[project.id]:[];
  if(savedStars.includes('local:'+oldName)){
    const remains=get('repositories')?.[project.id]?.repositories.some(r=>r.refs?.some(ref=>ref.kind==='local'&&ref.name===oldName));
    setShared('agent-workbench.branch-stars',{...stars,[project.id]:[...new Set([...savedStars.filter(s=>remains||s!=='local:'+oldName),'local:'+newName])]});
  }
}

export function deleteWorkspaceBranches(project,name,results){
  const ids=new Set(results.filter(r=>r.ok).map(r=>r.repository));if(!ids.size)return;
  const inventory=get('repositories')||{},scan=inventory[project.id];
  if(scan)setShared('agent-workbench.repositories',{...inventory,[project.id]:{...scan,repositories:scan.repositories.map(repo=>!ids.has(repo.id)?repo:{...repo,
    refs:(repo.refs||[]).filter(r=>r.kind!=='local'||r.name!==name)})}});
  const all=get('feature-workspaces')||{};
  setShared('agent-workbench.feature-workspaces',{...all,[project.id]:(all[project.id]||[]).map(w=>w.id!=='branch:'+name?w:
    {...w,members:w.members.filter(m=>!ids.has(m.repository))}).filter(w=>w.id!=='branch:'+name||w.members.length)});
  const remains=get('repositories')?.[project.id]?.repositories.some(r=>r.refs?.some(ref=>ref.kind==='local'&&ref.name===name));
  if(!remains){
    const stars=get('branch-stars')||{},saved=Array.isArray(stars[project.id])?stars[project.id]:[];
    if(saved.includes('local:'+name))setShared('agent-workbench.branch-stars',{...stars,[project.id]:saved.filter(s=>s!=='local:'+name)});
    const selections=get('workspace-selections')||{};
    if(selections[project.id]==='branch:'+name||selections[project.id]==='main'&&name==='main'){
      const primary=checkoutWorkspaces(project,get('repositories')?.[project.id]?.repositories||[])[0];
      setShared('agent-workbench.workspace-selections',{...selections,[project.id]:primary.id});
      setShared('agent-workbench.workspace-launch-roots',{...(get('workspace-launch-roots')||{}),[project.id]:{cwd:project.root,on:project.on||null}});
    }
  }
}

export function removeWorkspaceCheckouts(project,results){
  const removed=results.filter(r=>r.ok);if(!removed.length)return;
  const matches=m=>removed.some(r=>r.repository===m.repository&&r.cwd===m.cwd);
  const before=workspaceSelection(project,get('repositories'),get('feature-workspaces'),get('workspace-selections'),{});
  const inventory=get('repositories')||{},scan=inventory[project.id];
  if(scan)setShared('agent-workbench.repositories',{...inventory,[project.id]:{...scan,repositories:scan.repositories.map(repo=>({...repo,
    worktrees:repo.worktrees.filter(w=>!matches({repository:repo.id,cwd:w.path}))}))}});
  const registered=get('feature-workspaces')||{};
  setShared('agent-workbench.feature-workspaces',{...registered,[project.id]:(registered[project.id]||[])
    .map(w=>({...w,members:w.members.filter(m=>!matches(m))})).filter(w=>w.members.length)});
  if(before?.members.some(matches)){
    const primary=checkoutWorkspaces(project,get('repositories')?.[project.id]?.repositories||[])[0];
    setShared('agent-workbench.workspace-selections',{...(get('workspace-selections')||{}),[project.id]:primary.id});
    setShared('agent-workbench.workspace-launch-roots',{...(get('workspace-launch-roots')||{}),[project.id]:{cwd:project.root,on:project.on||null}});
  }
}
