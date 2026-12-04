import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutWorkspaces, featureWorkspaces, workspaceSelection } from '../ui/workspace-model.js';
import { selectRepository, visibleRepositories } from '../ui/repository-model.js';
import { buildProjects, locationKey, orderedTabs, projectOrder } from '../mods/workbench-nav/model.js';
import { agentRows } from '../mods/workbench-agents/model.js';

const project={id:'p',root:'/project',on:null};
const repos=[{id:'a',name:'a',root:'/project/a',worktrees:[{path:'/project/a',branch:'main'},{path:'/trees/feature/a',branch:'feature'}]},
  {id:'b',name:'b',root:'/project/b',worktrees:[{path:'/project/b',branch:'different'},{path:'/trees/feature/b',branch:'feature'}]}];

test('physical checkout identities survive branch renames and preserve mixed primary branches', () => {
  const groups=checkoutWorkspaces(project,repos);
  assert.deepEqual(groups[0].members.map(m=>m.branch),['main','different']);
  const renamed=structuredClone(repos); renamed[0].worktrees[1].branch='renamed';
  assert.deepEqual(checkoutWorkspaces(project,renamed).map(w=>w.id),groups.map(w=>w.id));
  assert.equal(groups[1].members.length,2);
});

test('missing physical selections never fall back and filters keep exact targets', () => {
  const inventory={p:{repositories:repos}}, groups=checkoutWorkspaces(project,repos);
  const selected=workspaceSelection(project,inventory,{}, {p:groups[1].id}, {p:{hidden:['b']}});
  assert.deepEqual(selected.members.map(m=>m.cwd),['/trees/feature/a']);
  const absent=workspaceSelection(project,inventory,{}, {p:'checkout:missing'}, {});
  assert.equal(absent.unavailable,true); assert.deepEqual(absent.members,[]);
  assert.equal(selectRepository(project,inventory,{},'a','/wrong',{}),null);
  assert.equal(visibleRepositories(project,inventory,{p:{hidden:['a','b']}}).length,0);
});

test('checkout selections skip branch refs; saved branch selections still resolve', () => {
  const ref={kind:'local',name:'feature'},trap=new Proxy(ref,{get:()=>assert.fail('default/physical selection read a branch ref')});
  const inventory={p:{repositories:repos.map(r=>({...r,refs:[trap]}))}},groups=checkoutWorkspaces(project,repos);
  assert.equal(workspaceSelection(project,inventory,{},{},{}).id,groups[0].id);
  assert.equal(workspaceSelection(project,inventory,{},{p:groups[1].id},{}).id,groups[1].id);
  const branch=workspaceSelection(project,{p:{repositories:repos.map(r=>({...r,refs:[ref]}))}},{},{p:'branch:feature'},{});
  assert.deepEqual(branch.members.map(m=>m.cwd),['/trees/feature/a','/trees/feature/b']);
});

test('ambiguous branch checkouts are excluded instead of choosing an arbitrary path', () => {
  const duplicate=structuredClone(repos); duplicate[0].worktrees.push({path:'/other/a',branch:'feature'});
  const group=featureWorkspaces(project,duplicate).find(w=>w.id==='branch:feature');
  assert.equal(group.ambiguous[0].repository,'a');
  assert.deepEqual(group.members.map(m=>m.repository),['b']);
});

test('project ownership and tab ordering retain exact sessions across machines', () => {
  const info={root:'/project',common:'/project/.git',worktrees:[{path:'/project',branch:'main'}]};
  const locations=[{key:'a',on:null,cwd:'/project',tab:'t1'},{key:'b',on:'server',cwd:'/project',tab:'t2'}];
  const projects=buildProjects(locations,{a:info,b:info});
  assert.equal(projects.length,2); assert.notEqual(projects[0].id,projects[1].id);
  assert.equal(projects[0].id,locationKey(null,info.common));
  assert.deepEqual(orderedTabs([{tab:'a'},{tab:'b'}],['b','gone','a']).map(t=>t.tab),['b','a']);
  assert.deepEqual(projectOrder([{id:'a'},{id:'closed'},{id:'b'}],['b','a']),['b','closed','a']);
});

test('closed projects also hide their background agents; status does not reorder sessions', () => {
  const program={agent:true,name:'Agent'}, catalog=[{id:'p',name:'Project',tabs:[{tab:'tab'}]}];
  const input={catalog,agents:[{address:'parent',tab:'tab',status:'working',program}],
    terminals:[{address:'parent',state:'live',program},{address:'child',parent:'parent',state:'live',program}],
    panes:[{terminal:'parent',pane:'pane',tab:'tab'}],spaces:[{id:'space',tabs:[{id:'tab',name:'Session'}]}]};
  assert.deepEqual(agentRows(input).map(a=>a.address),['parent','child']);
  input.agents[0].status='blocked'; assert.deepEqual(agentRows(input).map(a=>a.address),['parent','child']);
  assert.deepEqual(agentRows({...input,closedProjects:['p']}),[]);
});

import { withProjects, closeAction, projectGroups } from '../mods/workbench-agents/model.js';

test('every open project gets a heading in project order, fallback groups follow', () => {
  const groups=projectGroups([{address:'a',groupKey:'b',project:'B'},{address:'x',groupKey:'bg',project:'Background'}]);
  const result=withProjects(groups,[{id:'a',name:'A'},{id:'b',name:'B'}]);
  assert.deepEqual(result.map(g=>[g.id,g.members.length,Boolean(g.project)]),[['a',0,true],['b',1,true],['bg',1,false]]);
});

test('closing a row targets its pane in split tabs, its tab otherwise, or the background terminal', () => {
  const panes=[{tab:'t1',pane:'p1',terminal:'a'},{tab:'t2',pane:'p2',terminal:'b'},{tab:'t2',pane:'p3',terminal:'c'},{tab:'t2',pane:'m',terminal:null}];
  assert.deepEqual(closeAction({address:'a',pane:'p1',tab:'t1'},panes),{command:'tab.close',args:{id:'t1'}});
  assert.deepEqual(closeAction({address:'b',pane:'p2',tab:'t2'},panes),{command:'pane.close',args:{pane:'p2'}});
  assert.deepEqual(closeAction({address:'kid',pane:null,tab:null},panes),{command:'terminal.kill',args:{terminal:'kid'}});
});
