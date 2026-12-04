// Deferred virtual-list rendering must not register handlers; herdr-app check
// validates the initial description only, so exercise that second phase here.
import { registerHooks } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

let deferred=false;
const renders=[],clicks=[],labels=[],ids=[];
globalThis.historyViewFixture={
  element:()=>new Proxy({}, {get:(_target,name)=>(...args)=>{
    if(deferred && String(name).startsWith('on_'))throw Error('Handler inside deferred render');
    if(name==='when'){if(args[0])args[1](globalThis.historyViewFixture.element());}
    if(name==='on_item_click')clicks.push(args[0]);
    if(name==='id')ids.push(args[0]);
    if(name==='child'&&typeof args[0]==='string')labels.push(args[0]);
    return globalThis.historyViewFixture.element();
  }}),
  list:(id,count,size,key,render)=>{renders.push({count,key,render});return globalThis.historyViewFixture.element();},
};
const ui=`const f=globalThis.historyViewFixture;export const div=f.element,h_flex=f.element,v_flex=f.element,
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
