// Branch presentation reuses the existing ref-tree helpers. Commit identities
// are repository/OID; worktree paths annotate references rather than duplicate DAGs.
export const commitId=(repo,hash)=>JSON.stringify([repo,hash]);
export function joinHistories(scans) {
  const streams=scans.map(scan=>({scan,index:0})),rows=[];
  while(streams.some(s=>s.index<s.scan.commits.length)){
    const stream=streams.filter(s=>s.index<s.scan.commits.length).sort((a,b)=>b.scan.commits[b.index].timestamp-a.scan.commits[a.index].timestamp||a.scan.repository.id.localeCompare(b.scan.repository.id))[0];
    const commit=stream.scan.commits[stream.index++],repo=stream.scan.repository;
    rows.push({...commit,key:commitId(repo.id,commit.hash),repository:repo,
      refs:stream.scan.refs.filter(r=>r.hash===commit.hash),worktrees:stream.scan.worktrees.filter(w=>w.head===commit.hash)});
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
  return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
export function graphRequest(scans,rows) {
  const heads=scans.flatMap(s=>[...s.refs.map(r=>commitId(s.repository.id,r.hash)),...s.worktrees.filter(w=>w.head&& !/^0+$/.test(w.head)).map(w=>commitId(s.repository.id,w.head))]);
  return {commits:rows.map(c=>({id:c.key,parents:c.parents.map(p=>commitId(c.repository.id,p)),timestamp:c.timestamp})),heads:[...new Set(heads)]};
}
