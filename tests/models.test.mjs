import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutWorkspaces, featureWorkspaces, workspaceSelection } from '../ui/workspace-model.js';
import { selectRepository, visibleRepositories } from '../ui/repository-model.js';
import { buildProjects, locationKey, orderedTabs, projectOrder } from '../mods/workbench-nav/model.js';
import { agentRows, agentTabs } from '../mods/workbench-agents/model.js';
import { TabDrag, TAB_MOTION } from '../mods/workbench-nav/tab-drag.js';
import './herdr-loader.mjs';
const {default:Navigation}=await import('../mods/workbench-nav/main.js');
const {default:Agents}=await import('../mods/workbench-agents/main.js');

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

test('selecting a checkout saves it and asks running services to follow', async () => {
  const {selectWorkspace} = await import('../ui/workspaces.js');
  const state = new Map([['agent-workbench.project','p'], ['agent-workbench.projects',[project]],
    ['agent-workbench.repositories',{p:{repositories:repos}}]]), calls = [];
  globalThis.testHerdr = {state, run:(...args) => calls.push(args)};
  const feature = checkoutWorkspaces(project, repos)[1];
  // Repository filters hide rows only; the request still carries every checkout.
  state.set('agent-workbench.git-filters', {p:{hidden:['b']}});
  assert.equal(selectWorkspace(feature.id), true);
  assert.equal(state.get('agent-workbench.workspace-selections').p, feature.id);
  assert.deepEqual(calls, [['workbench-agents.follow-worktree', {}]]);
  const request = state.get('agent-workbench.preview-requests').p;
  assert.deepEqual([request.root, request.workspace],
    ['/project', {name:feature.name, members:[['a', '/trees/feature/a'], ['b', '/trees/feature/b']]}]);
  assert.equal(selectWorkspace('checkout:missing'), false);
  assert.equal(calls.length, 1);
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

test('startup resolves core tab labels before panes and never flashes closed or ended agents',()=>{
  const program={agent:true,name:'Agent'};
  const catalog=[{id:'p',name:'Open',tabs:[{tab:'a'}]},{id:'closed',name:'Closed',tabs:[{tab:'b'}]}];
  const input={catalog,closedProjects:['closed'],machines:[{name:null,layout:'loading'}],agents:[],
    terminals:[{address:'live',state:'live',program,labels:{'herdr.tab':'a'}},
      {address:'hidden',state:'live',program,labels:{'herdr.tab':'b'}},
      {address:'helper',state:'live',program,parent:'hidden'}],panes:[],spaces:[]};
  const ids=()=>agentRows(input).map(r=>r.address);
  assert.deepEqual(ids(),[]);
  input.machines[0].layout='ready';assert.deepEqual(ids(),[],'layout readiness alone is not enough');
  input.spaces=[{id:'space',tabs:[{id:'a'},{id:'b'}]}];
  assert.deepEqual(ids(),['live'],'labels supply project ownership before panes');
  assert.equal(agentRows(input)[0].pane,null);
  input.agents=[{address:'stale',tab:'a',program},{address:'ended',tab:'a',program}];
  input.terminals.push({address:'ended',state:'exited',program});assert.deepEqual(ids(),['live']);
  input.panes=[{terminal:'live',tab:'a',pane:'pane-live'}];assert.equal(agentRows(input)[0].pane,'pane-live');
  input.terminals.push({address:'child',state:'live',program,parent:'live'});assert.deepEqual(ids(),['live','child']);
  input.terminals[0].state='exited';
  input.spaces[0].tabs=[];
  assert.deepEqual(ids(),['child'],'live helper remains owned while its parent is being reconciled');
  input.terminals.at(-1).state='exited';assert.deepEqual(ids(),[]);
  assert.deepEqual(withProjects([],catalog,['closed'],input.machines).map(g=>g.id),['p']);
  assert.deepEqual(withProjects([],catalog,['closed'],[{name:null,layout:'loading'}]),[]);
});

test('remote core labels are qualified and unavailable machines retain headings, not stale live agents',()=>{
  const program={agent:true,name:'Agent'},catalog=[{id:'local',name:'Local',tabs:[{tab:'same'}]},
    {id:'remote',on:'server',name:'Remote',tabs:[{tab:'server/same'}]}];
  const input={catalog,closedProjects:['local'],machines:[{name:null,layout:'ready'},{name:'server',layout:'ready'}],
    spaces:[{id:'s',machine:'server',tabs:[{id:'server/same'}]}],
    terminals:[{address:'server/t1',state:'live',program,labels:{'herdr.tab':'same'}}]};
  assert.equal(agentRows(input)[0].projectId,'remote');
  input.machines[1].layout='unavailable';assert.deepEqual(agentRows(input),[]);
  assert.deepEqual(withProjects([],catalog,input.closedProjects,input.machines).map(g=>g.id),['remote']);
  input.machines[1].layout='ready';assert.equal(agentRows(input)[0].projectId,'remote');
});

test('Navigation preserves startup ownership, defers unknown projects and ignores late closed tabs',()=>{
  const key=n=>'agent-workbench.'+n;
  const old={id:'known',name:'Known',root:'/p',on:null,worktrees:[{path:'/p',branch:'main'}],tabs:[{tab:'a',key:'old-key',root:'/p'}]};
  const remote={...old,id:'remote',on:'server',tabs:[{tab:'server/a'}]};
  const state=new Map([[key('catalog'),[old,remote]],[key('projects'),[old,remote]],[key('closed-projects'),['known']]]);
  globalThis.testHerdr={state,spaces:[],machines:[{name:null,layout:'loading'},{name:'server',layout:'unavailable'}],run(){}};
  const nav=Object.assign(Object.create(Navigation.prototype),{inventory:{},followTerminal(){},syncViews(){}});
  nav.publish([]);
  assert.deepEqual(state.get(key('catalog')).map(p=>p.tabs.length),[1,1]);
  testHerdr.machines[0].layout='ready';testHerdr.spaces=[{id:'s',tabs:[{id:'a'},{id:'new'}]}];
  const locations=[{tab:'a',space:'s',on:null,cwd:'/different/startup/folder',key:'new-key'},
    {tab:'new',space:'s',on:null,cwd:'/new',key:'new'}];
  nav.publish(locations);
  assert.equal(state.get(key('catalog'))[0].id,'known');
  assert.deepEqual(state.get(key('projects')).map(p=>p.id),['remote'],'no provisional duplicate for known/unknown tabs');
  nav.inventory.new={root:'/new',common:null,worktrees:[]};nav.publish(locations);
  assert.equal(state.get(key('projects')).length,2,'new project appears after identity is known');
  testHerdr.spaces[0].tabs=[{id:'new'}];nav.publish(locations);
  assert.deepEqual(state.get(key('catalog')).find(p=>p.id==='known').tabs,[],'late scan cannot resurrect closed tab');
  assert.equal(state.get(key('catalog')).find(p=>p.id==='remote').tabs.length,1);
});

test('Navigation coalesces structural sync and queued layout commands during repeated redraws',()=>{
  const key=n=>'agent-workbench.'+n,state=new Map([[key('projects'),[{id:'p',tabs:[{tab:'a'}]}]],[key('project'),'p']]);
  const root={id:'root',children:[{id:'projects',size:{px:70}},{id:'workspace-view',active:'welcome'},{id:'terminal-panel',active:'terminal-empty'}]};
  const calls=[],timers=[];
  globalThis.testHerdr={state,spaces:[{id:'s',tabs:[{id:'a'}]}],focused:{space:'s',tab:'a',pane:'pa'},
    window:{fullscreen:false},layout:root,run:(...args)=>calls.push(args)};
  const nav=Object.create(Navigation.prototype);
  nav.syncViews();nav.syncViews();nav.syncViews();assert.equal(calls.length,2,'one command per pending target');
  root.children[1].active='workspace';root.children[2].active='terminal-content';nav.syncViews();assert.equal(calls.length,2);
  testHerdr.focused.tab='gone';nav.syncViews();
  testHerdr.focused.tab='a';nav.syncViews();assert.equal(calls.at(-1)[1].child,'terminal-content','reverse supersedes queued target');
  let reconciles=0;nav.reconcileFocus=()=>reconciles++;
  const cx={timer:{after:(_ms,fn)=>{timers.push(fn);return{cancel(){}};}}};
  nav.queueFocusSync(cx);timers.shift()(cx);
  for(let i=0;i<100;i++)nav.queueFocusSync(cx);
  assert.equal(reconciles,1);assert.equal(timers.length,0);
  testHerdr.focused.pane='pb';nav.queueFocusSync(cx);timers.shift()(cx);assert.equal(reconciles,2);
});

import { withProjects, closeAction, projectGroups } from '../mods/workbench-agents/model.js';

test('Agents follows a project drag, restores on cancel and keeps the drop order',()=>{
  const ids=['A','B','C','D'],projects=ids.map(id=>({id,name:id,tabs:[]}));
  const state=new Map([['agent-workbench.projects',projects]]);
  globalThis.testHerdr={state,settings:{zoom:1},window:{active:true}};
  const nav=Object.assign(Object.create(Navigation.prototype),{role:'projects',handle:{focus(){},is_focused:()=>false}});
  const groups=projectGroups(['D1','C1','C2','B1','A1'].map(address=>({address,projectId:address[0]})));
  const chats=()=>withProjects(groups,state.get('agent-workbench.projects'),[],undefined,state.get('agent-workbench.project-order-preview'))
    .flatMap(g=>g.members.map(m=>m.address));
  const cx={notify(){}},bounds={x:0,y:0,width:400,height:30},event={position:{x:350,y:15},bounds,pressed_button:'left'};
  const move=()=>{
    nav.drag=new TabDrag({kind:'projects',project:null,id:'C',ids,widths:{A:100,B:100,C:100,D:100},gap:0,zoom:1,
      position:{x:250,y:15},grab:{x:50,y:15},bounds});
    nav.updateDrag(event,cx);
  };
  move();assert.deepEqual(chats(),['A1','B1','D1','C1','C2']);
  nav.cancelDrag(cx);assert.deepEqual(chats(),['A1','B1','C1','C2','D1']);
  move();nav.finishDrag(event,cx);
  assert.equal(state.get('agent-workbench.project-order-preview'),null);
  assert.deepEqual(chats(),['A1','B1','D1','C1','C2']);
});

test('every open project gets a heading in project order, fallback groups follow', () => {
  const groups=projectGroups([{address:'a',groupKey:'b',project:'B'},{address:'x',groupKey:'bg',project:'Background'}]);
  const result=withProjects(groups,[{id:'a',name:'A'},{id:'b',name:'B'}]);
  assert.deepEqual(result.map(g=>[g.id,g.members.length,Boolean(g.project)]),[['a',0,true],['b',1,true],['bg',1,false]]);
});

test('closing a row targets its pane in split tabs, its tab otherwise, or the background terminal', () => {
  const panes=[{tab:'t1',pane:'p1',terminal:'a'},{tab:'t2',pane:'p2',terminal:'b'},{tab:'t2',pane:'p3',terminal:'c'},{tab:'t2',pane:'m',terminal:null}];
  assert.deepEqual(closeAction({address:'a',pane:'p1',tab:'t1'},panes),{command:'tab.close',args:{id:'t1',confirmed:true}});
  assert.deepEqual(closeAction({address:'b',pane:'p2',tab:'t2'},panes),{command:'pane.close',args:{pane:'p2'}});
  assert.deepEqual(closeAction({address:'kid',pane:null,tab:null},panes),{command:'terminal.kill',args:{terminal:'kid'}});
});

test('vertical agent motion previews the same magnetic slots and springs as terminal tabs', t => {
  const key=n=>'agent-workbench.'+n;
  const project={id:'p',name:'Project',tabs:['a','shell','b','c'].map(tab=>({tab}))};
  const other={id:'q',name:'Other',tabs:[{tab:'d'}]};
  const panes=[['one','a'],['two','b'],['split','b'],['three','c'],['other','d']].map(([terminal,tab])=>({terminal,tab,pane:'pane-'+terminal}));
  const terminals=panes.map(p=>({address:p.terminal,state:'live',program:{agent:true,name:'Agent'}}));
  terminals.push({address:'helper',parent:'two',state:'live',program:{agent:true}});
  const state=new Map([[key('projects'),[project,other]],[key('catalog'),[project,other]],
    [key('project'),'p'],[key('history-terminal'),'one']]);
  const calls=[];
  const element=()=>{
    const node={styles:{},nodes:[],events:{},springs:{},transitions:{}};
    const e=new Proxy(node,{get:(target,k)=>k in target?target[k]:(...args)=>{
      if(k==='when'){if(args[0])args[1](e);}
      else if(k==='child')node.nodes.push(args[0]);
      else if(k==='children')node.nodes.push(...args[0]);
      else if(k==='spring')node.springs[args[0]]=args[1];
      else if(k==='transition')node.transitions[args[0]]=args[1];
      else if(k.startsWith('on_'))node.events[k+(typeof args[0]==='string'?':'+args[0]:'')]=args.at(-1);
      else node.styles[k]=args[0];
      return e;
    }});
    return e;
  };
  globalThis.testHerdr={state,panes,terminals,agents:[],settings:{zoom:1},window:{active:true},
    spaces:[{id:'space',tabs:[...project.tabs,...other.tabs].map(t=>({id:t.tab}))}],run:(...args)=>calls.push(args),element};
  let offset=0;
  const view=Object.assign(Object.create(Agents.prototype),{menuFocus:{focus(){},is_focused:()=>false},isOpen:()=>true,
    actions:{isMarked:()=>false},agentScroll:{offset:()=>({y:offset})}});
  const nav=Object.create(Navigation.prototype),cx={notify(){},stop_propagation(){}};
  const press=(y=100)=>({position:{x:150,y:y+15},local_position:{x:50,y:15},bounds:{x:100,y,width:200,height:30},button:'left'});
  const move=y=>({position:{x:150,y},pressed_button:'left',bounds:{x:100,y:80,width:200,height:250}});
  const row=id=>view.rows().find(r=>r.address===id),ids=()=>view.rows().map(r=>r.address);
  const render=()=>view.agentStrip({id:'p',members:view.rows().filter(a=>a.projectId==='p')},a=>view.row(a));
  const motions=()=>new Map(render().nodes.filter(n=>n.styles.id?.startsWith('agent-motion-')).map(n=>[n.styles.id.slice(13),n]));
  const before=motions();assert.equal(before.get('two').styles.top,30);
  const positions=()=>Object.fromEntries([...motions()].map(([id,n])=>[id,n.styles.top]));
  assert.deepEqual(positions(),{one:0,two:30,helper:60,split:90,three:120});
  view.startDrag(row('one'),press(),cx);
  assert.equal(view.drag.axis,'vertical');assert.deepEqual(view.drag.widths,{a:30,b:90,c:30});
  const horizontal=new TabDrag({kind:'terminals',id:'a',project:'p',ids:['a','b','c'],widths:{a:30,b:90,c:30},
    gap:0,zoom:1,position:{x:115,y:150},grab:{x:15,y:50},bounds:{x:100,y:100,width:150,height:200},itemHeight:200});
  for(const y of [121,180,183,197,210]) {
    view.updateDrag(move(y),cx);horizontal.update({x:y,y:150});
    assert.deepEqual(view.drag.order,horizontal.order);
    assert.equal(view.drag.left,horizontal.left);
  }
  assert.deepEqual(view.drag.order,['b','a','c']);
  assert.equal(state.get(key('tab-order')),undefined,'preview does not persist before release');
  assert.deepEqual(positions(),{two:0,helper:30,split:60,three:120,one:95});
  for(const [id,n] of motions()) {
    assert.equal(n.styles.id,before.get(id).styles.id,'same native element through idle and drag');
    assert.deepEqual(n.springs.top,id==='one'?TAB_MOTION.follow:TAB_MOTION.settle);
    assert.equal(n.styles.opacity,1);
  }
  assert(render().nodes.some(n=>n.styles.id==='agent-insertion'));
  view.finishDrag({...move(210),button:'left'},cx);
  assert.deepEqual(calls,[['workbench-nav.move-terminal']]);
  assert.equal(motions().get('one').styles.top,90,'landing keeps preview while Navigation command is queued');
  assert.deepEqual(motions().get('one').springs.top,TAB_MOTION.settle);
  // The old click handler must not switch sessions after a drag release.
  before.get('one').nodes[0].events.on_click();assert.equal(calls.length,1);
  nav.command('move-terminal',cx);
  view.landing=null;
  assert.deepEqual(state.get(key('tab-order')).p,['shell','b','a','c']);
  assert.deepEqual(ids(),['two','helper','split','one','three','other']);
  assert.equal(motions().get('one').styles.top,90);
  assert.equal(state.get(key('history-terminal')),'one');
  nav.saveTerminalOrder('p',['a','shell','b','c']);assert.equal(motions().get('two').styles.top,30);

  // Use scrolled group coordinates and move a split-tab block by any member.
  view.startDrag(row('split'),press(190),cx);assert.equal(view.drag.origin.y,100);assert.equal(view.drag.grab.y,75);
  offset=40;view.updateDrag(move(135),cx);assert.equal(view.drag.bounds.y,60);assert.equal(view.drag.left,0);
  assert.deepEqual(view.drag.order,['b','a','c']);view.cancelDrag(cx);offset=0;
  assert.equal(motions().get('two').styles.top,30,'cancel returns to saved slots with settle springs');

  // A click opens exactly once, helpers stay non-draggable, stale/outside drops cancel.
  calls.length=0;
  view.startDrag(row('one'),press(),cx);view.finishDrag({...move(115),button:'left'},cx);
  motions().get('one').nodes[0].events.on_click();assert.deepEqual(calls,[['workbench-nav.open-agent']]);
  view.startDrag(row('helper'),press(160),cx);assert.equal(view.drag,null);
  calls.length=0;
  view.startDrag(row('one'),press(),cx);view.updateDrag(move(210),cx);view.finishDrag({...move(360),button:'left'},cx);
  assert.deepEqual(calls,[]);
  view.startDrag(row('one'),press(),cx);nav.saveTerminalOrder('p',['c','a','shell','b']);
  view.finishDrag({...move(210),button:'left'},cx);assert.deepEqual(calls,[]);
  view.startDrag(row('one'),press(130),cx);view.updateDrag({...move(180),pressed_button:undefined},cx);assert.equal(view.drag,null);
  view.startDrag(row('one'),press(130),cx);testHerdr.settings.zoom=2;
  view.finishDrag({...move(210),button:'left'},cx);assert.equal(view.drag,null);testHerdr.settings.zoom=1;
  calls.length=0;
  state.set(key('move-terminal-request'),{project:'p',from:'a',target:'c',after:true,order:['a','shell','b','c']});
  nav.command('move-terminal',cx);assert.deepEqual(state.get(key('tab-order')).p,['c','a','shell','b']);

  // Closing a middle chat moves its trailing rows and the next heading together.
  const clock=t.mock.method(Date,'now',()=>1000);
  const full=render();
  terminals.find(t=>t.address==='one').state='finished';
  const shorter=render();
  assert.equal(full.styles.h-shorter.styles.h,30);
  assert.deepEqual(shorter.transitions.height,{duration:350,easing:'ease-out'});
  assert.deepEqual(positions(),{three:0,two:30,helper:60,split:90});
  for(const n of motions().values()) {
    assert.deepEqual(n.transitions.top,shorter.transitions.height);
    assert.equal(n.springs.top,undefined);
  }
  clock.mock.mockImplementation(()=>1351);
  nav.saveTerminalOrder('p',['b','a','shell','c']);
  assert.deepEqual(motions().get('three').springs.top,TAB_MOTION.settle);
  view.startDrag(row('three'),press(190),cx);view.updateDrag(move(120),cx);
  assert.deepEqual(motions().get('three').springs.top,TAB_MOTION.follow);
});

test('vertical TabDrag retains horizontal magnetic behavior at different zooms',()=>{
  for(const zoom of [0.75,1,1.1,2]) {
    const base={kind:'terminals',id:'a',project:'p',ids:['a','b','c'],widths:{a:30,b:60,c:30},gap:0,zoom,itemHeight:200};
    const horizontal=new TabDrag({...base,position:{x:15*zoom,y:50*zoom},grab:{x:15,y:50},bounds:{x:0,y:0,width:120*zoom,height:200*zoom}});
    const vertical=new TabDrag({...base,axis:'vertical',position:{x:50*zoom,y:15*zoom},grab:{x:50,y:15},bounds:{x:0,y:0,width:200*zoom,height:120*zoom}});
    for(const p of [20,45,65,100,80,40,10]) {
      horizontal.update({x:p*zoom,y:50*zoom});vertical.update({x:50*zoom,y:p*zoom});
      assert.deepEqual(vertical.order,horizontal.order);assert.equal(vertical.left,horizontal.left);
    }
  }
});
