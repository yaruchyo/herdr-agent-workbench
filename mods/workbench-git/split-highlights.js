// Original visual comparison only. UTF-16 ranges always refer to the original
// snapshot strings; no display expansion or painting is used for Git writes.
export const blockKind=block=>!block.oldCount?'inserted':!block.newCount?'deleted':'modified';
const tokens=text=>[...text.matchAll(/\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu)].map(m=>({text:m[0],start:m.index,end:m.index+m[0].length}));
const kindOf=(a,b)=>a&&b?'modified':a?'deleted':'inserted';

export function inlineChanges(left,right){
  const a=tokens(left),b=tokens(right),out={L:[],R:[]};
  let first=0,ae=a.length,be=b.length;
  while(first<ae&&first<be&&a[first].text===b[first].text)first++;
  while(ae>first&&be>first&&a[ae-1].text===b[be-1].text){ae--;be--;}
  const emit=(i,j,k,l)=>{
    if(i===j&&k===l)return;
    const kind=kindOf(j>i,l>k);
    if(j>i)out.L.push({start:a[i].start,end:a[j-1].end,kind});
    if(l>k)out.R.push({start:b[k].start,end:b[l-1].end,kind});
  };
  const n=ae-first,m=be-first;
  // Prefix/suffix tokens make even a very long line with a small edit cheap.
  // Bound quadratic work for wholesale/minified replacements.
  if(!n||!m||n*m>65536){emit(first,ae,first,be);return out;}
  const dp=Array.from({length:n+1},()=>new Uint32Array(m+1));
  // Weight tokens by length, so a matching identifier anchors before punctuation.
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)dp[i][j]=a[first+i].text===b[first+j].text?
    Math.min(32,a[first+i].text.length)+dp[i+1][j+1]:Math.max(dp[i+1][j],dp[i][j+1]);
  let i=0,j=0,ai=0,bj=0;
  while(i<n&&j<m){
    if(a[first+i].text===b[first+j].text){emit(first+ai,first+i,first+bj,first+j);ai=++i;bj=++j;}
    else if(dp[i+1][j]>=dp[i][j+1])i++;else j++;
  }
  emit(first+ai,ae,first+bj,be);
  return out;
}

function signature(text){
  const sample=text.length>512?text.slice(0,256)+text.slice(-256):text;
  const words=sample.match(/[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu)||[];
  return new Set(words.slice(0,96));
}
function similarity(a,b,sa,sb){
  if(a===b)return 1;
  if(!sa.size||!sb.size)return 0;
  let common=0;for(const token of sa)if(sb.has(token))common++;
  const overlap=2*common/(sa.size+sb.size);
  // Token overlap is balanced by length; a tiny line cannot match a large one
  // just because both contain parentheses.
  return overlap*(0.5+0.5*Math.min(a.length,b.length)/Math.max(1,a.length,b.length));
}

// Unique exact lines provide monotonic anchors, avoiding index-pairing after an
// insertion. Small runs between anchors use weighted sequence alignment.
export function pairLines(left,right){
  const pairs=[],aSig=left.map(signature),bSig=right.map(signature);
  const aPos=new Map(),bPos=new Map();
  left.forEach((s,i)=>aPos.set(s,aPos.has(s)?-1:i));right.forEach((s,i)=>bPos.set(s,bPos.has(s)?-1:i));
  const candidates=[];
  left.forEach((s,i)=>{const j=bPos.get(s);if(aPos.get(s)===i&&j>=0)candidates.push([i,j]);});
  const tails=[],indices=[],previous=new Int32Array(candidates.length).fill(-1);
  candidates.forEach((pair,index)=>{
    let lo=0,hi=tails.length;while(lo<hi){const mid=(lo+hi)>>>1;if(tails[mid]<pair[1])lo=mid+1;else hi=mid;}
    if(lo)previous[index]=indices[lo-1];tails[lo]=pair[1];indices[lo]=index;
  });
  const anchors=[];let at=indices.at(-1);while(at!=null&&at>=0){anchors.push(candidates[at]);at=previous[at];}anchors.reverse();
  const align=(a0,a1,b0,b1)=>{
    const n=a1-a0,m=b1-b0;
    if(!n||!m){for(let i=a0;i<a1;i++)pairs.push([i,null]);for(let j=b0;j<b1;j++)pairs.push([null,j]);return;}
    const score=(i,j)=>similarity(left[i],right[j],aSig[i],bSig[j]);
    if(n*m>12000){
      // Bounded look-ahead for very large changed blocks. Prefer an unmatched
      // line over pretending unrelated code is a word-level replacement.
      let j=b0;
      for(let i=a0;i<a1;i++){
        let best=-1,value=0.45;
        for(let k=j;k<Math.min(b1,j+12);k++){const s=score(i,k);if(s>value){value=s;best=k;}}
        if(best<0)pairs.push([i,null]);else{while(j<best)pairs.push([null,j++]);pairs.push([i,j++]);}
      }
      while(j<b1)pairs.push([null,j++]);return;
    }
    const dp=Array.from({length:n+1},()=>new Float64Array(m+1)),op=Array.from({length:n},()=>new Uint8Array(m));
    for(let i=n;i>=0;i--)for(let j=m;j>=0;j--){
      if(i===n){dp[i][j]=(m-j)*0.7;continue;}if(j===m){dp[i][j]=(n-i)*0.7;continue;}
      const s=score(a0+i,b0+j),paired=s>=0.22?dp[i+1][j+1]+(s===1?0:1.15-s):Infinity;
      const del=dp[i+1][j]+0.7,add=dp[i][j+1]+0.7;
      if(paired<=del&&paired<=add){dp[i][j]=paired;op[i][j]=0;}
      else if(del<=add){dp[i][j]=del;op[i][j]=1;}else{dp[i][j]=add;op[i][j]=2;}
    }
    let i=0,j=0;while(i<n||j<m){
      if(i===n)pairs.push([null,b0+j++]);else if(j===m)pairs.push([a0+i++,null]);
      else if(op[i][j]===0)pairs.push([a0+i++,b0+j++]);else if(op[i][j]===1)pairs.push([a0+i++,null]);else pairs.push([null,b0+j++]);
    }
  };
  let ai=0,bj=0;
  for(const [a,b] of anchors){align(ai,a,bj,b);pairs.push([a,b]);ai=a+1;bj=b+1;}
  align(ai,left.length,bj,right.length);return pairs;
}

export class DiffHighlights {
  constructor(detail,lines){this.detail=detail;this.lines=lines;this.blocks=new Map();}
  line(side,line,block){
    if(!block)return null;
    if(!this.blocks.has(block.id)){
      const own={L:new Map(),R:new Map()},kind=blockKind(block);
      const left=this.lines.L.slice(block.oldStart,block.oldStart+block.oldCount),right=this.lines.R.slice(block.newStart,block.newStart+block.newCount);
      if(kind!=='modified'){
        for(const [s,all,from] of [['L',left,block.oldStart],['R',right,block.newStart]])all.forEach((text,i)=>own[s].set(from+i,{kind,spans:[]}));
      }else for(const [i,j] of pairLines(left,right)){
        if(i===null)own.R.set(block.newStart+j,{kind:'inserted',spans:[]});
        else if(j===null)own.L.set(block.oldStart+i,{kind:'deleted',spans:[]});
        else{
          const spans=inlineChanges(left[i],right[j]);
          own.L.set(block.oldStart+i,{kind:left[i]===right[j]?'equal':'modified',spans:spans.L});
          own.R.set(block.newStart+j,{kind:left[i]===right[j]?'equal':'modified',spans:spans.R});
        }
      }
      this.blocks.set(block.id,own);
    }
    return this.blocks.get(block.id)[side].get(line)||null;
  }
}

// The connector's middle cross-section gives a stable visual center. Clip that
// section to the viewport before centering, rather than clamping the block tops.
export function connectorLayout(left,right,height){
  const top=(left.top+right.top)/2,bottom=(left.bottom+right.bottom)/2;
  if(height<=0||bottom<0||top>height)return null;
  const visibleTop=Math.max(0,top),visibleBottom=Math.min(height,bottom);
  const hit=Math.min(height,24,Math.max(12,visibleBottom-visibleTop));
  return {top:Math.max(0,Math.min(height-hit,(visibleTop+visibleBottom-hit)/2)),height:hit,center:(visibleTop+visibleBottom)/2};
}
