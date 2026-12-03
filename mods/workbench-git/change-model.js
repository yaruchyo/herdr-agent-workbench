// Metadata uses original line positions; display truncation never drives writes.
export function markBlocks(rows, blocks) {
  const seen=new Set();
  return rows.map(row=>{
    if(row.kind!=="line"||!(row.left?.type==="del"||row.right?.type==="add"))return row;
    const block=blocks.find(b=>(row.left?.type==="del"&&row.left.number>b.oldStart&&row.left.number<=b.oldStart+b.oldCount)||
      (row.right?.type==="add"&&row.right.number>b.newStart&&row.right.number<=b.newStart+b.newCount));
    if(!block)return row;
    const first=!seen.has(block.id);seen.add(block.id);
    return {...row,block:block.id,blockFirst:first};
  });
}

export function wordParts(text,other) {
  if(other==null||text===other)return [{text,changed:false}];
  const a=text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)||[];
  const b=other.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)||[];
  // Bounded LCS; long/minified lines still get a clear changed span.
  if(a.length*b.length>20000)return [{text,changed:true}];
  const dp=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)dp[i][j]=a[i]===b[j]?1+dp[i+1][j+1]:Math.max(dp[i+1][j],dp[i][j+1]);
  const same=new Set();let i=0,j=0;
  while(i<a.length&&j<b.length){if(a[i]===b[j]){same.add(i);i++;j++;}else if(dp[i+1][j]>=dp[i][j+1])i++;else j++;}
  const parts=[];
  a.forEach((text,i)=>{const changed=!same.has(i),last=parts.at(-1);if(last?.changed===changed)last.text+=text;else parts.push({text,changed});});
  return parts;
}
