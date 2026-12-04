// Branch presentation reuses the existing ref-tree helpers. Commit identities
// are repository/OID; worktree paths annotate references rather than duplicate DAGs.
export const commitId=(repo,hash)=>JSON.stringify([repo,hash]);
export function joinHistories(scans) {
  const streams=scans.map(scan=>{
    const refs=new Map(),worktrees=new Map();
    for(const ref of scan.refs){if(!refs.has(ref.hash))refs.set(ref.hash,[]);refs.get(ref.hash).push(ref);}
    for(const tree of scan.worktrees){if(!worktrees.has(tree.head))worktrees.set(tree.head,[]);worktrees.get(tree.head).push(tree);}
    return {scan,index:0,refs,worktrees};
  }),rows=[];
  while(streams.some(s=>s.index<s.scan.commits.length)){
    const stream=streams.filter(s=>s.index<s.scan.commits.length).sort((a,b)=>b.scan.commits[b.index].timestamp-a.scan.commits[a.index].timestamp||a.scan.repository.id.localeCompare(b.scan.repository.id))[0];
    const commit=stream.scan.commits[stream.index++],repo=stream.scan.repository;
    rows.push({...commit,key:commitId(repo.id,commit.hash),repository:repo,
      refs:stream.refs.get(commit.hash)||[],worktrees:stream.worktrees.get(commit.hash)||[]});
  }
  return rows;
}
export function branchGroups(scans) {
  const groups=new Map();
  for(const scan of scans)for(const ref of scan.refs.filter(r=>r.kind!=='tag')){
    const key=ref.kind+':'+ref.name;
    if(!groups.has(key))groups.set(key,{...ref,key,members:[]});
    groups.get(key).members.push({repository:scan.repository,ref,worktrees:scan.worktrees.filter(w=>w.branch===ref.name)});
  }
  // Detached working copies remain accessible in Local, never a Worktrees section.
  for(const scan of scans)for(const tree of scan.worktrees.filter(w=>w.branch==='detached'&&w.available)){
    const pieces=tree.path.split('/'),folder=pieces.slice(0,-1).join('/');
    const conventional=pieces.at(-1)===scan.repository.root.split('/').at(-1);
    const key='detached:'+(conventional?folder:tree.path);
    if(!groups.has(key))groups.set(key,{key,name:`${(conventional?folder:tree.path).split('/').at(-1)} (detached)`,kind:'local',detached:true,members:[]});
    groups.get(key).members.push({repository:scan.repository,ref:{hash:tree.head},worktrees:[tree]});
  }
  return [...groups.values()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
export function graphRequest(scans,rows) {
  // IDs are local to this request. Preserve distinct unloaded parents while
  // avoiding repeated repository paths in the process argument and response.
  const ids=new Map(rows.map((c,i)=>[c.key,String(i)])),heads=new Set();
  for(const scan of scans)for(const hash of [...scan.refs.map(r=>r.hash),...scan.worktrees.map(w=>w.head)]){
    const id=ids.get(commitId(scan.repository.id,hash));if(id!==undefined)heads.add(id);
  }
  const commits=rows.map((c,i)=>({id:String(i),parents:c.parents.map(hash=>{
    const key=commitId(c.repository.id,hash);
    if(!ids.has(key))ids.set(key,String(ids.size));
    return ids.get(key);
  }),timestamp:c.timestamp}));
  return {commits,heads:[...heads]};
}
