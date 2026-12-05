import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { default: GitToolWindow } = await import('../mods/workbench-branches/main.js');
const {branchMenuActions}=await import('../mods/workbench-branches/branches.js');

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

test('switching projects during a running scan clears old branches and ignores the late result', async () => {
  const repo = name => ({id:`/${name}/.git`,root:`/${name}`,name,worktrees:[]});
  const projects = [{id:'A',root:'/a',on:null},{id:'B',root:'/b',on:null}];
  const pending = [];
  globalThis.testHerdr = {
    state:new Map([['agent-workbench.projects',projects],['agent-workbench.project','A'],
      ['agent-workbench.dock','branches'],
      ['agent-workbench.repositories',{A:{repositories:[repo('a')]},B:{repositories:[repo('b')]}}]]),
    layout:{id:'root',type:'column',children:[{id:'branches',type:'block'}]},
    readTextFile:async()=>'source',
    exec:async(_command,args)=>{
      const request = JSON.parse(args.at(-1)), reply = result => ({code:0,stdout:JSON.stringify({ok:true,...result})});
      if (request.action === 'recover') return reply({pending:[]});
      if (request.action === 'layout') return reply({result:{rows:[],width:1,engine:'test'}});
      return new Promise(resolve => pending.push(() => resolve(reply({result:{repository:request.repository,worktrees:[],commits:[],
        refs:[{kind:'local',name:'branch-of-'+request.repository.name,full:'refs/heads/x',hash:'h'}]}}))));
    },
  };
  const cx = {spawn:fn=>{let done=false;fn(cx).finally(()=>{done=true;});return{is_done:()=>done};},sleep:async()=>{},notify(){}};
  const view = Object.assign(Object.create(GitToolWindow.prototype),{generation:0,detailGeneration:0,diffGeneration:0,limit:300,contextMenu:{open(){assert.fail('stale branch menu opened');}}});
  const branches = () => view.groups.map(b => b.name);

  view.refresh(cx); await settle(); pending.shift()(); await settle();
  assert.deepEqual(branches(), ['branch-of-a']);

  view.error = 'a: scan failed';                         // A's last scan reported an error.
  view.refresh(cx); await settle();                      // A rescan is still running...
  view.refreshIfDue(cx);
  assert.equal(view.again,false,'periodic ticks must not queue a duplicate scan');
  const oldBranch=view.groups[0];
  testHerdr.state.set('agent-workbench.project','B');    // ...when the user switches project.
  view.refresh(cx);
  assert.deepEqual(branches(), [], 'previous project branches must clear immediately');
  assert.equal(view.error, null, 'previous project errors must clear immediately');
  view.offerBranchMenu(oldBranch,cx);
  assert.equal(view.checkoutMenu,null);

  pending.shift()(); await settle();                     // Late A result is discarded.
  assert.deepEqual(branches(), []);
  pending.shift()(); await settle();                     // Queued refresh loads B.
  assert.deepEqual(branches(), ['branch-of-b']);

  view.refresh(cx); await settle();
  testHerdr.state.set('agent-workbench.project','A');view.refresh(cx);
  testHerdr.state.set('agent-workbench.project','B');view.refresh(cx);
  pending.shift()();await settle();
  assert.deepEqual(branches(),[],'B→A→B must reject the first visit’s B result');
  pending.shift()();await settle();
  assert.deepEqual(branches(),['branch-of-b']);

  testHerdr.state.set('agent-workbench.dock','terminals');
  view.loadedAt=0;view.refreshIfDue(cx);await settle();assert.equal(pending.length,0);
  testHerdr.state.set('agent-workbench.project','A');view.refreshIfDue(cx);
  assert.deepEqual(branches(),[],'hidden panels invalidate departed project state without scanning');
  assert.equal(pending.length,0);
  testHerdr.state.set('agent-workbench.project','B');view.refreshIfDue(cx);
  testHerdr.state.set('agent-workbench.dock','branches');testHerdr.layout.hidden=true;
  view.refreshIfDue(cx);await settle();assert.equal(pending.length,0,'collapsed dock must not poll');
  testHerdr.layout.hidden=false;
  view.refresh({...cx,spawn(){throw Error('task admission failed');}});
  assert.equal(view.loading,false);assert.match(view.error,/task admission/);
});

test('Fetch failure survives local refresh state and never leaks to a different project',async()=>{
  for(const move of [false,true]){
    let project='A',release;const tasks=[],repo={id:'/repo/.git',root:'/repo',name:'repo',worktrees:[]};
    const projects=[{id:'A',root:'/repo',on:null},{id:'B',root:'/other',on:null}];
    globalThis.testHerdr={state:new Map([['agent-workbench.projects',projects],['agent-workbench.project','A'],
      ['agent-workbench.repositories',{A:{repositories:[repo]}}]]),run(){},readTextFile:async()=>'resolver',
      exec:async(command)=>command==='python3'?{code:0,stdout:'{"socket":null}'}:new Promise(r=>release=r)};
    const cx={notify(){},spawn(fn){tasks.push(fn(cx));}};
    const view=Object.assign(Object.create(GitToolWindow.prototype),{key:()=>project,begin:()=>true,end(){},refresh(){this.error=null;}});
    view.fetch(cx);await settle();
    if(move){project='B';testHerdr.state.set('agent-workbench.project','B');}
    release({code:128,stdout:'',stderr:'Permission denied (publickey)'});await Promise.all(tasks);
    if(move)assert.equal(view.actionError,null);else assert.match(view.actionError,/Fetch failed for repo.*Permission denied/);
    assert.equal(view.error,null);
  }
});

test('remote deletion is reachable but waits for exact-target confirmation and rejects a stale project',async()=>{
  const repository={id:'/repo/.git',root:'/repo',name:'repo',worktrees:[]};
  const branch={kind:'remote',name:'origin/feature',members:[{repository,ref:{hash:'abc'},worktrees:[]}]};
  assert.ok(branchMenuActions(branch).some(a=>a.id==='delete-remote'&&a.enabled));
  assert.equal(branchMenuActions({kind:'local',name:'feature'}).some(a=>a.id==='delete-remote'),false);
  const calls=[],tasks=[],destinations=[{repository:repository.id,name:'repo',remote:'origin',branch:'feature',urls:['ssh://host/repo']}];
  globalThis.testHerdr={state:new Map([['agent-workbench.project','A'],['agent-workbench.projects',[{id:'A',root:'/repo'}]],
    ['agent-workbench.repositories',{A:{repositories:[repository]}}]]),run(){},readTextFile:async()=>'',exec:async(_command,args)=>{
      const request=JSON.parse(args.at(-1));calls.push(request);return {code:0,stdout:JSON.stringify({ok:true,destinations})};
    }};
  const view=Object.assign(Object.create(GitToolWindow.prototype),{groups:[branch],context:'A',key:()=> 'A',begin:()=>true,end(){},refresh(){},name:{blur(){}},remote:{blur(){}}});
  const cx={notify(){},spawn(fn){tasks.push(fn(cx));}};
  view.menuAction({branch,context:'A'},'delete-remote',cx);await Promise.all(tasks);
  assert.deepEqual(calls.map(c=>c.action),['delete-remote-plan']);
  assert.equal(view.dialog.kind,'delete-remote');assert.deepEqual(view.dialog.destinations,destinations);
  view.branchOperation=(...args)=>calls.push(args);
  view.submitDialog(cx);
  assert.equal(calls[1][0],'delete-remote');
  assert.deepEqual(calls[1][3],{targets:{'/repo/.git':{remote:'origin',branch:'feature',urls:['ssh://host/repo']}}});
  view.key=()=> 'B';view.submitDialog(cx);assert.equal(calls.length,2);
});
