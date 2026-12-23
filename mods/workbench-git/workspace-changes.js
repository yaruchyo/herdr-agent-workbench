import {buildTree,flattenTree} from './tree.js';
export const READ=['--no-optional-locks','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false','-c','core.quotePath=false'];
export const changeKey=(member,path)=>JSON.stringify([member.repository,member.cwd,path]);
export function statusFiles(text,member) {
  return text.split('\0').filter(Boolean).map(entry=>{
    const x=entry[0],y=entry[1],rawPath=entry.slice(3),untracked=x==='?';
    const conflict=x==='U'||y==='U'||x==='A'&&y==='A'||x==='D'&&y==='D';
    const inIndex=!untracked&&!conflict&&x!==' ',inTree=untracked||conflict||y!==' ';
    return {path:changeKey(member,rawPath),rawPath,member,status:conflict?'U':untracked||x==='A'?'A':x==='D'||y==='D'?'D':'M',
      untracked,staged:inIndex&&!inTree?'all':inIndex?'some':'none',add:0,del:0,sig:entry};
  });
}
export async function scanMember(exec,member) {
  const git=args=>exec('git',[...READ,...args],{cwd:member.cwd,on:member.on,timeout:30000});
  const [status,branch,head,index]=await Promise.all([
    git(['status','--porcelain=v1','-z','--no-renames','--untracked-files=all']),git(['branch','--show-current']),
    git(['rev-parse','--verify','-q','HEAD']),git(['diff','--cached','--raw','-z','--no-abbrev','--no-renames'])]);
  if(status.code||branch.code||index.code)throw Error(status.stderr||branch.stderr||index.stderr);
  const actualBranch=branch.stdout.trim()||'detached';
  if(member.branch&&actualBranch!==member.branch){
    const error=Error('Checkout branch changed; refresh workspace discovery');
    error.branchChanged=true;throw error;
  }
  return {member,files:statusFiles(status.stdout,member),branch:actualBranch,head:head.code===0?head.stdout.trim():null,index:index.stdout};
}
export async function verifyMember(exec,snapshot,checkIndex=false) {
  const current=await scanMember(exec,snapshot.member);
  if(current.branch!==snapshot.branch||current.head!==snapshot.head)throw Error(snapshot.member.name+': HEAD/branch changed; refresh before writing');
  if(checkIndex&&current.index!==snapshot.index)throw Error(snapshot.member.name+': staging changed; review and retry');
  return current;
}
export function normalizeGrouping(value) {
  return {directory:value?.directory!==false,repository:value?.repository!==false,status:value?.status!==false};
}

// Display paths are independent of the repository/checkout identity used by actions.
function displayPath(file,root) {
  const cwd=file.member.cwd.replace(/\\/g,'/').replace(/\/+$/,''),base=root.replace(/\\/g,'/').replace(/\/+$/,'');
  const prefix=base&&cwd===base?'':base&&cwd.startsWith(base+'/')?cwd.slice(base.length+1):file.member.name;
  return prefix?prefix+'/'+file.rawPath:file.rawPath;
}

function changeTree(files,pathOf,scope,grouping,root) {
  const tree=buildTree(files.map(file=>({path:pathOf(file),staged:file.staged,original:file})));
  const remap=node=>{
    node.path=scope+'/'+node.path;
    node.files=node.files.map(entry=>{
      const file=entry.original,folder=file.rawPath.slice(0,Math.max(0,file.rawPath.lastIndexOf('/')));
      const secondary=grouping.repository?(grouping.directory?'':folder):
        grouping.directory?file.member.name:[file.member.name,folder].filter(Boolean).join('/');
      return {...file,name:entry.name,secondary,displayPath:displayPath(file,root)};
    });
    node.dirs.forEach(remap);
    node.paths=[...node.dirs.flatMap(dir=>dir.paths),...node.files.map(file=>file.path)];
  };
  remap(tree);
  return tree;
}

export function groupedChanges(files,collapsed,query='',options,root='') {
  const rows=[],q=query.trim().toLowerCase(),order=[],grouping=normalizeGrouping(options);
  const mode=`grouping:${Number(grouping.repository)}:${Number(grouping.directory)}`;
  const sections=grouping.status?[['tracked','Changes'],['unversioned','Unversioned Files']]:[['all','']];
  for(const [group,title] of sections){
    const filtered=files.filter(f=>(!grouping.status||(group==='unversioned')===f.untracked)&&(!q||`${f.member.name}/${f.rawPath}`.toLowerCase().includes(q)));
    if(!filtered.length)continue;
    let groupRoot;
    if(grouping.repository){
      const roots=new Map();for(const file of filtered){const key=JSON.stringify([file.member.repository,file.member.cwd]);if(!roots.has(key))roots.set(key,[]);roots.get(key).push(file);}
      const dirs=[...roots].sort((a,b)=>a[1][0].member.name.localeCompare(b[1][0].member.name)||a[0].localeCompare(b[0])).map(([key,own])=>{
        const tree=changeTree(own,file=>grouping.directory?file.rawPath:file.rawPath.split('/').pop(),mode+':'+key,grouping,root);
        tree.name=own[0].member.name;tree.repository=true;tree.repositoryId=own[0].member.repository;tree.cwd=own[0].member.cwd;return tree;
      });
      groupRoot={dirs,files:[],paths:dirs.flatMap(dir=>dir.paths),staged:stageState(filtered)};
    }else{
      groupRoot=changeTree(filtered,file=>grouping.directory?displayPath(file,root):file.rawPath.split('/').pop(),mode,grouping,root);
    }
    groupRoot.name=title;groupRoot.path='';
    const c=new Set([...collapsed].filter(key=>key.startsWith(group+':')).map(key=>key.slice(group.length+1)));
    // Combined mode has no status heading to expand or collapse.
    if(!grouping.status)c.delete('');
    order.push(...flattenTree(groupRoot,new Set()).filter(row=>row.kind==='file').map(row=>row.file.path));
    for(const row of flattenTree(groupRoot,c)){
      if(!grouping.status&&row.root)continue;
      row.key=group+':'+row.key;row.group=group;if(row.root)row.label=title;
      if(!grouping.status)row.depth--;
      rows.push(row);
    }
  }
  return {rows,order};
}
function stageState(files){return files.every(f=>f.staged==='all')?'all':files.every(f=>f.staged==='none')?'none':'some';}

// Ordinary Commit and Push delegates destination/refspec policy to Git. An
// explicit configured remote changes only the remote, never the upstream/refspec.
export async function pushMember(exec,member,remote=null) {
  const options={cwd:member.cwd,on:member.on,timeout:120000};
  if(remote!==null){
    const configured=await exec('git',['remote'],options);
    if(configured.code||!configured.stdout.trim().split('\n').includes(remote))throw Error('Remote changed; choose the push destination again.');
  }
  const branch=await exec('git',['branch','--show-current'],options);
  if(branch.code||branch.stdout.trim()!==member.branch)throw Error('Checkout branch changed; review before pushing.');
  return exec('env',['GIT_TERMINAL_PROMPT=0','git','push',...(remote===null?[]:['--',remote])],options);
}

export async function commitWorkspace(exec,snapshots,message,push=null) {
  const results=[];
  // Preflight every target before the first write. No fallback to another root.
  for(const snapshot of snapshots){
    if(snapshot.branch==='detached')throw Error(snapshot.member.name+': detached checkout; create a named feature workspace before committing');
    await verifyMember(exec,snapshot,true);
  }
  for(const snapshot of snapshots){
    const target=snapshot.member;
    try{
      await verifyMember(exec,snapshot,true);
      const result=await exec('git',['commit','-m',message],{cwd:target.cwd,on:target.on,timeout:120000});
      if(result.code)throw Error(result.stderr||result.stdout);
      results.push({name:target.name,cwd:target.cwd,ok:true,message:result.stdout.split('\n')[0]});
      if(push){
        try {
          const sent=await push(target);
          if(sent.code)results[results.length-1].pushError=sent.stderr||sent.stdout||'Push failed';
        }catch(error){results[results.length-1].pushError=String(error.message||error);}
      }
    }catch(error){results.push({name:target.name,cwd:target.cwd,ok:false,message:String(error.message||error)});break;}
  }
  return results;
}
