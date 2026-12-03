// Pure worktree routing. A branch name is not a checkout identity.
export function parseWorktrees(text) {
  const trees=[]; let tree;
  for(const item of text.split("\0")) {
    if(item.startsWith("worktree ")) {tree={path:item.slice(9),branch:"detached"};trees.push(tree);}
    else if(tree&&item.startsWith("branch ")) tree.branch=item.slice(7).replace(/^refs\/heads\//,"");
    else if(tree&&item==="bare") tree.bare=true;
    else if(tree&&item.startsWith("prunable")) tree.prunable=true;
  }
  return trees.filter(t=>!t.bare&&!t.prunable);
}
export function checkoutRoute(ref,trees,current) {
  if(ref.kind==="tag") return {action:"checkout",ref};
  const name=ref.kind==="remote"?ref.short:ref.name;
  const matches=trees.filter(t=>t.branch===name);
  if(matches.length>1) return {action:"choose",trees:matches};
  if(matches.length===1) return {action:matches[0].path===current?"current":"activate",tree:matches[0]};
  return {action:"checkout",ref};
}
export function treeRows(refs,worktrees,collapsed,query="") {
  const rows=[],q=query.trim().toLowerCase();
  const group=(key,label,items)=>{
    const matched=items.filter(i=>!q||`${i.name||i.path} ${i.branch||""}`.toLowerCase().includes(q));
    if(q&&!matched.length)return;
    const open=q||!collapsed.has(key);
    rows.push({key,kind:"group",label,depth:0,open:Boolean(open)});
    if(!open)return;
    if(key==="worktrees") {
      for(const tree of matched)rows.push({key:`wt:${tree.path}`,kind:"worktree",tree,label:tree.path.split("/").pop(),depth:1});
      return;
    }
    const root={dirs:new Map(),leaves:[]};
    for(const ref of matched){const parts=ref.name.split("/");let node=root;for(const part of parts.slice(0,-1)){if(!node.dirs.has(part))node.dirs.set(part,{dirs:new Map(),leaves:[]});node=node.dirs.get(part);}node.leaves.push({label:parts.at(-1),ref});}
    const walk=(node,path,depth)=>{
      for(const [name,sub] of [...node.dirs].sort(([a],[b])=>a.localeCompare(b))){const full=path?`${path}/${name}`:name,id=`${key}:${full}`,expanded=q||!collapsed.has(id);rows.push({key:id,kind:"group",label:name,depth,open:Boolean(expanded)});if(expanded)walk(sub,full,depth+1);}
      for(const leaf of node.leaves.sort((a,b)=>a.label.localeCompare(b.label)))rows.push({key:`ref:${key}:${leaf.ref.name}`,kind:"branch",depth,...leaf});
    };
    walk(root,"",1);
  };
  group("worktrees","Worktrees",worktrees);group("local","Local",refs.local);group("remote","Remote",refs.remote);group("tags","Tags",refs.tags);
  return rows;
}
export function parseLog(text) {
  return text.split("\n").filter(Boolean).map(line=>{
    const [hash,short,author,date,subject,...decoration]=line.split("\0");
    return {hash,short,author,date,subject,decoration:decoration.join(" ")};
  });
}
export const fullRef = ref => ref.kind==="tag"?`refs/tags/${ref.name}`:ref.kind==="remote"?`refs/remotes/${ref.name}`:`refs/heads/${ref.name}`;
