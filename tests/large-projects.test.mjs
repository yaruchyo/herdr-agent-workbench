import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {joinHistories,graphRequest,commitId} from '../mods/workbench-branches/log-model.js';
import {workspaceSelection} from '../ui/workspace-model.js';
import {menuRows} from '../mods/workbench-branches/branches.js';
const {RepositoryDiscovery}=await import('../mods/workbench-nav/repository-discovery.js');
const {workspaceLocation}=await import('../ui/workspaces.js');
const {default:GitToolWindow}=await import('../mods/workbench-branches/main.js');

test('large branch searches yield and every result remains reachable through bounded pages',async()=>{
  const refs=Array.from({length:35000},(_,i)=>({kind:'remote',name:`origin/branch-${String(i).padStart(5,'0')}`}));
  let yields=0;
  const rows=await menuRows({refs:{local:[],remote:refs},query:'origin'},async()=>{yields++;});
  assert(yields>100);assert.equal(rows.filter(r=>r.kind==='branch').length,35000);
  const view=Object.assign(Object.create(GitToolWindow.prototype),{visibleRows:rows,scroll:{scroll_to_item(){}}});
  const seen=new Set();
  for(let page=0;page<Math.ceil(rows.length/150);page++){
    view.pageBranches(page,{notify(){}});
    const displayed=rows.slice(view.branchPage*150,(view.branchPage+1)*150);
    assert(displayed.length<=150);
    for(const row of displayed)if(row.ref)seen.add(row.ref.name);
  }
  assert.equal(seen.size,35000);
});

test('discovery compacts closed-project caches without changing workspace metadata or selection',()=>{
  const p={id:'p',root:'/p'},repo={id:'/p/.git',root:'/p',name:'p',origin:'origin',worktrees:[{path:'/p',branch:'main'}],
    refs:[{kind:'local',name:'main'},{kind:'local',name:'future'},{kind:'remote',name:'origin/main'},{kind:'tag',name:'v1'}]};
  const inventory={p:{repositories:[repo],complete:true}},before=structuredClone(inventory);
  globalThis.testHerdr={state:new Map([['agent-workbench.repositories',inventory],['agent-workbench.projects',[]]])};
  new RepositoryDiscovery().refresh({});
  const after=testHerdr.state.get('agent-workbench.repositories');
  assert.deepEqual(after.p.repositories[0],{...repo,refs:before.p.repositories[0].refs.slice(0,2)});
  for(const selection of [undefined,'main','branch:future','checkout:missing'])
    assert.deepEqual(workspaceSelection(p,after,{},{p:selection},{}),workspaceSelection(p,before,{},{p:selection},{}));
  const state=testHerdr.state;state.set('agent-workbench.projects',[p]);state.set('agent-workbench.project','p');
  let reads=0;testHerdr.state={get(k){if(k==='agent-workbench.repositories')reads++;return state.get(k);}};
  assert.equal(workspaceLocation().cwd,'/p');assert.equal(reads,1);
});

test('compact graph IDs preserve drawing output, shared hashes and distinct unloaded parents at large-project scale',()=>{
  const scans=['a','b'].map(name=>({repository:{id:'/'+('long-project-path/'.repeat(8))+name,root:'/'+name,name},
    refs:[{name:'main',kind:'local',hash:'0'},{name:'alias',kind:'remote',hash:'0'},{name:'not-loaded',kind:'tag',hash:'absent'}],
    worktrees:[{path:'/'+name,head:'0',branch:'main'}],commits:Array.from({length:600},(_,i)=>({hash:String(i),parents:i<599?[String(i+1)]:['outside'],timestamp:1000-i}))}));
  const rows=joinHistories(scans),compact=graphRequest(scans,rows);
  assert.equal(rows[0].refs.length,2);assert.equal(rows[0].worktrees.length,1);
  assert.equal(rows[2].refs.length,0);
  const original={commits:rows.map(r=>({id:r.key,parents:r.parents.map(p=>commitId(r.repository.id,p)),timestamp:r.timestamp})),
    heads:scans.flatMap(s=>s.refs.map(r=>commitId(s.repository.id,r.hash)))};
  assert(Buffer.byteLength(JSON.stringify(compact))<Buffer.byteLength(JSON.stringify(original))/4);
  assert.notEqual(compact.commits.at(-1).parents[0],compact.commits.at(-2).parents[0]);
  const output=execFileSync('python3',['-B','-c',
    'import sys,json; sys.path.insert(0,"mods/workbench-branches"); from graph_layout import layout; print(json.dumps([layout(x) for x in json.load(sys.stdin)]))'],
    {input:JSON.stringify([original,compact]),encoding:'utf8',maxBuffer:8*1024*1024});
  const [a,b]=JSON.parse(output);assert.equal(a.width,b.width);assert.equal(a.engine,b.engine);
  assert.deepEqual(a.rows.map(r=>r.elements),b.rows.map(r=>r.elements));
  assert.deepEqual(b.rows.map(r=>rows[Number(r.id)].key),a.rows.map(r=>r.id));
});
