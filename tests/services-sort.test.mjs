import test from 'node:test';
import assert from 'node:assert/strict';
import './herdr-loader.mjs';
const { ServicesSort } = await import('../mods/workbench-agents/services-sort.js');
import { serviceScope, orderedServiceProjects, mergeServiceOrder } from '../mods/workbench-agents/services-order.js';
import { serviceBlocks, serviceRows } from '../mods/workbench-agents/services-model.js';
import { TAB_MOTION, TabDrag } from '../mods/workbench-agents/tab-drag.js';
const {default:Agents} = await import('../mods/workbench-agents/main.js');

function element() {
  const node = {styles:{}, nodes:[], events:{}, springs:{}};
  const e = new Proxy(node, {get:(target, key) => key in target ? target[key] : (...args) => {
    if (key === 'when') { if (args[0]) args[1](e); }
    else if (key === 'child') node.nodes.push(args[0]);
    else if (key === 'children') node.nodes.push(...args[0]);
    else if (key === 'spring') node.springs[args[0]] = args[1];
    else if (key.startsWith('on_')) node.events[key + (typeof args[0] === 'string' ? ':' + args[0] : '')] = args.at(-1);
    else node.styles[key] = args[0];
    return e;
  }});
  return e;
}
const find = (node, id) => node?.styles?.id === id ? node : (node?.nodes || []).map(n => find(n, id)).find(Boolean);

function fixture(zoom = 1) {
  const saved = {}, writes = [], commands = [], cx = {notify(){}, stop_propagation(){}};
  globalThis.testHerdr = {state:new Map(), settings:{zoom}, window:{active:true}, element, run:(...args) => commands.push(args)};
  let offset = 0, visible = true, blocked = false;
  const sorter = Object.assign(Object.create(ServicesSort.prototype), {
    scopes:new Map(), heights:new Map(), drag:null,
    scroll:{offset:() => ({y:offset})}, focus:{focus(){}, is_focused:() => false},
    read:scope => saved[scope], write:(scope, value) => { saved[scope] = value; writes.push([scope, value]); },
    visible:() => visible, blocked:() => blocked,
  });
  const add = (key, ids, heights, y = 0) => {
    sorter.sync([...sorter.scopes].map(([key, s]) => ({key, ids:s.ids})).filter(s => s.key !== key).concat({key, ids}), cx);
    ids.forEach((id, i) => sorter.measure(key, id, heights[i], cx));
    sorter.scopes.get(key).bounds = {x:10*zoom, y:y*zoom, width:300*zoom, height:heights.reduce((a,b) => a+b, 0)*zoom};
  };
  const move = (y, x = 30) => ({position:{x:x*zoom, y:y*zoom}, pressed_button:'left',
    bounds:{x:10*zoom, y:0, width:300*zoom, height:600*zoom}});
  const press = (key, id, y) => sorter.start(key, id, move(y), cx);
  const render = key => sorter.strip(key, sorter.scopes.get(key).ids.map(id => ({id})), item => element().child(item.id));
  return {sorter, saved, writes, commands, cx, add, press, move, render,
    scroll:y => { offset=y; }, hide:() => { visible=false; }, block:() => { blocked=true; }};
}

test('visible reorder preserves stopped slots, rejects foreign ids and is scoped to project/group', () => {
  assert.deepEqual(mergeServiceOrder(['api','offline','web'], ['api','web'], ['web','api']), ['web','offline','api']);
  assert.deepEqual(mergeServiceOrder(undefined, ['a','b'], ['b','a']), ['b','a']);
  assert.equal(mergeServiceOrder([], ['a','b'], ['a','foreign']), null);
  assert.equal(mergeServiceOrder([], ['a','b'], ['a','a']), null);
  assert.notEqual(serviceScope('p'), serviceScope('p', 'app'));
  assert.notEqual(serviceScope('p', 'app'), serviceScope('q', 'app'));
});

test('groups and independent servers order together; stopped rows and groups return to saved positions', () => {
  const stack = {key:'s', project:'/p', services:[
    ...['api','web'].map(name => ({name, group:'App', state:'ready'})),
    {name:'crm', group:'', state:'ready'}, {name:'marketing', group:'', state:'ready'},
    {name:'worker', group:'Jobs', state:'ready'},
  ].map((s, i) => ({...s, port:8000+i, cwd:'/p', url:`http://localhost:${8000+i}`, terminal:'t'+i}))};
  const config = {catalog:[{id:'p', name:'Project', root:'/p'}]};
  const saved = {
    [serviceScope('p')]:['service:s/crm','group:s/jobs','group:s/app','service:s/marketing'],
    [serviceScope('p', 'group:s/app')]:['s/web','s/api'],
  };
  const projects = () => orderedServiceProjects(serviceBlocks(serviceRows([], [stack], config), [stack]), saved);
  let blocks = projects()[0].blocks;
  assert.deepEqual(blocks.map(b => b.id), saved[serviceScope('p')]);
  assert.deepEqual(blocks.find(b => b.group === 'App').members.map(s => s.name), ['web','api']);
  stack.services.find(s => s.name === 'crm').state = 'stopped';
  stack.services.find(s => s.name === 'worker').state = 'stopped';
  const scope = serviceScope('p'), ids = projects()[0].blocks.map(b => b.id);
  saved[scope] = mergeServiceOrder(saved[scope], ids, [...ids].reverse());
  stack.services.find(s => s.name === 'crm').state = 'ready';
  stack.services.find(s => s.name === 'worker').state = 'ready';
  assert.deepEqual(projects()[0].blocks.map(b => b.id),
    ['service:s/crm','group:s/jobs','service:s/marketing','group:s/app']);
  // New views/restarts read the same persisted data, and new members append.
  stack.services.push({...stack.services[2], name:'new'});
  assert.equal(projects()[0].blocks.at(-1).id, 'service:s/new');
});

test('expanded rows use tab targets and identical native springs at multiple zooms', () => {
  for (const zoom of [0.75,1,1.1,2]) {
    const f = fixture(zoom), key = serviceScope('p', 'App');
    f.add(key, ['api','web','worker'], [120,30,60], 50);
    f.press(key, 'api', 60);
    const original = f.render(key), firstId = original.nodes[0].styles.id;
    const horizontal = new TabDrag({kind:'terminals', id:'api', project:key, ids:['api','web','worker'],
      widths:{api:120,web:30,worker:60}, gap:0, zoom, position:{x:60*zoom,y:30*zoom}, grab:{x:10,y:20},
      bounds:{x:50*zoom,y:10*zoom,width:210*zoom,height:300*zoom}, itemHeight:300});
    for (const y of [64,80,110,145]) {
      f.sorter.update(f.move(y), f.cx); horizontal.update({x:y*zoom,y:30*zoom});
      assert.deepEqual(f.sorter.drag.order, horizontal.order);
      assert(Math.abs(f.sorter.drag.left - horizontal.left) < 0.0001);
    }
    assert.equal(f.writes.length, 0);
    const moving = f.render(key).nodes.find(n => n.styles.id === firstId);
    assert.deepEqual(moving.springs.top, TAB_MOTION.follow);
    assert.equal(moving.styles.opacity, 1);
    f.sorter.finish({...f.move(145), button:'left'}, f.cx);
    assert.deepEqual(f.saved[key], ['web','worker','api']);
    const settled = f.render(key).nodes.find(n => n.styles.id === firstId);
    assert.deepEqual(settled.springs.top, TAB_MOTION.settle);
    assert.equal(settled.styles.top, 90);
    assert.deepEqual(f.commands, [], 'reordering never invokes server lifecycle commands');
  }
});

test('whole expanded groups move as one item; inner movement leaves outer order alone', () => {
  const f = fixture(), outer = serviceScope('p'), inner = serviceScope('p','App');
  f.add(outer, ['App','crm','Jobs'], [240,30,100], 50);
  f.add(inner, ['api','web'], [120,60], 80);
  f.press(inner, 'api', 90); f.sorter.finish({...f.move(240),button:'left'}, f.cx);
  assert.deepEqual(f.saved[inner], ['web','api']);
  assert.equal(f.saved[outer], undefined);
  f.press(outer, 'App', 60); f.sorter.finish({...f.move(260),button:'left'}, f.cx);
  assert.deepEqual(f.saved[outer], ['crm','Jobs','App']);
  assert.deepEqual(f.saved[inner], ['web','api']);
});

test('outside drops, Escape, stopped items, regrouping, new sizes and zoom changes cancel', () => {
  for (const reason of ['outside','escape','removed','regroup','size','zoom','hidden','blocked','focus']) {
    const f = fixture(), scope = serviceScope('p','App');
    f.add(scope, ['a','b'], [30,50]); f.press(scope,'a',10); f.sorter.update(f.move(70),f.cx);
    if (reason === 'outside') f.sorter.finish({...f.move(70,330),button:'left'},f.cx);
    if (reason === 'escape') f.sorter.viewportElement(element()).events.on_key_down({key:'escape'},f.cx);
    if (reason === 'removed') f.sorter.sync([{key:scope,ids:['b']}],f.cx);
    if (reason === 'regroup') f.sorter.sync([{key:serviceScope('q','Other'),ids:['a','b']}],f.cx);
    if (reason === 'size') f.sorter.measure(scope,'b',90,f.cx);
    if (reason === 'zoom') testHerdr.settings.zoom = 2;
    if (reason === 'hidden') f.hide();
    if (reason === 'blocked') f.block();
    if (reason === 'focus') testHerdr.window.active = false;
    f.sorter.finish({...f.move(70),button:'left'},f.cx);
    assert.equal(f.writes.length,0,reason);
    assert.equal(f.sorter.drag,null,reason);
  }
});

test('scroll-adjusted coordinates and fresh bounds are used for drops', () => {
  const f=fixture(), scope=serviceScope('p','App');
  f.add(scope,['a','b','c'],[30,30,30],100);
  f.press(scope,'a',110); f.scroll(40); f.sorter.update(f.move(118),f.cx);
  assert.equal(f.sorter.drag.bounds.y,60);
  assert.deepEqual(f.sorter.drag.order,['b','a','c']);
  f.sorter.finish({...f.move(118),button:'left'},f.cx);
  assert.deepEqual(f.saved[scope],['b','a','c']);
  f.sorter.viewportElement(element()).events.on_scroll_wheel({},f.cx);
  f.press(scope,'b',70); assert.equal(f.sorter.drag,null,'wait for fresh bounds after scrolling');
});

test('the existing row and title drag; plain clicks still open and unfold', () => {
  const f=fixture(), scope=serviceScope('p','App'); f.add(scope,['api','web'],[30,30]);
  const view = Object.assign(Object.create(Agents.prototype), {expanded:new Set(), serviceBusy:null,
    serviceSort:f.sorter, openService:url => f.commands.push(url)});
  const row = {key:'s/api', state:'ready', label:'API', urls:['http://localhost:8000']};
  const header = view.managedRow(row, (event,cx) => f.sorter.start(scope,'api',event,cx));
  let stopped = 0; const cx={...f.cx,stop_propagation(){ stopped++; }};
  const name=find(header,'service-s/api-name');
  assert.equal(name.events['on_mouse_down:left'],undefined,'title press bubbles to the row');
  assert.equal(find(header,`services-grip-${f.sorter.sizeKey(scope,'api')}`),undefined);
  header.events['on_mouse_down:left'](f.move(10),cx);
  f.sorter.finish({...f.move(10),button:'left'},cx);
  name.events.on_click({},cx);
  assert.deepEqual(f.commands,['http://localhost:8000']); assert.equal(view.expanded.size,0);
  header.events['on_mouse_down:left'](f.move(10),cx);
  f.sorter.finish({...f.move(10),button:'left'},cx);
  header.events.on_click({},cx); assert(view.expanded.has(row.key),'row or chevron click unfolds');
  view.expanded.clear(); f.commands.length=0;
  header.events['on_mouse_down:left'](f.move(10),cx);
  f.sorter.update(f.move(50),cx);
  assert(f.sorter.dragged);
  name.events.on_click({},cx); // Also safe if click arrives before the passive release.
  f.sorter.finish({...f.move(50),button:'left'},cx);
  name.events.on_click({},cx); header.events.on_click({},cx);
  assert.equal(view.expanded.size,0); assert.deepEqual(f.commands,[]);
  assert.deepEqual(f.saved[scope],['web','api']);
  // Next ordinary press clears the drag marker, exactly like agent rows.
  header.events['on_mouse_down:left'](f.move(40),cx);
  f.sorter.finish({...f.move(40),button:'left'},cx);
  name.events.on_click({},cx); assert.deepEqual(f.commands,['http://localhost:8000']);
  assert(stopped>0);
});

test('group header drags without folding or following its link; action buttons stay independent', () => {
  const f=fixture(), scope=serviceScope('p'); f.add(scope,['app','crm'],[32,34]);
  const view=Object.assign(Object.create(Agents.prototype), {serviceSort:f.sorter,collapsed:new Set(['app']),
    serviceBusy:null,openService:url=>f.commands.push(url),serviceAction:()=>f.commands.push('action')});
  const group={id:'app',name:'App',group:'App',total:1,running:1,stopped:0,root:'/p',members:[{urls:['http://localhost:8000']}]};
  const render=()=>view.serviceBlock(group,'p',(event,cx)=>f.sorter.start(scope,'app',event,cx));
  const block=render(), header=find(block,'service-block-app'), name=find(block,'service-block-name-app');
  header.events['on_mouse_down:left'](f.move(10),f.cx);
  f.sorter.finish({...f.move(50),button:'left'},f.cx);
  header.events.on_click({},f.cx); name.events.on_click({},f.cx);
  assert(view.collapsed.has('app')); assert.deepEqual(f.commands,[]);
  assert.deepEqual(f.saved[scope],['crm','app']);
  // Starting on a control never bubbles a press into the group drag handler.
  const restart=find(block,'app-restart'); let stopped=false;
  restart.events['on_mouse_down:left']({}, {...f.cx,stop_propagation(){stopped=true;}});
  assert(stopped); assert.equal(f.sorter.drag,null);
  restart.events.on_click({},f.cx); assert.deepEqual(f.commands,['action']);
});

test('cancelled and outside title drags suppress clicks; single rows remain clickable', () => {
  for(const outcome of ['cancel','outside']) {
    const f=fixture(), scope=serviceScope('p'); f.add(scope,['a','b'],[30,30]);
    f.press(scope,'a',10); f.sorter.update(f.move(50),f.cx);
    if(outcome==='cancel')f.sorter.cancel(f.cx);
    else f.sorter.finish({...f.move(50,400),button:'left'},f.cx);
    assert(f.sorter.dragged); assert.equal(f.writes.length,0);
    f.add(scope,['b'],[30]); f.press(scope,'b',10);
    assert.equal(f.sorter.drag,null); assert.equal(f.sorter.dragged,false);
  }
});
