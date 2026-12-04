import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { default: GitToolWindow } = await import('../mods/workbench-branches/main.js');

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

test('switching projects during a running scan clears old branches and ignores the late result', async () => {
  const repo = name => ({id:`/${name}/.git`,root:`/${name}`,name,worktrees:[]});
  const projects = [{id:'A',root:'/a',on:null},{id:'B',root:'/b',on:null}];
  const pending = [];
  globalThis.testHerdr = {
    state:new Map([['agent-workbench.projects',projects],['agent-workbench.project','A'],
      ['agent-workbench.repositories',{A:{repositories:[repo('a')]},B:{repositories:[repo('b')]}}]]),
    readTextFile:async()=>'source',
    exec:async(_command,args)=>{
      const request = JSON.parse(args.at(-1)), reply = result => ({code:0,stdout:JSON.stringify({ok:true,...result})});
      if (request.action === 'recover') return reply({pending:[]});
      if (request.action === 'layout') return reply({result:{rows:[],width:1,engine:'test'}});
      return new Promise(resolve => pending.push(() => resolve(reply({result:{repository:request.repository,worktrees:[],commits:[],
        refs:[{kind:'local',name:'branch-of-'+request.repository.name,full:'refs/heads/x',hash:'h'}]}}))));
    },
  };
  const cx = {spawn:fn=>fn(cx),notify(){}};
  const view = Object.assign(Object.create(GitToolWindow.prototype),{generation:0,detailGeneration:0,diffGeneration:0,limit:300});
  const branches = () => view.groups.map(b => b.name);

  view.refresh(cx); await settle(); pending.shift()(); await settle();
  assert.deepEqual(branches(), ['branch-of-a']);

  view.error = 'a: scan failed';                         // A's last scan reported an error.
  view.refresh(cx); await settle();                      // A rescan is still running...
  testHerdr.state.set('agent-workbench.project','B');    // ...when the user switches project.
  view.refresh(cx);
  assert.deepEqual(branches(), [], 'previous project branches must clear immediately');
  assert.equal(view.error, null, 'previous project errors must clear immediately');

  pending.shift()(); await settle();                     // Late A result is discarded.
  assert.deepEqual(branches(), []);
  pending.shift()(); await settle();                     // Queued refresh loads B.
  assert.deepEqual(branches(), ['branch-of-b']);
});
