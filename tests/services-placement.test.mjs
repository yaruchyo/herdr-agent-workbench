import test from 'node:test';
import assert from 'node:assert/strict';
import { placement, placementCommands, servicesVisible, inside, moved, SPOTS, columnOrder, placementFromOrder,
  fitHeights, columnBounds, BlockDrag, settleWeights } from '../mods/workbench-agents/services-placement.js';

// The Agents panel as the layout declares it, with optional overrides.
const tree = ({hidden = {}, active = 'agents-view', panelHidden = false} = {}) => ({id:'root', children:[
  {id:'agents-panel', active, hidden:panelHidden, children:[
    {id:'agents-view', children:['services-top', 'agents-list-view', 'services-middle', 'agent-history-view', 'services-bottom']
      .map(id => ({id, hidden: id in hidden ? hidden[id] : id.startsWith('services-')}))},
    {id:'services-view'},
  ]},
]});

test('unknown placements fall back to the rail', () => {
  assert.equal(placement('middle'), 'middle');
  assert.equal(placement(undefined), 'rail');
  assert.equal(placement('left'), 'rail');
});

test('a placement shows exactly its spot and leaves the Services page', () => {
  assert.deepEqual(placementCommands('rail', tree()), []);
  assert.deepEqual(placementCommands('middle', tree({active:'services-view'})), [
    ['layout.show', {id:'services-middle'}], ['layout.select', {stack:'agents-panel', child:'agents-view'}]]);
  const top = tree({hidden:{'services-top':false}});
  assert.deepEqual(placementCommands('bottom', top), [['layout.hide', {id:'services-top'}], ['layout.show', {id:'services-bottom'}]]);
  assert.deepEqual(placementCommands('rail', top), [['layout.hide', {id:'services-top'}]]);
  assert.deepEqual(placementCommands('top', top), []);
  assert.deepEqual(Object.keys(SPOTS), ['top', 'middle', 'bottom']);
});

test('only the Services view on screen counts as visible', () => {
  assert.equal(servicesVisible('rail', tree({active:'services-view'})), true);
  assert.equal(servicesVisible('rail', tree()), false);
  assert.equal(servicesVisible('rail', tree({active:'services-view', panelHidden:true})), false);
  const middle = tree({hidden:{'services-middle':false}});
  assert.equal(servicesVisible('middle', middle, 'middle'), true);
  assert.equal(servicesVisible('middle', middle, 'top'), false);
  assert.equal(servicesVisible('middle', tree({active:'services-view', hidden:{'services-middle':false}})), false);
});

test('the drag threshold matches agent rows and tabs, scaled by zoom', () => {
  assert.equal(moved({x:10, y:10}, {x:10, y:16}), false);
  assert.equal(moved({x:10, y:10}, {x:10, y:17}), true);
  assert.equal(moved({x:10, y:10}, {x:10, y:17}, 2), false);
  assert.equal(inside({x:5, y:5}, {x:0, y:0, width:5, height:5}), true);
  assert.equal(inside({x:6, y:5}, {x:0, y:0, width:5, height:5}), false);
});

test('agents and messages never part; order maps to a placement', () => {
  assert.deepEqual(columnOrder('middle'), ['agents', 'services', 'messages']);
  assert.deepEqual(columnOrder('rail'), ['agents', 'messages']);
  for (const p of ['top', 'middle', 'bottom', 'rail']) assert.equal(placementFromOrder(columnOrder(p)), p);
});

test('blocks keep their share of the column; Services keeps or takes its height', () => {
  assert.deepEqual(fitHeights(['agents', 'messages'], {agents:300, messages:200}, 500, 0, 150), {agents:300, messages:200});
  assert.deepEqual(fitHeights(['services', 'agents', 'messages'], {agents:300, messages:200}, 500, 0, 150),
    {services:150, agents:210, messages:140});
  assert.deepEqual(fitHeights(['agents', 'messages'], {agents:210, messages:140, services:150}, 500, 0, 0), {agents:300, messages:200});
  assert.deepEqual(columnBounds({a:{bounds:{x:10, y:0, width:100, height:50}}, b:{bounds:{x:10, y:50, width:100, height:70}}}),
    {x:10, y:0, width:100, height:120});
});

// A 100 px wide, 600 px tall column at (0,0) with the rail to its right, zoom 1.
const column = {x:0, y:0, width:100, height:600}, rail = {x:102, y:0, width:42, height:600};
const fromRail = () => new BlockDrag({from:'rail', start:{x:120, y:60}, grab:{x:24, y:18}, zoom:1, column,
  real:{agents:360, messages:240}, rail, iconTop:44, servicesHeight:180, gap:0});

test('from the rail the card starts as the icon and follows the pointer into its slot', () => {
  const drag = fromRail();
  drag.update({x:121, y:61});
  assert.equal(drag.active, false);
  const icon = drag.frame().find(c => c.id === 'services');
  assert.deepEqual([icon.icon, icon.left, icon.top, icon.width, icon.height], [true, 104, 44, 38, 36]);
  drag.update({x:110, y:80});           // still over the rail
  assert.equal(drag.target(), 'rail');
  drag.update({x:50, y:20});            // near the top of the column
  assert.equal(drag.target(), 'top');
  drag.update({x:50, y:330});           // past the middle of Agents
  assert.equal(drag.target(), 'middle');
  const cards = Object.fromEntries(drag.frame().map(c => [c.id, c]));
  assert.equal(cards.services.held, true);
  assert.equal(cards.services.top, 330 - 18);
  // Its neighbours open the slot: Agents above it, messages below it, sharing the rest.
  assert.deepEqual([cards.agents.top, cards.agents.height, cards.messages.top], [0, 252, 432]);
  drag.update({x:50, y:590});
  assert.equal(drag.target(), 'bottom');
  drag.update({x:400, y:300});          // outside: a release cancels
  assert.equal(drag.target(), null);
});

test('from a spot the card starts there and can go back to the rail', () => {
  const drag = new BlockDrag({from:'middle', start:{x:50, y:300}, grab:{x:20, y:10}, zoom:1, column,
    real:{agents:250, services:150, messages:200}, rail, iconTop:44, gap:0});
  assert.deepEqual(drag.frame().map(c => [c.id, c.top, c.height]), [['agents', 0, 250], ['services', 250, 150], ['messages', 400, 200]]);
  drag.update({x:50, y:310});
  assert.equal(drag.target(), 'middle');
  drag.update({x:50, y:5});
  assert.equal(drag.target(), 'top');
  drag.update({x:120, y:60});
  assert.equal(drag.target(), 'rail');
  // On the rail the others fill the column again and the card becomes the icon.
  const cards = Object.fromEntries(drag.frame().map(c => [c.id, c]));
  assert.deepEqual([cards.agents.height, cards.messages.top, cards.services.icon], [250 * 600 / 450, 250 * 600 / 450, true]);
  // Settled frames: the drop place, or back where it was.
  assert.deepEqual(drag.frame('bottom').map(c => [c.id, c.top, c.held]), [['agents', 0, false], ['messages', 250, false], ['services', 450, false]]);
  assert.deepEqual(settleWeights(drag.frame('bottom'), 'bottom'),
    [{id:'agents-list-view', weight:250}, {id:'agent-history-view', weight:200}, {id:'services-bottom', weight:150}]);
  assert.deepEqual(settleWeights(drag.frame('rail'), 'rail'), [{id:'agents-list-view', weight:333}, {id:'agent-history-view', weight:267}]);
});
