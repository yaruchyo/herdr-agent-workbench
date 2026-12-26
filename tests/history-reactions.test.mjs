import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {HistoryReactions,emojiMatches}=await import('../mods/workbench-agents/history-reactions.js');

test('reactions survive reopening, stay local to a chat and reject a stale menu',()=>{
  const data=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>data.get(k),
    setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}});
  globalThis.testHerdr={window:{active:true}};
  const state={connection:{sessionID:'first'},rows:[{id:'one',text:'private message'}],epoch:1};
  const make=()=>Object.assign(Object.create(HistoryReactions.prototype),{state,search:{blur(){}}});
  const cx={notify(){}};
  const choose=(r,emoji)=>r.choose(r.menu={id:'one',epoch:state.epoch},emoji,cx);
  const r=make();r.sync();choose(r,'❤️');choose(r,'👩🏽‍💻');
  assert.deepEqual([...data.values()],['[["one","👩🏽‍💻"]]']);
  const stale=r.menu={id:'one',epoch:1};state.connection.sessionID='second';state.epoch++;r.sync();
  r.choose(stale,'⭐',cx);assert.equal(r.saved.size,0);
  state.connection.sessionID='first';const reopened=make();reopened.sync();
  reopened.remove({id:'one',epoch:1,emoji:'👩🏽‍💻'},cx);
  assert.equal(reopened.saved.get('one'),'👩🏽‍💻');
  reopened.remove({id:'one',epoch:2,emoji:'👩🏽‍💻'},cx);assert.equal(data.size,0);
  choose(reopened,'⭐');choose(reopened,'⭐');assert.equal(data.size,0);
});

test('emoji search spans categories, preserves sequences and supports pasted emoji',()=>{
  const library=JSON.parse(readFileSync(new URL('../mods/workbench-agents/emoji.json',import.meta.url)));
  assert.equal(emojiMatches(library,0,'')[0][0],'😀');
  assert(emojiMatches(library,0,'HEART red').some(([e])=>e==='❤️'));
  assert(emojiMatches(library,0,'👩🏽‍💻').some(([e])=>e==='👩🏽‍💻'));
  assert(emojiMatches(library,0,'flag Ukraine').some(([e])=>e==='🇺🇦'));
});
