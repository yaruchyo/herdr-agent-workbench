import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { commitMessage } = await import('../mods/workbench-git/commit-message.js');
const { changeEdits } = await import('../mods/workbench-git/change-edits.js');
const { reviewComments } = await import('../mods/workbench-git/review-comments.js');

function context() {
  const tasks=[];
  const cx={notify(){},stop_propagation(){},spawn(fn){const task=fn(cx);tasks.push(task);return task;}};
  return {cx,finish:()=>Promise.all(tasks)};
}
function setup() {
  globalThis.testHerdr={state:new Map([['agent-workbench.project','p']]),settings:{zoom:1},window:{active:true}};
}

test('message resizing persists only on release and retains preferred height in short panels', () => {
  setup(); const {cx}=context(),host=Object.assign({treeFocus:{focus(){}}},commitMessage);
  const key='agent-workbench.commit-message-height';
  host.measureMessageArea({width:300,height:700},cx);
  host.startMessageResize({position:{y:600}},cx);
  host.moveMessageResize({position:{y:480},pressed_button:'left'},cx);
  assert.equal(host.commitMessageHeight(),152);assert.equal(testHerdr.state.has(key),false);
  host.finishMessageResize({position:{y:470}},cx);assert.equal(testHerdr.state.get(key),162);
  host.measureMessageArea({width:300,height:250},cx);
  assert.equal(host.commitMessageHeight(),120);assert.equal(testHerdr.state.get(key),162);
  host.measureMessageArea({width:300,height:700},cx);assert.equal(host.commitMessageHeight(),162);
});

test('message drag uses zoom and cancels on stale project, size, window or release', () => {
  for(const reason of ['project','zoom','inactive','release','resize']) {
    setup(); testHerdr.settings.zoom=2;
    const {cx}=context(),host=Object.assign({treeFocus:{focus(){}}},commitMessage);
    host.measureMessageArea({width:600,height:1400},cx);
    host.startMessageResize({position:{y:600}},cx);
    host.moveMessageResize({position:{y:400},pressed_button:'left'},cx);
    assert.equal(host.commitMessageHeight(),132);
    if(reason==='project')testHerdr.state.set('agent-workbench.project','other');
    if(reason==='zoom')testHerdr.settings.zoom=1;
    if(reason==='inactive')testHerdr.window.active=false;
    if(reason==='resize')host.measureMessageArea({width:600,height:1000},cx);
    else host.moveMessageResize({position:{y:400},pressed_button:reason==='release'?null:'left'},cx);
    assert.equal(host.messageSizeDrag,null,reason);
    assert.equal(testHerdr.state.has('agent-workbench.commit-message-height'),false);
  }
});

test('review drafts retain unsaved input and edit existing comments without duplicating them', () => {
  setup();const {cx}=context();
  const host=Object.assign({reviewKey:'repo',comments:[],openFiles:new Map(),keyIndex:new Map(),
    commentInput:{set_value(){},focus(){}},scroll:{scroll_to_item(){}},rebuild(){},saveComments(list){this.comments=list;}},reviewComments);
  host.openDraft({path:'a',side:'R',line:1},cx);host.commentText=' unsaved ';
  host.openDraft({path:'b',side:'R',line:2},cx);assert.equal(host.draft.path,'a');
  host.saveDraft(cx);assert.equal(host.comments[0].text,'unsaved');
  const id=host.comments[0].id;
  host.openDraft(host.comments[0],cx);host.commentText='updated';host.saveDraft(cx);
  assert.equal(host.comments.length,1);assert.equal(host.comments[0].id,id);
  host.deleteComment(id,cx);assert.equal(host.comments.length,0);
});

test('failed review delivery retains comments; successful delivery focuses the captured agent', async () => {
  setup();const {cx,finish}=context(),calls=[];
  testHerdr.run=(...args)=>calls.push(args);testHerdr.hc=async()=>({code:1,stderr:'unavailable'});
  const host=Object.assign({root:'/checkout',branch:'feature',order:['a'],comments:[{id:'c',path:'a',text:'fix'}],
    noteInput:{value:()=>'',set_value(){}},saveComments(list){this.comments=list;}},reviewComments);
  host.send({address:'target'},cx);await finish();
  assert.equal(host.comments.length,1);assert.match(host.sendError,/unavailable/);assert.equal(calls.length,0);
  testHerdr.hc=async args=>{assert.equal(args[1],'target');assert.match(args[2],/\/checkout/);return {code:0};};
  host.send({address:'target'},cx);await finish();
  assert.equal(host.comments.length,0);assert.deepEqual(calls,[['agent.focus',{terminal:'target'}]]);
});

test('change edits keep captured checkout and undo record when selection moves mid-operation', async () => {
  setup();const {cx,finish}=context();let release;const gate=new Promise(resolve=>{release=resolve;}),calls=[];
  const host=Object.assign({root:'/original',on:'remote',reviewKey:'original',histories:new Map(),selected:'key',
    matchesReview:()=>true,refresh(){},editorCall:async(request,root,on)=>{calls.push({request,root,on});await gate;return {record:'undo-record'};},
    workspace:{file:()=>({member:{cwd:'/original'},rawPath:'a'})}},changeEdits);
  host.editorCall=async(request,root,on)=>{calls.push({request,root,on});await gate;return {record:'undo-record'};};
  host.performEdit({action:'rollback',files:[{path:'key',token:'captured'}]},'Restored',cx);
  host.root='/new';host.reviewKey='new';release();await finish();
  assert.equal(calls[0].root,'/original');assert.equal(calls[0].on,'remote');
  assert.deepEqual(calls[0].request.files,[{path:'a',token:'captured'}]);
  assert.deepEqual(host.histories.get('original').undo,['undo-record']);assert.equal(host.busy,false);
});

test('stale diff reads cannot replace the newly selected file and staged blocks cannot revert', async () => {
  setup();const {cx}=context();let release;
  const host=Object.assign({root:'/repo',selected:'a',on:null,detailRequest:0,details:new Map(),
    reviewLocation:()=>({cwd:'/repo'}),performEdit:()=>assert.fail('staged view is read-only')},changeEdits);
  host.editorCall=()=>new Promise(resolve=>{release=resolve;});
  const loading=host.loadDetail('a',cx);host.selected='b';release({token:'old'});await loading;
  assert.equal(host.details.size,0);assert.equal(host.detailLoading,false);
  host.details.set('b',{stagedView:true});host.performEdit=()=>assert.fail('staged view is read-only');
  host.revertBlock({path:'b',block:0},cx);
});
