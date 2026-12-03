// Original Herdr diff geometry. No editor/JetBrains runtime or source dependency.
export const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
export const opposite=side=>side==='L'?'R':'L';
export const sourceLines=text=>text?text.replace(/\n$/,'').split('\n'):[];
const start=(block,side)=>side==='L'?block.oldStart:block.newStart;
const count=(block,side)=>side==='L'?block.oldCount:block.newCount;

// Unchanged runs map one-to-one. Surplus lines in a change stay at the peer
// boundary; the following unchanged run resumes at its own paired boundary.
export function mapLine(blocks,side,line){
  let from=0,to=0;
  for(const block of blocks){
    const a=start(block,side),b=start(block,opposite(side)),n=count(block,side),m=count(block,opposite(side));
    if(line<=a)return to+(line-from);
    if(line<a+n)return b+Math.min(line-a,m);
    from=a+n;to=b+m;
  }
  return to+(line-from);
}

export class Projection {
  constructor(lines){this.lines=lines;this.spans=[];this.length=0;}
  add(from,to,block=null,fold=null){
    if(to<=from)return;
    const size=fold?1:to-from;
    this.spans.push({from,to,row:this.length,size,block,fold});this.length+=size;
  }
  spanAt(row){
    let low=0,high=this.spans.length;
    while(low<high){const mid=(low+high)>>>1,s=this.spans[mid];if(s.row+s.size<=row)low=mid+1;else high=mid;}
    return this.spans[low];
  }
  at(row){
    const s=this.spanAt(row);if(!s||row<0)return null;
    return s.fold?{kind:'fold',id:s.fold,from:s.from,to:s.to,count:s.to-s.from,row}:
      {kind:'line',line:s.from+row-s.row,text:this.lines[s.from+row-s.row],block:s.block,row};
  }
  rowForLine(line){
    let low=0,high=this.spans.length;
    while(low<high){const mid=(low+high)>>>1;if(this.spans[mid].to<=line)low=mid+1;else high=mid;}
    const s=this.spans[low];if(!s)return this.length+Math.max(0,line-this.lines.length);
    return s.row+(s.fold?(line-s.from)/(s.to-s.from):line-s.from);
  }
  lineForRow(row){
    const s=this.spanAt(row);if(!s)return this.lines.length+Math.max(0,row-this.length);
    return s.from+(row-s.row)*(s.fold?s.to-s.from:1);
  }
}

export function buildProjection(detail,expanded=new Set(),collapse=true){
  const lines={L:sourceLines(detail.oldText),R:sourceLines(detail.newText)};
  const sides={L:new Projection(lines.L),R:new Projection(lines.R)};
  const equal=(a,b,n)=>{
    if(n<=0)return;
    const id=`${a}:${b}:${n}`,fold=collapse&&n>9&&!expanded.has(id);
    for(const [side,from] of [['L',a],['R',b]]){
      if(fold){sides[side].add(from,from+3);sides[side].add(from+3,from+n-3,null,id);sides[side].add(from+n-3,from+n);}
      else sides[side].add(from,from+n);
    }
  };
  let a=0,b=0;
  for(const block of detail.blocks){
    equal(a,b,Math.min(block.oldStart-a,block.newStart-b));
    sides.L.add(block.oldStart,block.oldStart+block.oldCount,block);
    sides.R.add(block.newStart,block.newStart+block.newCount,block);
    a=block.oldStart+block.oldCount;b=block.newStart+block.newCount;
  }
  equal(a,b,Math.min(lines.L.length-a,lines.R.length-b));
  // Identical empty documents and EOF newline-only changes need no padding rows.
  return sides;
}

// Display cells only: selections/copy/revert always use the unmodified snapshot.
function cellWidth(char){
  const n=char.codePointAt(0);
  if(/\p{Mark}/u.test(char)||n===0x200d||n===0xfe0f)return 0;
  return n>=0x1100&&(n<=0x115f||n>=0x2e80&&n<=0xa4cf||n>=0xac00&&n<=0xd7a3||n>=0xf900&&n<=0xfaff||n>=0xfe10&&n<=0xfe6f||n>=0xff01&&n<=0xff60||n>=0x1f000)?2:1;
}
export function columns(text){
  if(!/[\t\r\u0080-\uffff]/.test(text))return text.length;
  let col=0;for(const char of text)col+=char==='\t'?4-col%4:char==='\r'?0:cellWidth(char);return col;
}
// Convert original UTF-16 span offsets into display cells in one pass. Tabs
// use the full line's column, so horizontal windowing never shifts highlights.
export function columnRanges(text,ranges){
  if(!ranges.length)return [];
  const boundaries=[...new Set(ranges.flatMap(r=>[r.start,r.end]))].sort((a,b)=>a-b),positions=new Map();
  let next=0,offset=0,column=0;
  for(const char of text){
    while(next<boundaries.length&&boundaries[next]<=offset)positions.set(boundaries[next++],column);
    column+=char==='\t'?4-column%4:char==='\r'?0:cellWidth(char);offset+=char.length;
    if(next===boundaries.length)break;
  }
  while(next<boundaries.length)positions.set(boundaries[next++],column);
  return ranges.map(r=>({...r,from:positions.get(r.start),to:positions.get(r.end)}));
}
export function clipHighlight(range,offset,width,cellWidth){
  const from=range.from*cellWidth-offset,to=range.to*cellWidth-offset;
  if(to<=0||from>=width)return null;
  return {left:Math.max(0,from),width:Math.max(0,Math.min(width,to)-Math.max(0,from))};
}
export function textWindow(text,from,width){
  from=Math.max(0,Math.floor(from));const end=from+Math.ceil(width);
  if(!/[\t\r\u0080-\uffff]/.test(text))return {text:text.slice(from,end),column:from};
  let col=0,out='',first=null;
  for(const char of text){
    const size=char==='\t'?4-col%4:char==='\r'?0:cellWidth(char);
    if(col>=end&&size)break;
    if(col+size>from||size===0&&out){
      if(first===null)first=col;
      out+=char==='\t'?' '.repeat(size):char==='\r'?'':char;
    }
    col+=size;
  }
  return {text:out,column:first??from};
}

export function thumb(offset,viewport,content,track){
  if(track<=0||content<=viewport)return {position:0,size:Math.max(0,track),travel:0,max:0};
  const size=Math.min(track,Math.max(24,track*viewport/content)),travel=track-size,max=content-viewport;
  return {position:clamp(offset,0,max)/max*travel,size,travel,max};
}

export class SplitModel {
  constructor(detail){this.detail=detail;this.expanded=new Set();this.collapse=true;this.offsets={L:{x:0,y:0},R:{x:0,y:0}};this.active='R';this.width=400;this.height=300;this.lineHeight=20;this.charWidth=7.2;this.rebuild();}
  rebuild(){
    this.projections=buildProjection(this.detail,this.expanded,this.collapse);
    this.widths={};for(const side of ['L','R'])this.widths[side]=this.projections[side].lines.reduce((max,line)=>Math.max(max,columns(line)),0);
    this.constrain();
  }
  extent(side,axis){return axis==='x'?this.widths[side]*this.charWidth+24:Math.max(1,this.projections[side].length)*this.lineHeight+this.height/3;}
  max(side,axis){return Math.max(0,this.extent(side,axis)-(axis==='x'?this.width:this.height));}
  constrain(){for(const side of ['L','R'])for(const axis of ['x','y'])this.offsets[side][axis]=clamp(this.offsets[side][axis],0,this.max(side,axis));}
  scroll(side,x,y,sync=true){
    const pos=this.offsets[side];this.active=side;
    const oldX=pos.x,oldY=pos.y;pos.x=clamp(x,0,this.max(side,'x'));pos.y=clamp(y,0,this.max(side,'y'));
    if(sync){
      const peer=opposite(side);
      if(pos.x!==oldX)this.offsets[peer].x=clamp(pos.x,0,this.max(peer,'x'));
      if(pos.y!==oldY){
        const anchor=this.height/3;
        const line=this.projections[side].lineForRow((pos.y+anchor)/this.lineHeight);
        const mapped=mapLine(this.detail.blocks,side,line);
        this.offsets[peer].y=clamp(this.projections[peer].rowForLine(mapped)*this.lineHeight-anchor,0,this.max(peer,'y'));
      }
    }
  }
  range(block,side){const p=this.projections[side],a=start(block,side),b=a+count(block,side);return {top:p.rowForLine(a)*this.lineHeight-this.offsets[side].y,bottom:p.rowForLine(b)*this.lineHeight-this.offsets[side].y};}
  showBlock(index){
    const block=this.detail.blocks[index];if(!block)return;
    for(const side of ['L','R'])this.offsets[side].y=clamp(this.projections[side].rowForLine(start(block,side))*this.lineHeight-this.height/3,0,this.max(side,'y'));
    this.blockIndex=index;
  }
  expand(id){
    const anchors=Object.fromEntries(['L','R'].map(side=>[side,this.projections[side].lineForRow(this.offsets[side].y/this.lineHeight)]));
    this.expanded.add(id);this.rebuild();
    for(const side of ['L','R'])this.offsets[side].y=clamp(this.projections[side].rowForLine(anchors[side])*this.lineHeight,0,this.max(side,'y'));
  }
}
