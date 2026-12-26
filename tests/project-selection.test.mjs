import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {default:Files}=await import('../mods/workbench-files/main.js');
const {FileActions,selectionRoots}=await import('../mods/workbench-files/file-actions.js');

const cx={notify(){},stop_propagation(){}};
function tree(){
  const visibleRows=['a','a/one','a/two','b','c'].map(path=>({path,dir:!path.includes('/')}));
  return Object.assign(Object.create(Files.prototype),{visibleRows,treeFocus:{focus(){}},root:'/project',
    context:{cwd:'/project',mounts:[]},current:()=>true});
}

test('Shift range keeps its anchor across direction changes; Cmd toggles and empty space clears',()=>{
  const owner=tree();owner.selectRow('b',cx);
  owner.extendSelection('a',{modifiers:{shift:true}},cx);
  assert.deepEqual([...owner.selectedPaths],['a','a/one','a/two','b']);
  owner.extendSelection('c',{modifiers:{shift:true}},cx);
  assert.deepEqual([...owner.selectedPaths],['b','c']);
  for(const path of ['a/one','b'])owner.extendSelection(path,{modifiers:{platform:true}},cx);
  assert.deepEqual([...owner.selectedPaths],['c','a/one']);
  owner.selectAll(cx);assert.equal(owner.selectedPaths.size,5);
  owner.selectRow(null,cx);assert.equal(owner.selectedPaths.size,0);
});

test('right-click retains a mixed selection; path copy uses tree order and filesystem actions skip children',()=>{
  globalThis.testHerdr={window:{platform:'macos'}};
  const owner=tree();owner.editor={cancelDrag(){},dismissMenu(){}};
  const actions=Object.assign(Object.create(FileActions.prototype),{owner,name:{blur(){}},focus:{focus(){}},popup:{open(){}}});
  const right=path=>actions.target(path,true,{on_mouse_down:(_,fn)=>fn})({}, {...cx,spawn(){}});
  owner.selectRow('b',cx);owner.extendSelection('a',{modifiers:{shift:true}},cx);right('b');
  assert.deepEqual(actions.menu.paths,['/project/a','/project/b']);
  const items=actions.items();assert.equal(items.find(i=>i.id==='delete').label,'Delete (4)');
  let text;actions.action(items.find(i=>i.id==='copy-relative'),{...cx,write_to_clipboard:value=>text=value});
  assert.equal(text,'a\na/one\na/two\nb');
  right('c');assert.deepEqual([...owner.selectedPaths],['c']);assert(!actions.menu.paths);
  assert.deepEqual(selectionRoots(['/repo/src','/repo/src/a','/repo/src2','/feature/b'].map(path=>({path}))),
    ['/repo/src','/repo/src2','/feature/b']);
});
