import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {SplitView}=await import('../mods/workbench-git/split-view.js');
const {EditorState}=await import('gpui-base');
const {offsetAt,editBlocks}=await import('../mods/workbench-git/split-editor.js');

test('typing shifts later changes without moving their original anchors',()=>{
  const detail={oldText:'a\nb\nc\nd\ne\n',newText:'a\nb\nc\nd\nE\n',blocks:[{id:'0',oldStart:4,newStart:4,oldCount:1,newCount:1}]};
  const blocks=editBlocks(detail,'a\nb\nextra\nc\nd\nE\n');
  assert.deepEqual(blocks.map(b=>[b.oldStart,b.oldCount,b.newStart,b.newCount]),[[2,0,2,1],[4,1,5,1]]);
  assert.deepEqual(editBlocks(detail,detail.oldText),[]);
  assert.equal(offsetAt('\t😀界',6),3);
  assert.equal(offsetAt('line\r',12),4);
});

test('right-side click, EOF selection, draft preview and save across checkout switch',async()=>{
  const writes=[],tasks=[],events={};
  globalThis.testHerdr={state:new Map(),settings:{zoom:1},window:{active:true},writeTextFile:async(...args)=>writes.push(args)};
  const cancel=()=>{},cx={timer:{every:()=>({cancel}),after:()=>({cancel})},notify(){},stop_propagation(){},spawn:fn=>tasks.push(fn(cx))};
  const detail={editable:true,token:'snap',oldText:'a\n',newText:'b\n',blocks:[{id:'0',oldStart:0,newStart:0,oldCount:1,newCount:1}]};
  const host={layout:'split',root:'/one',selected:'key',byPath:new Map([['key',{member:{cwd:'/one'},rawPath:'a.txt'}]]),details:new Map([['key',detail]]),refresh(){},shown:()=>true};
  let range,text;
  EditorState.new=opts=>{text=opts.value;return {on:(key,fn)=>events[key]=fn,value:()=>text,focus(){},blur(){},release(){},set_selected_range:r=>range=r,selected_range:()=>range};};
  const v=new SplitView(host);v.sync();
  assert.equal(v.editor.available({...detail,stagedView:true}),false);
  const click={position:{x:400,y:25},local_position:{x:56,y:5}};
  v.startSelection('R',{line:1,row:1},click,cx);v.release(click,cx);
  assert.deepEqual(range,{start:2,end:2});
  text+='next';range={start:6,end:6};events.change({},cx);
  assert.equal(v.detail().newText,'b\nnext');assert.equal(writes.length,0);
  v.editor.leave(cx);host.root='/two';await Promise.all(tasks);
  assert.deepEqual(writes,[['/one/a.txt','b\nnext','b\n']]);
});
