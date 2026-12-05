// Pure Local/Remote branch-name grouping shared by mouse and keyboard navigation.
export const branchStarKey=branch=>`${branch.kind}:${branch.name}`;
const compare=(a,b)=>a<b?-1:a>b?1:0;
export function branchMenuActions(branch,starred=false) {
  const named=!branch.detached,local=named&&branch.kind==='local';
  return [
    {id:'star',label:starred?'Unstar Branch':'Star Branch',enabled:named},
    {id:'checkout',label:'Checkout',enabled:true},
    {id:'create',label:'New Branch from This Branch…',enabled:named},
    {id:'update',label:'Update',enabled:named},
    {id:'push',label:'Push',enabled:local},
    {id:'rename',label:'Rename…',enabled:local},
    {id:'delete',label:'Delete Branch…',enabled:local},
    ...(named&&branch.kind==='remote'?[{id:'delete-remote',label:'Delete Remote Branch…',enabled:true}]:[]),
  ];
}
export async function menuRows({refs,query='',toggled=new Set(),stars=new Set()},yieldFrame=async()=>{}) {
  const q=query.trim().toLowerCase(),rows=[];
  for(const [id,label,defaultOpen] of [['local','Local',true],['remote','Remote',false]]){
    const list=[];
    for(let i=0;i<refs[id].length;i++){
      const ref=refs[id][i];if(!q||ref.name.toLowerCase().includes(q))list.push(ref);
      if(i%500===499)await yieldFrame();
    }
    if(q&&!list.length)continue;
    const key=`s:${id}`,open=Boolean(q)||(toggled.has(key)?!defaultOpen:defaultOpen);
    rows.push({key,kind:'section',id,label,open});
    if(!open)continue;
    const starred=list.filter(ref=>!ref.detached&&stars.has(branchStarKey(ref))).sort((a,b)=>compare(a.name,b.name));
    const pinned=new Set(starred);
    for(const ref of starred)rows.push({key:`b:${id}:${ref.name}`,kind:'branch',depth:1,label:ref.name,ref,starred:true});
    const root={folders:new Map(),leaves:[]};
    for(let i=0;i<list.length;i++){
      if(i%500===499)await yieldFrame();
      const ref=list[i];
      if(pinned.has(ref))continue;
      const parts=ref.name.split('/');let node=root;
      for(const part of parts.slice(0,-1)){
        if(!node.folders.has(part))node.folders.set(part,{folders:new Map(),leaves:[]});
        node=node.folders.get(part);
      }
      node.leaves.push({label:parts.at(-1),ref});
    }
    const walk=async(node,path,depth)=>{
      for(const [name,child] of [...node.folders].sort(([a],[b])=>compare(a,b))){
        const full=path?`${path}/${name}`:name,key=`f:${id}:${full}`,open=Boolean(q)||!toggled.has(key);
        rows.push({key,kind:'folder',label:name,path:full,depth,open});
        if(open)await walk(child,full,depth+1);
      }
      node.leaves.sort((a,b)=>compare(a.label,b.label));
      for(let i=0;i<node.leaves.length;i++){
        const leaf=node.leaves[i];rows.push({key:`b:${id}:${leaf.ref.name}`,kind:'branch',depth,...leaf});
        if(i%500===499)await yieldFrame();
      }
    };
    await walk(root,'',1);
  }
  return rows;
}
