// Deferred virtual-list rendering must not register handlers; herdr-app check
// validates the initial description only, so exercise that second phase here.
import { registerHooks } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

let deferred=false;
const renders=[],clicks=[],labels=[],ids=[],presses=[],tips=[];
globalThis.historyViewFixture={
  element:()=>new Proxy({}, {get:(_target,name)=>(...args)=>{
    if(deferred && String(name).startsWith('on_'))throw Error('Handler inside deferred render');
    if(name==='when'){if(args[0])args[1](globalThis.historyViewFixture.element());}
    if(name==='on_item_click')clicks.push(args[0]);
    if(name==='on_mouse_down'&&args[0]==='left')presses.push(args[1]);
    if(name==='tooltip')tips.push(args[0]);
    if(name==='id')ids.push(args[0]);
    if(name==='child'&&typeof args[0]==='string')labels.push(args[0]);
    return globalThis.historyViewFixture.element();
  }}),
  list:(id,count,size,key,render)=>{renders.push({count,key,render});return globalThis.historyViewFixture.element();},
};
const ui=`const f=globalThis.historyViewFixture;export const div=f.element,svg=f.element,Background={},PathBuilder={},h_flex=f.element,v_flex=f.element,Input={new:f.element},
v_virtual_list=f.list,Scrollbar={vertical:f.element};`;
registerHooks({resolve(specifier,context,next){
  return ['gpui-kit','gpui-base'].includes(specifier)?{url:'data:text/javascript,'+encodeURIComponent(ui),shortCircuit:true}:next(specifier,context);
}});
const {historyView}=await import('../mods/workbench-agents/history-view.js');

test('deferred rows render and list clicks retain the actual message identity',()=>{
  const selected=[];
  const rows=[{id:'one',created:1,detail:'First prompt',preview:'First prompt'},{id:'two',created:2,detail:'Second',preview:'Second'}];
  historyView({state:{target:{registration:'x',title:'Duplicated chat title'},connection:{navigation:true,title:'Duplicated chat title'},rows},scroll:{},more(){},navigate:id=>selected.push(id)},{});
  assert(labels.includes('Your messages'));assert(!labels.includes('Duplicated chat title'));
  assert(!ids.includes('history-refresh'));
  deferred=true;
  assert.doesNotThrow(()=>renders[0].render({start:0,end:2}));
  deferred=false;
  clicks[0]('two',{});assert.deepEqual(selected,['two']);
});

test('badge clicks remove only that reaction at zoom and scroll; the rest of the row navigates',()=>{
  const rows=['a','b'].map(id=>({id,created:1,preview:id,detail:'Full message'}));
  const state={target:{registration:'x'},connection:{sessionID:'chat',navigation:true},rows,epoch:3};
  const removed=[],jumps=[],reactions={saved:new Map([['b','⭐']]),layer(){},remove:press=>removed.push(press)};
  historyView({state,reactions,zoom:2,scroll:{offset:()=>({y:17})},navigate:id=>jumps.push(id)},{});
  deferred=true;
  try {renders.at(-1).render({start:0,end:2});} finally {deferred=false;}
  assert.equal(tips.length,0);
  const click=(x,y)=>{presses.at(-1)({bounds:{width:600},local_position:{x,y}});clicks.at(-1)('b',{});};
  click(480,70);click(480,34);click(260,70);click(565,70);
  assert.deepEqual(removed,[{id:'b',epoch:3,emoji:'⭐'}]);
  assert.deepEqual(jumps,['b','b','b']);
});

test('earlier messages load only from the final scrolling row and never trigger navigation',()=>{
  const state={target:{registration:'x'},connection:{sessionID:'chat',navigation:true},cursor:'before',
    rows:[{id:'latest',created:2,detail:'New',preview:'New'},{id:'prior',created:1,detail:'Old',preview:'Old'}]};
  let loads=0;
  historyView({state,scroll:{},more:()=>loads++,navigate:()=>assert.fail('unexpected navigation')},{});
  const list=renders.at(-1),click=clicks.at(-1);
  assert.equal(list.count,3);
  deferred=true;
  try {
    list.render({start:0,end:2});assert(!labels.includes('Load earlier messages'));
    assert.equal(list.render({start:2,end:3}).length,1);assert(labels.includes('Load earlier messages'));
  } finally {deferred=false;}
  assert.equal(loads,0);click(list.key(2),{});assert.equal(loads,1);
  state.loading=true;click(list.key(2),{});assert.equal(loads,1);
  state.cursor=null;historyView({state,scroll:{}},{});assert.equal(renders.at(-1).count,2);
});
