import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { holdGitOperation, releaseGitOperation } = await import('../ui/git-operation.js');
const { runPythonHelper, pythonResult } = await import('../ui/python-helper.js');
import { mapConcurrent } from '../ui/tasks.js';

test('only an operation owner can release the shared busy state', () => {
  globalThis.testHerdr={state:new Map()};
  const first=holdGitOperation('commit');
  assert.equal(holdGitOperation('commit',first),first);
  assert.equal(testHerdr.state.get('agent-workbench.git-busy'),true);
  const next=holdGitOperation('branches');
  assert.equal(releaseGitOperation(first),false);
  assert.equal(testHerdr.state.get('agent-workbench.git-operation'),next);
  assert.equal(releaseGitOperation(next),true);
  assert.equal(testHerdr.state.get('agent-workbench.git-busy'),false);
  assert.equal(releaseGitOperation(null),false);
});

test('Python transport retains flags, remote target, cwd, timeout and response envelope', async () => {
  const calls=[];
  globalThis.testHerdr={exec:async (...args)=>{calls.push(args);return {code:0,stdout:'{"ok":true,"results":[1]}'};}};
  const args=['-B','-c','source','{}'],options={on:'remote',cwd:'/captured',timeout:90000};
  assert.deepEqual(await runPythonHelper(args,options),{ok:true,results:[1]});
  assert.deepEqual(calls,[['python3',args,options]]);
  const custom=[];
  await runPythonHelper(args,options,async(...call)=>{custom.push(call);return {code:0,stdout:'{"ok":true}'};});
  assert.deepEqual(custom,[['python3',args,options]]);
  testHerdr.exec=async()=>({code:1,stderr:'cannot start',stdout:''});
  await assert.rejects(runPythonHelper(args,options),/cannot start/);
  testHerdr.exec=async()=>({code:0,stdout:'{"ok":false,"error":"stale snapshot"}'});
  await assert.rejects(runPythonHelper(args,options),/stale snapshot/);
  assert.throws(()=>pythonResult('{'),SyntaxError);
  assert.throws(()=>pythonResult('{"ok":false}','Change editing failed'),/Change editing failed/);
});

test('bounded reads preserve completion order and continue through caller-handled errors', async () => {
  const gates=[],started=[],completed=[];let active=0,peak=0;
  const task=mapConcurrent([0,1,2,3,4],3,async item=>{
    started.push(item);active++;peak=Math.max(peak,active);
    await new Promise(resolve=>{gates[item]=resolve;});
    try {if(item===1)throw Error('read failed');completed.push(item);}
    catch {completed.push('error');} finally {active--;}
  });
  assert.deepEqual(started,[0,1,2]);
  gates[2](); await new Promise(setImmediate);
  assert.deepEqual(started,[0,1,2,3]);
  gates[1](); await new Promise(setImmediate);
  assert.deepEqual(started,[0,1,2,3,4]);
  gates[4]();gates[3]();gates[0]();await task;
  assert.deepEqual(completed,[2,'error',4,3,0]);assert.equal(peak,3);
  await mapConcurrent([],3,()=>assert.fail('empty input must not run a worker'));
  await assert.rejects(mapConcurrent([1],3,async()=>{throw Error('unhandled');}),/unhandled/);
});
