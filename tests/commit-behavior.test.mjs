import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { commitMessage } = await import('../mods/workbench-git/commit-message.js');
const { changeEdits } = await import('../mods/workbench-git/change-edits.js');
const { reviewComments } = await import('../mods/workbench-git/review-comments.js');
const {default:GitUi} = await import('../mods/workbench-git/main.js');

function context() {
  const tasks=[];
  const cx={notify(){},stop_propagation(){},spawn(fn){const task=fn(cx);tasks.push(task);return task;}};
  return {cx,finish:()=>Promise.all(tasks)};
}
function setup() {
  globalThis.testHerdr={state:new Map([['agent-workbench.project','p']]),settings:{zoom:1},window:{active:true}};
}

test('Rollback follows checkmarks across checkouts and rejects a changed confirmation', async () => {
  setup();const {cx,finish}=context(),writes=[];
  const files=['none','all','some','all'].map((staged,i)=>({staged,path:String(i),rawPath:'same.txt',member:{cwd:`/repo${i}`}}));
  const host={...changeEdits,files,selected:'0',highlighted:new Set(['0']),histories:new Map(),matchesReview:()=>true,refresh(){},
    async editorCall(req,root){
      if(req.action==='prepare')return {files:req.paths.map(path=>({path,token:root}))};
      writes.push([root,req.files[0].token]);return {record:root};
    }};
  host.askRollback(cx);await finish();assert.deepEqual(host.rollbackDialog.paths,['1','3']);
  files[1].staged='none';host.confirmRollback(host.rollbackDialog,cx);await finish();assert.deepEqual(writes,[]);
  files[1].staged='all';host.askRollback(cx);await finish();host.confirmRollback(host.rollbackDialog,cx);await finish();
  assert.deepEqual(writes,[['/repo1','/repo1'],['/repo3','/repo3']]);assert.deepEqual(host.history(':/repo3').undo,['/repo3']);
});

test('Commit pages keep all changes, navigate across pages, and stage full groups', () => {
  setup();const {cx}=context(),scrolled=[],staged=[];
  const project={id:'p',root:'/repo'},member={repository:'r',cwd:'/repo',name:'repo',branch:'main'};
  testHerdr.state.set('agent-workbench.projects',[project]);
  testHerdr.state.set('agent-workbench.repositories',{p:{repositories:[{id:'r',root:'/repo',name:'repo',worktrees:[{path:'/repo',branch:'main'}]}]}});
  const files=Array.from({length:9000},(_,i)=>({path:`key-${i}`,rawPath:`src/file-${String(i).padStart(5,'0')}.txt`,member,untracked:true,staged:i===8999?'all':'none',status:'A'}));
  const host=Object.assign(Object.create(GitUi.prototype),{files,byPath:new Map(files.map(f=>[f.path,f])),workspace:{selectTarget(){}},
    collapsedDirs:new Set(),filterCollapsed:new Set(),query:'',grouping:{directory:false,repository:true,status:true},treeCursor:0,
    treeFocus:{focus(){}},treeScroll:{scroll_to_item:i=>scrolled.push(i)},scroll:{scroll_to_item(){}},
    highlighted:new Set(),openFiles:new Map(),items:[],stage:(paths,add)=>staged.push({paths,add}),
    rebuild(){this.rebuildTree();}});
  host.rebuildTree();assert.equal(host.fileOrder.length,9000);
  host.pageTree(1,cx);assert.equal(host.treeCursor,150);assert.equal(host.selected,undefined);
  host.treeCursor=149;host.treeKey({key:'down'},cx);
  assert.equal(host.treeCursor,150);assert.equal(scrolled.at(-1),0);
  const selected=host.treeRows[150].file.path;assert.equal(host.selected,selected);
  host.treeKey({key:' '},cx);assert.deepEqual(staged.at(-1),{paths:[selected],add:true});
  host.pageTree(0,cx);host.treeKey({key:' '},cx);
  assert.equal(staged.at(-1).paths.length,9000,'section checkbox/Space keeps the full group across pages');
  host.reveal('key-8999',cx);assert.equal(host.treeCursor,9001);assert.equal(scrolled.at(-1),1);
  host.selectFile('key-8997',{modifiers:{shift:true}},cx);assert.equal(host.highlighted.size,3);
  assert.equal(files.at(-1).staged,'all','browsing and page navigation preserve staged data');
  host.setQuery('file-08999',cx);assert.equal(host.treeCursor,0);assert.equal(host.treeRows.length,3);
  assert.deepEqual(host.fileOrder,['key-8999']);assert.equal(host.files.length,9000);
  host.setQuery('',cx);host.pageTree(1000,cx);assert.equal(host.treeCursor,9000);
  host.pageTree(0,cx);host.toggleDir(host.treeRows[0],cx);assert.equal(host.treeRows.length,1);
  assert.equal(host.fileOrder.length,9000,'collapse does not drop commit/staging targets');
});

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
