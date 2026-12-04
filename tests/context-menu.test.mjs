import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.testHerdr = {settings:{zoom:1.25}, state:new Map()};
const { createContextMenu } = await import('../ui/context-menu.js');

// Anchoring is native; the live fixture checks the rendered coordinates.
test('only the press that opened the menu places it, once', () => {
  const menu = createContextMenu(2), events = [];
  const cx = {stop_propagation:()=>events.push('stop'), notify:()=>events.push('notify')};
  menu.position({position:{x:900,y:400},local_position:{x:250,y:125}}, cx);
  assert.deepEqual(events, [], 'nothing is pending before a row opens the menu');
  menu.open({position:{x:900,y:400}});
  menu.position({position:{x:10,y:10},local_position:{x:50,y:50}}, cx);
  assert.deepEqual(events, [], 'another press cannot move the pending menu');
  menu.position({position:{x:900,y:400}}, cx);
  assert.deepEqual(events, [], 'a press without panel coordinates is ignored');
  menu.position({position:{x:900,y:400},local_position:{x:250,y:125}}, cx);
  assert.deepEqual(events, ['stop','notify']);
  menu.position({position:{x:900,y:400},local_position:{x:0,y:0}}, cx);
  assert.equal(events.length, 2, 'the same press is consumed once');
  menu.open();
  menu.position({position:{x:900,y:400},local_position:{x:0,y:0}}, cx);
  assert.equal(events.length, 2, 'keyboard opens have no pending press');
});
