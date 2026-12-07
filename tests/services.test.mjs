import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListeners, parseFolders, serviceRows, serviceBlocks, stackSummary } from '../mods/workbench-agents/services-model.js';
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
  const rows = serviceRows(processes, [], state);
  assert.deepEqual(rows.map(r => [r.label, r.projectId, r.branch, r.urls]), [
    ['app/backend','app','feature',['http://localhost:8000']],
    ['frontend','app','main',['http://localhost:5173']],
  ]);
  assert.deepEqual(serviceRows([{pid:'1',program:'node',ports:[3000],cwd:'/work/app'}], [], state).map(r => r.label), ['app']);
  const plain = {catalog:[{id:'plain',name:'plain',root:'/plain',worktrees:[{path:'/plain',branch:'folder'}]}]};
  assert.equal(serviceRows([{pid:'1',program:'node',ports:[3000],cwd:'/plain'}], [], plain)[0].branch, null);
});

test('nested checkouts win and projects keep their catalog order', () => {
  const catalog = [{id:'second',name:'second',root:'/b',worktrees:[]},{id:'outer',name:'outer',root:'/a',worktrees:[]}];
  const inventory = {outer:{repositories:[{worktrees:[{path:'/a/nested',branch:'dev'}]}]}};
  const rows = serviceRows([{pid:'1',program:'x',ports:[1],cwd:'/a/nested/api'},{pid:'2',program:'y',ports:[2],cwd:'/b'}], [], {catalog,inventory});
  assert.deepEqual(rows.map(r => [r.projectId, r.label, r.branch]), [['second','second',null],['outer','nested/api','dev']]);
  assert.deepEqual(serviceRows([{pid:'1',program:'x',ports:[1],cwd:'/ab'}], [], {catalog}), []);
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

// As `herdr-run status --json` reports a project's preview stack.
const stack = (services, extra = {}) => ({key:'app-1234', project:'/work/app', desired:'running', workspace:'feature',
  transition:{phase:'ready', target:'feature'}, requested:'feature', ...extra,
  services:services.map(([name, port, state, cwd]) => ({name, label:name.toUpperCase(), port, url:`http://localhost:${port}`,
    state, error:'', terminal:state === 'stopped' ? null : 't-' + name, cwd, details:[]}))});

test('stack services own their ports, keep recipe order and group under their project', () => {
  const processes = [
    {pid:'101', program:'python3', ports:[8000], cwd:'/trees/feature/app/api'},  // the stack's own listener
    {pid:'200', program:'python3', ports:[5001], cwd:'/work/app/catalog'},       // reload supervisor
    {pid:'201', program:'python3', ports:[5001], cwd:'/work/app/catalog'},       // its worker, same socket
  ];
  const rows = serviceRows(processes, [stack([['web', 5173, 'starting', '/trees/feature/app/web'], ['api', 8000, 'ready', '/trees/feature/app/api']])], state);
  assert.deepEqual(rows.map(r => [r.label, Boolean(r.managed), r.ports, r.pids || null]), [
    ['WEB', true, [], null], ['API', true, [8000], null], ['catalog', false, [5001], ['200','201']]]);
  assert.deepEqual([rows[1].key, rows[1].root, rows[1].checkout, rows[1].branch, rows[1].groupKey, rows[1].urls],
    ['app-1234/api', '/work/app', 'app/api', 'feature', 'app', ['http://localhost:8000']]);
  // A stopped stack is excluded from the panel entirely.
  const stopped = serviceRows([], [stack([['api', 8000, 'stopped', null]], {project:'/elsewhere/tool', desired:'stopped'})], state);
  assert.deepEqual(stopped, []);
});

test('stopped servers leave the panel unless they stopped with an error', () => {
  const s = stack([['api', 8000, 'ready', '/work/app/api'], ['web', 5173, 'stopped', '/work/app/web'], ['jobs', 9000, 'stopped', '/work/app/jobs']]);
  s.services[2].error = 'jobs did not become healthy';
  assert.deepEqual(serviceRows([], [s], state).map(r => r.name), ['api', 'jobs']);
  assert.deepEqual(serviceRows([], [stack([['api', 8000, 'stopped', '/work/app/api']])], state), []);
});

test('blocks follow registered groups, count hidden members and keep detected listeners last', () => {
  const app = stack([['platform', 8000, 'ready', '/work/app/api'], ['catalog', 8001, 'starting', '/work/app/catalog'],
    ['frontend', 5173, 'stopped', '/work/app/web'], ['crm', 5050, 'ready', '/work/app/crm'], ['misc', 7000, 'ready', '/work/app/misc']]);
  ['Cronvy', 'cronvy', 'Cronvy', 'CRM', ''].forEach((group, i) => { app.services[i].group = group; });
  const nested = stack([['analytics', 6000, 'ready', '/work/app/analytics']], {key:'analytics-1', project:'/work/app/analytics'});
  const processes = [{pid:'9', program:'node', ports:[3000], cwd:'/work/app/tools'}];
  const rows = serviceRows(processes, [app, nested], state);
  const [project] = serviceBlocks(rows, [app, nested]);
  assert.equal(project.name, 'app');
  assert.deepEqual(project.blocks.map(b => [b.name, b.members.map(m => m.name || m.label)]), [
    ['Cronvy', ['platform', 'catalog']], ['CRM', ['crm']], [null, ['misc']], [null, ['analytics']], ['Detected', ['tools']]]);
  // Ungrouped servers have no header: they are plain rows under the project.
  assert.deepEqual(project.blocks.map(b => Boolean(b.plain)), [false, false, true, true, false]);
  const cronvy = project.blocks[0];
  assert.deepEqual([cronvy.group, cronvy.total, cronvy.running, cronvy.stopped, cronvy.root], ['Cronvy', 3, 2, 1, '/work/app']);
  assert.equal(project.blocks[2].group, null);
  // A group whose servers are all stopped disappears with its project.
  const stopped = stack([['platform', 8000, 'stopped', '/work/app/api']]);
  stopped.services[0].group = 'Cronvy';
  assert.deepEqual(serviceBlocks(serviceRows([], [stopped], state), [stopped]), []);
});

test('the stack summary tells running, selected and in-progress worktrees apart', () => {
  const ready = stackSummary(stack([]), 'feature');
  assert.deepEqual([ready.preview, ready.phase, ready.busy, ready.mismatch], ['feature', 'ready', false, false]);
  assert.equal(stackSummary(stack([]), 'other').mismatch, true);
  const switching = stackSummary(stack([], {transition:{phase:'preparing', target:'other'}}), 'other');
  assert.deepEqual([switching.busy, switching.target, switching.preview], [true, 'other', 'feature']);
  const failed = stackSummary(stack([], {workspace:null, transition:{phase:'failed', target:'other', error:'API exited'}}), 'other');
  assert.deepEqual([failed.running, failed.phase, failed.error, failed.target], [false, 'failed', 'API exited', 'other']);
  assert.equal(stackSummary(stack([], {workspace:null, transition:{}}), null).phase, 'stopped');
});

// lsof answers by its arguments; herdr-run answers come in order.
function cliExec(stacks, extra = []) {
  const cli = fakeExec([{code:0,stdout:JSON.stringify(stacks)}, ...extra]);
  const exec = async (command, args, options) => command === 'python3' ? cli.exec(command, args, options) :
    {code:0, stdout:args.includes('-iTCP') ? listeners : folders};
  return {exec, calls:cli.calls};
}

test('the factory reads herdr-run status and sends every stack action through it', async () => {
  const {exec, calls} = cliExec([stack([['api', 8000, 'ready', '/work/app/api']])],
    [{code:0, stdout:'ok'},
      {code:0, stdout:JSON.stringify({results:[{project:'/work/app', services:['api'], outcome:'unchanged'}]})},
      {code:0}, {code:0}, {code:1, stderr:'herdr-run: No registered server named \'nope\''}]);
  const services = createServices({exec, helper:'/home/herdr_run.py'});
  await services.scan();
  assert.deepEqual(calls[0].args, ['-B', '/home/herdr_run.py', 'status', '--json']);
  // The listener on :8000 is the stack's own, so it is not listed twice.
  assert.deepEqual(services.rows(state).map(r => r.label), ['API', 'frontend']);
  // Members are [git common dir, checkout]: herdr-run routes them by repository identity.
  const feature = {name:'feature/x', members:[['/work/app/api/.git', '/trees/x/api'], ['/work/app/web/.git', '/trees/x/web']]};
  await services.up('/work/app', 'api');
  assert.deepEqual((await services.follow(feature, 7)).results.map(r => r.outcome), ['unchanged']);
  await services.down('/work/app', 'api');
  await services.restart('/work/app', 'api');
  await assert.rejects(services.up('/work/app', 'nope'), /^Error: No registered server named 'nope'$/);
  const target = ['--from-herdr', '--json', '--workspace', 'feature/x', '--checkout', '/work/app/api/.git=/trees/x/api', '--checkout', '/work/app/web/.git=/trees/x/web'];
  assert.deepEqual(calls.slice(1, 5).map(c => c.args.slice(2)), [['up', 'api', '--project', '/work/app', '--from-herdr'],
    ['follow', '--generation', '7', ...target], ['down', 'api', '--project', '/work/app', '--from-herdr'],
    ['restart', 'api', '--project', '/work/app', '--from-herdr']]);
  assert.equal(calls[1].options.timeout, 600000);
});

test('group actions go through herdr-run with the group and its project', async () => {
  const {exec, calls} = cliExec([], [{code:0}, {code:0}, {code:0}]);
  const services = createServices({exec, helper:'h'});
  for (const action of ['up', 'restart', 'down']) await services.group(action, '/work/app', 'Cronvy');
  assert.deepEqual(calls.map(c => c.args.slice(2)), ['up', 'restart', 'down'].map(action =>
    [action, '--group', 'Cronvy', '--project', '/work/app', '--from-herdr']));
  assert.equal(calls[0].options.timeout, 600000);
});

test('a failing status read is reported without losing the listeners', async () => {
  const services = createServices({exec:cliExec([]).exec, helper:'h'});
  const broken = createServices({exec:async (command, args) => command === 'python3' ? {code:1, stderr:'herdr-run: broken'} :
    {code:0, stdout:args.includes('-iTCP') ? listeners : folders}, helper:'h'});
  await Promise.all([services.scan(), broken.scan()]);
  assert.equal(broken.error, 'broken');
  assert.deepEqual(broken.rows(state).map(r => r.label), ['app/backend', 'frontend']);
  assert.equal(services.error, null);
});
