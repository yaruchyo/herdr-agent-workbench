import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentActions } from '../mods/workbench-agents/agent-actions.js';

function fixture(initial) {
  const state = {markers:initial, rows:[{address:'t1',pane:'p1',status:'idle'}, {address:'server/t1',pane:'remote/p1',status:'idle'}], writes:0, closed:[]};
  const create = () => createAgentActions({
    readMarkers:() => state.markers,
    writeMarkers:value => { state.markers=value; state.writes++; },
    findAgent:address => state.rows.find(row => row.address === address),
    closeTerminal:row => state.closed.push(row),
  });
  return {state, create, actions:create()};
}
const item = (actions, address, id='follow-up') => actions.itemsFor({address}).find(action => action.id === id);

test('stale actions preserve the latest other markers and apply an explicit value', () => {
  const {actions,state}=fixture();
  const mark=item(actions,'t1');
  item(actions,'server/t1').run();
  mark.run(); mark.run();
  assert.deepEqual(state.markers,{'t1':{waitingForIdle:false},'server/t1':{waitingForIdle:false}});
  assert.equal(state.writes,2);
  const clear=item(actions,'t1');
  state.markers={...state.markers,another:true};
  clear.run(); clear.run();
  assert.deepEqual(state.markers,{'server/t1':{waitingForIdle:false},another:true});
  assert.equal(state.writes,3);
});

test('markers survive view recreation, title/status changes and temporarily hidden rows', () => {
  const {actions,state,create}=fixture();
  item(actions,'t1').run();
  state.markers=JSON.parse(JSON.stringify(state.markers));
  state.rows=[];
  const restored=create();
  assert.equal(restored.isMarked('t1'),true);
  assert.equal(restored.isMarked('server/t1'),false);
  state.rows=[{address:'t1',title:'Renamed',status:'done'}];
  assert.equal(item(restored,'t1').label,'Clear “Continue later”');
  item(restored,'t1').run();
  assert.deepEqual(state.markers,{});
});

test('disappeared targets ignore menu actions; Close uses the current terminal target', () => {
  const {actions,state}=fixture();
  const mark=item(actions,'t1'), remove=item(actions,'t1','delete');
  assert.equal(remove.label,'Close');
  state.rows=state.rows.filter(row=>row.address!=='t1');
  mark.run(); remove.run();
  assert.equal(state.writes,0);
  assert.deepEqual(state.closed,[]);
  const moved={address:'t1',pane:'new-pane',tab:'new-tab'};
  state.rows.push(moved);
  remove.run();
  assert.deepEqual(state.closed,[moved]);
  assert.equal(state.writes,0);
});

test('missing or malformed saved state starts unmarked without writes during reads', () => {
  for (const initial of [undefined,null,[],true,'invalid',{'t1':'true'}]) {
    const {actions,state}=fixture(initial);
    assert.equal(actions.isMarked('t1'),false);
    assert.equal(item(actions,'t1').label,'Continue later');
    assert.equal(state.writes,0);
    item(actions,'t1').run();
    assert.deepEqual(state.markers,{'t1':{waitingForIdle:false}});
  }
});

test('a new request clears only its own bookmark, even through a separate rail instance', () => {
  const {actions,state,create}=fixture();
  item(actions,'t1').run();
  item(actions,'server/t1').run();
  const rail=create();
  for (const status of ['done','idle','blocked','error','unknown']) {
    rail.syncStatus([{address:'t1',status}]);
    assert.equal(actions.isMarked('t1'),true);
  }
  assert.equal(state.writes,2,'opening/viewing/status-only updates do not write');
  state.rows=[]; // The visible panel/project list is irrelevant to the rail.
  rail.syncStatus([{address:'t1',status:'working'}]);
  assert.equal(actions.isMarked('t1'),false);
  assert.equal(actions.isMarked('server/t1'),true);
  rail.syncStatus([{address:'t1',status:'idle'}]);
  rail.syncStatus([{address:'t1',status:'working'}]);
  assert.equal(state.writes,3,'completion must not restore the cleared bookmark');
});

test('marking during a run waits for that run to end before clearing on the next run', () => {
  const {actions,state,create}=fixture();
  state.rows[0].status='working';
  item(actions,'t1').run();
  const rail=create();
  rail.syncStatus(state.rows);
  rail.syncStatus([{address:'t1',status:'unknown'}]);
  rail.syncStatus([]);
  rail.syncStatus(state.rows);
  assert.equal(state.writes,1,'the current run and temporary disappearance keep the marker');
  state.rows[0].status='done';
  rail.syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),true);
  assert.equal(state.markers.t1.waitingForIdle,false);
  state.markers=JSON.parse(JSON.stringify(state.markers));
  state.rows[0].status='working';
  create().syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),false,'the next run clears after rail recreation too');
});

test('legacy bookmarks establish a baseline without clearing an already-running agent', () => {
  const {actions,state}=fixture({t1:true,'server/t1':true});
  state.rows[0].status='working';
  actions.syncStatus([{address:'t1',status:'unknown'}]);
  assert.equal(state.writes,0);
  actions.syncStatus(state.rows);
  assert.deepEqual(state.markers,{t1:{waitingForIdle:true},'server/t1':{waitingForIdle:false}});
  assert.equal(state.writes,1,'baseline changes are batched');
  actions.syncStatus(state.rows);
  assert.equal(state.writes,1);
  state.rows[0].status='idle';
  state.rows[1].status='working';
  actions.syncStatus(state.rows);
  assert.deepEqual(state.markers,{t1:{waitingForIdle:false}});
  state.rows[0].status='working';
  actions.syncStatus(state.rows);
  assert.deepEqual(state.markers,{});
});

test('manual clear and remark during a run capture a fresh phase', () => {
  const {actions,state}=fixture();
  item(actions,'t1').run();
  item(actions,'t1').run();
  state.rows[0].status='working';
  item(actions,'t1').run();
  actions.syncStatus(state.rows);
  assert.equal(state.markers.t1.waitingForIdle,true);
  state.rows[0].status='blocked';
  actions.syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),true);
  state.rows[0].status='working';
  actions.syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),false);
});

test('marking with unavailable status waits for a known baseline; errors can end a run', () => {
  const {actions,state}=fixture();
  state.rows[0].status='unknown';
  item(actions,'t1').run();
  actions.syncStatus(state.rows);
  assert.equal(state.markers.t1,true);
  state.rows[0].status='working';
  actions.syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),true);
  state.rows[0].status='error';
  actions.syncStatus(state.rows);
  state.rows[0].status='working';
  actions.syncStatus(state.rows);
  assert.equal(actions.isMarked('t1'),false);
});
