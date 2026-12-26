import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory } from '../mods/workbench-agents/history.js';
import { mergeHistory, historyTarget } from '../mods/workbench-agents/history-model.js';

const target = {address:'t1',registration:'a.json'};
const connection = {instance:'i',sessionID:'s',generation:1,revision:1,resetRevision:0,navigation:true};
const row = (id,created,text=id) => ({id,created,text});
const deferred = () => { let resolve; return {promise:new Promise(r => {resolve=r;}),resolve}; };

test('renaming targets the captured conversation and cannot relabel the next chat',async()=>{
  const calls=[],pending=deferred();
  const h=createHistory({request:async(t,r)=>{
    if(r.method==='describe')return {...connection,title:'First',rename:true};
    if(r.method==='messages')return {rows:[],cursor:null};
    calls.push(r);return pending.promise;
  }});
  h.select(target);await h.refresh();const epoch=h.state.epoch;
  await assert.rejects(h.rename(epoch,'First','  '),/single-line/);
  await assert.rejects(h.rename(epoch,'Earlier','Changed'),/changed/);
  const saving=h.rename(epoch,'First','  My chat  ');
  assert.deepEqual(calls,[{method:'rename',instance:'i',sessionID:'s',generation:1,previous:'First',title:'My chat'}]);
  h.select({...target,address:'t2'});pending.resolve({title:'My chat'});await saving;
  assert.equal(h.state.connection,null);
  await h.refresh();await h.rename(epoch,'First','Wrong');assert.equal(calls.length,1);
  await h.rename(h.state.epoch,'First','My chat');assert.equal(h.state.connection.title,'My chat');
});

test('context rename uses the clicked chat without reading messages or following late responses',async()=>{
  const first=deferred(),requests=[];
  const h=createHistory({request:async(t,r)=>{
    requests.push([t.address,r.method]);
    if(t.address==='t1')return first.promise;
    if(r.method==='rename')return {title:r.title};
    return {...connection,title:'Second',rename:true};
  }});
  const pending=h.prepareRename(target);
  assert.equal(await h.prepareRename({address:'t2',registration:'b.json'}),true);
  first.resolve({...connection,title:'First',rename:true});assert.equal(await pending,false);
  await h.rename(h.state.epoch,'Second','Updated');
  assert.deepEqual(requests,[['t1','describe'],['t2','describe'],['t2','rename']]);
  assert.equal(h.state.connection.title,'Updated');
});

test('messages retain stable identity despite duplicate text and support attachments', () => {
  const rows = mergeHistory([row('a',1,'same')], [row('b',2,'same'),row('a',1,'edited'),{...row('c',3,''),files:['image.png']}]);
  assert.deepEqual(rows.map(r=>r.preview),['image.png','same','edited']);
  assert.equal(rows[0].detail,'image.png');
});

test('target resolution uses the live terminal bridge label, never cwd/title', () => {
  const rows=[{address:'t1',cwd:'/same'},{address:'t2',cwd:'/same'}];
  const live=[{address:'t1',labels:{'workbench.history':'a.json'}},{address:'t2',labels:{'workbench.history':'b.json'}}];
  assert.equal(historyTarget(rows,'t2',live).registration,'b.json');
  assert.equal(historyTarget(rows,'gone',live),null);
});

test('switching terminals discards in-flight history and its errors', async () => {
  const pending=deferred();
  const history=createHistory({request:()=>pending.promise});
  history.select(target); const loading=history.refresh();
  history.select({...target,address:'t2'});
  pending.resolve(connection); await loading;
  assert.equal(history.state.target.address,'t2');
  assert.equal(history.state.connection,null);
  assert.deepEqual(history.state.rows,[]);
  assert.equal(history.state.loading,false);
});

test('pagination merges rows and live appends retain earlier pages and their cursor', async () => {
  let meta={...connection};
  const pages=[{rows:[row('c',3)],cursor:'older'},{rows:[row('b',2),row('a',1)],cursor:null},{rows:[row('d',4),row('c',3)],cursor:'older'}];
  const calls=[];
  const h=createHistory({request:async(t,r)=>{calls.push(r);return r.method==='describe'?{...meta}:pages.shift();}});
  h.select(target);await h.refresh();await h.refresh(true);
  meta.revision++;await h.refresh();
  assert.deepEqual(h.state.rows.map(r=>r.id),['d','c','b','a']);
  assert.equal(h.state.cursor,null);
  assert.equal(calls.filter(r=>r.method==='messages')[1].cursor,'older');
  await h.refresh(); assert.equal(calls.filter(r=>r.method==='messages').length,3);
});

test('revert revisions remove obsolete rows and session changes reset history', async () => {
  let meta={...connection},rows=[row('a',1),row('b',2)];
  const h=createHistory({request:async(t,r)=>r.method==='describe'?{...meta}:{rows,cursor:null}});
  h.select(target);await h.refresh();
  meta.revision++;meta.resetRevision++;rows=[row('a',1)];await h.refresh();
  assert.deepEqual(h.state.rows.map(r=>r.id),['a']);
  meta.sessionID='other';meta.generation++;rows=[row('x',5)];await h.refresh();
  assert.deepEqual(h.state.rows.map(r=>r.id),['x']);
});

test('stale navigation never activates a different session', async () => {
  let meta={...connection},activated=0,navigated=0;
  const h=createHistory({request:async(t,r)=>{
    if(r.method==='describe')return {...meta};
    if(r.method==='navigate'){navigated++;return {};}
    return {rows:[row('a',1)],cursor:null};
  }});
  h.select(target);await h.refresh();meta.generation++;
  await h.navigate('a',()=>activated++);
  assert.equal(activated,0);assert.equal(navigated,0);assert.match(h.state.error,/changed/);
  assert.equal(h.state.stale,true);await h.refresh();assert.equal(h.state.error,null);
});

test('failed refresh is retried even after its revision was observed', async () => {
  let meta={...connection},failed=false;
  const h=createHistory({request:async(t,r)=>{
    if(r.method==='describe')return {...meta};
    if(failed)throw Error('Disconnected');
    return {rows:[row('a',1)],cursor:null};
  }});
  h.select(target);await h.refresh();meta.revision++;failed=true;
  await h.refresh();assert.match(h.state.error,/Disconnected/);
  failed=false;await h.refresh();
  assert.equal(h.state.error,null);assert.equal(h.state.stale,false);
});

test('a large disconnected gap resets pagination instead of silently skipping messages', async () => {
  let meta={...connection},page={rows:[row('a',1)],cursor:null};
  const h=createHistory({request:async(t,r)=>r.method==='describe'?{...meta}:page});
  h.select(target);await h.refresh();meta.revision++;
  page={rows:[row('z',100)],cursor:'missing-middle'};await h.refresh();
  assert.deepEqual(h.state.rows.map(r=>r.id),['z']);assert.equal(h.state.cursor,'missing-middle');
});

test('navigation cannot proceed after its terminal has been closed', async () => {
  let jumps=0;
  const h=createHistory({request:async(t,r)=>{
    if(r.method==='describe')return {...connection};
    if(r.method==='navigate'){jumps++;return {};}
    return {rows:[row('a',1)],cursor:null};
  }});
  h.select(target);await h.refresh();await h.navigate('a',()=>false);
  assert.equal(jumps,0);assert.equal(h.state.navigating,false);
});

test('message jump waits for terminal activation and cancels if selection changes meanwhile', async () => {
  const activation=deferred(),started=deferred();let jumps=0;
  const h=createHistory({request:async(t,r)=>{
    if(r.method==='describe')return {...connection};
    if(r.method==='navigate'){jumps++;return {};}
    return {rows:[row('a',1)],cursor:null};
  }});
  h.select(target);await h.refresh();
  const pending=h.navigate('a',()=>{started.resolve();return activation.promise;});
  await started.promise;assert.equal(jumps,0);
  h.select({...target,address:'t2'});activation.resolve(true);await pending;
  assert.equal(jumps,0);
  h.select(target);await h.refresh();
  const ready=deferred(),began=deferred();
  const second=h.navigate('a',()=>{began.resolve();return ready.promise;});
  await began.promise;assert.equal(jumps,0);
  ready.resolve(true);await second;assert.equal(jumps,1);assert.equal(h.state.selected,'a');
});

test('history view recovers its event watch and failed reads without a refresh button', async () => {
  await import('./herdr-loader.mjs');
  const {default:Agents}=await import('../mods/workbench-agents/main.js');
  const timers=[],tasks=[];let watches=0,reads=0,visible=true,failRead=true;
  const watchers=[];let latestRows=[row('a',1)],revision=1;
  globalThis.testHerdr={state:new Map([['agent-workbench.history-terminal','t1']]),
    terminals:[{address:'t1',labels:{'workbench.history':'a.json'}}],watchFolder:()=>{
      if(++watches===1)throw Error('Watch temporarily unavailable');
      const watch=deferred();watch.promise.cancel=()=>watch.resolve([]);watchers.push(watch);
      return watch.promise;
    }};
  const cx={notify(){},spawn(fn){tasks.push(fn(cx));},timer:{after(ms,fn){
    const timer={ms,fn,cancel(){this.cancelled=true;}};timers.push(timer);return timer;
  }}};
  const history=createHistory({request:async(_t,r)=>{
    reads++;if(failRead)throw Error('Bridge temporarily unavailable');
    return r.method==='describe'?{...connection,revision}:{rows:latestRows,cursor:null};
  }});
  const view=Object.assign(Object.create(Agents.prototype),{history,historyWatchGeneration:0,
    rows:()=>[{address:'t1'}],isOpen:()=>visible,historyScroll:{offset:()=>({y:0}),viewport_size:()=>({height:200}),
      content_size:()=>({height:30}),scroll_to_item(){},release(){}}});
  const settle=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
  view.syncHistory(cx);await settle();assert.equal(view.historyWatchFailed,true);assert.equal(history.state.stale,true);
  view.syncHistory(cx);view.syncHistory(cx);assert.equal(timers.length,1);assert.equal(timers[0].ms,4000);
  failRead=false;timers[0].fn(cx);await settle();
  assert.equal(view.historyWatchFailed,false);assert.equal(history.state.stale,false);assert.equal(history.state.rows.length,1);
  const before=reads;view.syncHistory(cx);await settle();assert.equal(reads,before,'healthy watch does not poll');
  revision++;latestRows=[row('a',1),row('b',2)];
  watchers.at(-1).resolve(['/fixture-home/.cache/herdr-history/a.json']);await settle();
  assert.deepEqual(history.state.rows.map(r=>r.id),['b','a'],'watch notification refreshes without manual action');
  visible=false;view.syncHistory(cx);await settle();assert.equal(view.historyWatching,false);
  view.close();await Promise.all(tasks);
});
