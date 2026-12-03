import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListeners, parseFolders, serviceRows } from '../mods/workbench-agents/services-model.js';
import { ServiceDiscovery } from '../mods/workbench-agents/services-discovery.js';
import { createServices } from '../mods/workbench-agents/services.js';

const listeners = ['p10','cnode','n*:5173','n[::1]:5173','p20','cpython3.12','n127.0.0.1:8000',
  'p30','copencode','n127.0.0.1:49374','p40','cduo','n127.0.0.1:58866','p50','cpostgres','n*:5432',''].join('\n');
const folders = ['p10','fcwd','n/work/app/frontend','p20','fcwd','n/trees/feature/app/backend/','p50','fcwd','n/usr/local/var',''].join('\n');
const state = {
  catalog:[
    {id:'app',name:'app',root:'/work/app',worktrees:[{path:'/work/app',branch:'main'}]},
    {id:'remote',name:'remote',on:'vm',root:'/work/app/frontend',worktrees:[]},
    {id:'closed',name:'closed',root:'/work/closed',worktrees:[]},
  ],
  inventory:{app:{repositories:[{id:'app',worktrees:[{path:'/work/app',branch:'main'},{path:'/trees/feature/app',branch:'feature'}]}]}},
  closedProjects:['closed'],
};

test('listeners merge address families and hide system-assigned agent ports', () => {
  const parsed = parseListeners(listeners);
  assert.deepEqual(parsed.map(p => [p.pid, p.program, p.ports]), [['10','node',[5173]],['20','python3.12',[8000]],['50','postgres',[5432]]]);
  assert.equal(parseFolders(folders).get('20'), '/trees/feature/app/backend');
});

test('folders map to the most specific local open project checkout only', () => {
  const processes = parseListeners(listeners).map(p => ({...p, cwd:parseFolders(folders).get(p.pid)}));
  processes.push({pid:'60',program:'node',ports:[3000],cwd:'/work/closed/web'});
  const rows = serviceRows(processes, state);
  assert.deepEqual(rows.map(r => [r.label, r.projectId, r.branch, r.urls]), [
    ['app/backend','app','feature',['http://localhost:8000']],
    ['frontend','app','main',['http://localhost:5173']],
  ]);
  assert.deepEqual(serviceRows([{pid:'1',program:'node',ports:[3000],cwd:'/work/app'}], state).map(r => r.label), ['app']);
  const plain = {catalog:[{id:'plain',name:'plain',root:'/plain',worktrees:[{path:'/plain',branch:'folder'}]}]};
  assert.equal(serviceRows([{pid:'1',program:'node',ports:[3000],cwd:'/plain'}], plain)[0].branch, null);
});

test('nested checkouts win and projects keep their catalog order', () => {
  const catalog = [{id:'second',name:'second',root:'/b',worktrees:[]},{id:'outer',name:'outer',root:'/a',worktrees:[]}];
  const inventory = {outer:{repositories:[{worktrees:[{path:'/a/nested',branch:'dev'}]}]}};
  const rows = serviceRows([{pid:'1',program:'x',ports:[1],cwd:'/a/nested/api'},{pid:'2',program:'y',ports:[2],cwd:'/b'}], {catalog,inventory});
  assert.deepEqual(rows.map(r => [r.projectId, r.label, r.branch]), [['second','second',null],['outer','nested/api','dev']]);
  assert.deepEqual(serviceRows([{pid:'1',program:'x',ports:[1],cwd:'/ab'}], {catalog}), []);
});

function fakeExec(responses) {
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({command, args, options});
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return {exec, calls};
}

test('discovery reads ports then folders, shares overlapping scans and keeps results on failure', async () => {
  const {exec, calls} = fakeExec([{code:0,stdout:listeners},{code:0,stdout:folders},{code:2,stderr:'lsof failed'}]);
  const discovery = new ServiceDiscovery(exec);
  const first = discovery.scan(), overlapping = discovery.scan();
  assert.equal(first, overlapping);
  await first;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args[3], '10,20,50');
  assert.equal(discovery.processes[0].cwd, '/work/app/frontend');
  await discovery.scan();
  assert.equal(discovery.error, 'lsof failed');
  assert.equal(discovery.processes.length, 3);
});

test('no listeners skips the folder read and clears the list', async () => {
  const {exec, calls} = fakeExec([{code:1,stdout:''}]);
  const discovery = new ServiceDiscovery(exec);
  discovery.processes = [{pid:'old'}];
  await discovery.scan();
  assert.equal(calls.length, 1);
  assert.deepEqual(discovery.processes, []);
  assert.equal(discovery.error, null);
});

test('URLs open in Chrome with a default-browser fallback', async () => {
  const chrome = fakeExec([{code:0}]);
  await new ServiceDiscovery(chrome.exec).open('http://localhost:5173');
  assert.deepEqual(chrome.calls.map(c => c.args), [['-a','Google Chrome','http://localhost:5173']]);
  const fallback = fakeExec([{code:1},{code:0}]);
  await new ServiceDiscovery(fallback.exec).open('http://localhost:8000');
  assert.deepEqual(fallback.calls[1].args, ['http://localhost:8000']);
  await assert.rejects(new ServiceDiscovery(fakeExec([{code:1},{code:1,stderr:'no browser'}]).exec).open('x'), /no browser/);
});

test('the factory wires discovery to project rows', async () => {
  const services = createServices({exec:fakeExec([{code:0,stdout:listeners},{code:0,stdout:folders}]).exec});
  await services.scan();
  assert.deepEqual(services.rows(state).map(r => r.label), ['app/backend','frontend']);
  assert.equal(services.error, null);
});
