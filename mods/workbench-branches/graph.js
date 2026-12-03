// Lanes track pending parent hashes, not branch labels. The input must use
// --topo-order so every child appears before its parents, including octopus
// merges. Boundary parents remain as continuations when the log is paginated.
export function buildGraph(commits) {
  let lanes=[],nextColor=0;
  let width=1;
  const rows=commits.map(commit=>{
    const top=lanes.slice();
    let column=lanes.findIndex(l=>l.hash===commit.hash);
    if(column<0){column=lanes.length;lanes.push({hash:commit.hash,color:nextColor++});}
    const node=lanes[column],before=lanes.slice();
    const parents=[...new Set(commit.parents||[])];
    const next=lanes.filter(l=>l.hash!==commit.hash);
    parents.forEach((hash,i)=>{
      if(!next.some(l=>l.hash===hash))next.splice(Math.min(column+i,next.length),0,{hash,color:i===0?node.color:nextColor++});
    });
    const edges=[];
    top.forEach((lane,i)=>{
      if(lane.hash===commit.hash)edges.push({from:i,to:column,start:0,end:0.5,color:lane.color});
      else edges.push({from:i,to:next.findIndex(l=>l.hash===lane.hash),start:0,end:1,color:lane.color});
    });
    parents.forEach(hash=>{
      const target=next.findIndex(l=>l.hash===hash);
      edges.push({from:column,to:target,start:0.5,end:1,color:next[target].color});
    });
    width=Math.max(width,before.length,next.length);
    lanes=next;
    return {...commit,graph:{column,color:node.color,edges,top:top.map(l=>l.hash),bottom:next.map(l=>l.hash)}};
  });
  return {rows,columns:width};
}

export function parseGraphLog(text) {
  return text.split("\n").filter(Boolean).map(line=>{
    const [hash,parentText,short,author,date,subject,decoration=""]=line.split("\0");
    return {hash,parents:parentText?parentText.split(" "):[],short,author,date,subject,decoration,
      refs:decoration?decoration.split(", "):[]};
  });
}
