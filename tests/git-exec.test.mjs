import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {createGitExecutor}=await import('../ui/git-exec.js');

test('agent discovery coalesces, caches per machine and retains captured command targets',async()=>{
  let release,version=0;const gate=new Promise(r=>release=r),calls=[];
  const run=createGitExecutor({source:async()=>'resolver',revision:()=>version,execute:async(command,args,options)=>{
    calls.push({command,args,options});
    if(command==='python3'){await gate;return {code:0,stdout:JSON.stringify({socket:options.on?'/remote/agent':'/local/agent'})};}
    return {code:0,stdout:'ok',stderr:''};
  }});
  const options={cwd:'/captured',on:null,timeout:1234};
  const first=run('git',['push','origin','feature'],options),second=run('git',['fetch'],options);
  options.cwd='/changed';await new Promise(setImmediate);assert.equal(calls.length,1);
  release();await Promise.all([first,second]);
  assert.equal(calls[1].options.cwd,'/captured');assert.equal(calls[1].options.timeout,1234);
  assert.deepEqual(calls[1].args,['SSH_AUTH_SOCK=/local/agent','git','push','origin','feature']);
  await run('git',['fetch'],{on:'server'});
  assert.deepEqual(calls.at(-1).args,['SSH_AUTH_SOCK=/remote/agent','git','fetch']);
  await run('git',['fetch'],{on:'server'});
  assert.equal(calls.filter(c=>c.command==='python3').length,2);
  version++;await run('git',['fetch'],{on:'server'});
  assert.equal(calls.filter(c=>c.command==='python3').length,3);
});

test('authentication failure invalidates for the next explicit retry, never replays a write',async()=>{
  let probes=0,writes=0;
  const run=createGitExecutor({source:async()=>'resolver',execute:async command=>{
    if(command==='python3'){probes++;return {code:0,stdout:'{"socket":"/agent"}'};}
    writes++;return {code:128,stdout:'',stderr:'git@host: Permission denied (publickey).'};
  }});
  const r=await run('git',['push'],{});assert.match(r.stderr,/Permission denied/);
  assert.equal(probes,1);assert.equal(writes,1);
  await run('git',['push'],{});assert.equal(probes,2);assert.equal(writes,2);
});

test('discovery failure preserves native Git environment and checks cannot launch helpers',async()=>{
  const calls=[];
  const run=createGitExecutor({source:async()=>{throw Error('unavailable');},execute:async(...args)=>{calls.push(args);return {code:0};}});
  await run('env',['GIT_TERMINAL_PROMPT=0','git','push'],{cwd:'/repo'});
  assert.deepEqual(calls,[['env',['GIT_TERMINAL_PROMPT=0','git','push'],{cwd:'/repo'}]]);
  const check=createGitExecutor({isChecking:()=>true,source:()=>assert.fail(),execute:()=>assert.fail()});
  await assert.rejects(check('git',[],{}),/mod check/);
});
