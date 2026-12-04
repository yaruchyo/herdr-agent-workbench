import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { scanMember, commitWorkspace } from '../mods/workbench-git/workspace-changes.js';
const { gitData, workspaceOperation } = await import('../mods/workbench-branches/git-client.js');
const execute=promisify(execFile);

async function fixture(t) {
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'workbench-integration-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const home=path.join(root,'home'),repo=path.join(root,'repo'),checkout=path.join(root,'linked');
  await mkdir(home);await mkdir(repo);
  const env={...process.env,HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const git=async(cwd,...args)=>(await execute('git',args,{cwd,env})).stdout.trim();
  await git(repo,'init','-b','main');await git(repo,'config','user.name','Workbench Test');
  await git(repo,'config','user.email','test@example.invalid');await git(repo,'config','commit.gpgsign','false');
  await writeFile(path.join(repo,'file'),'base\n');await git(repo,'add','.');await git(repo,'commit','-m','baseline');
  await git(repo,'worktree','add','-b','feature',checkout);
  const exec=async(command,args,options)=>{
    try {return {code:0,stderr:'',...await execute(command,args,{cwd:options.cwd,env,timeout:options.timeout,maxBuffer:8*1024*1024})};}
    catch(error){if(typeof error.code!=='number')throw error;return {code:error.code,stdout:error.stdout,stderr:error.stderr};}
  };
  return {root,repo,checkout,git,exec,member:{repository:path.join(repo,'.git'),name:'repo',cwd:checkout,on:null,branch:'feature'}};
}

test('workspace commit consumes only the captured linked-checkout index', async t => {
  const f=await fixture(t);
  await writeFile(path.join(f.repo,'file'),'main edit\n');
  await writeFile(path.join(f.checkout,'file'),'staged\n');await f.git(f.checkout,'add','.');
  await writeFile(path.join(f.checkout,'file'),'unstaged\n');
  const snapshot=await scanMember(f.exec,f.member),mainHead=await f.git(f.repo,'rev-parse','HEAD');
  const results=await commitWorkspace(f.exec,[snapshot],'Captured commit');
  assert.equal(results[0].ok,true);
  assert.equal(await f.git(f.checkout,'show','HEAD:file'),'staged');
  assert.equal(await readFile(path.join(f.checkout,'file'),'utf8'),'unstaged\n');
  assert.equal(await readFile(path.join(f.repo,'file'),'utf8'),'main edit\n');
  assert.equal(await f.git(f.repo,'rev-parse','HEAD'),mainHead);
  const stale=await scanMember(f.exec,f.member);await f.git(f.checkout,'add','.');
  const head=await f.git(f.checkout,'rev-parse','HEAD');
  await assert.rejects(commitWorkspace(f.exec,[stale],'Refuse stale index'),/staging changed/);
  assert.equal(await f.git(f.checkout,'rev-parse','HEAD'),head);
});

test('shared Python runner executes Git reads, local graph layout and bootstrapped workspace actions', async t => {
  const f=await fixture(t),calls=[];
  globalThis.testHerdr={
    exec:async(command,args,options)=>{calls.push({args,options});return f.exec(command,args,{...options,cwd:f.root});},
    readTextFile:file=>readFile(new URL('../'+file.replace('/fixture-home/',''),import.meta.url),'utf8'),
  };
  const repository={id:f.member.repository,root:f.repo,name:'repo'};
  const scan=await gitData({action:'scan',repository:{...repository,refs:[{kind:'remote',name:'unused-cache'}]}},'captured-machine');
  assert.equal(scan.commits.length,1);assert.equal(scan.worktrees.length,2);
  assert.deepEqual(JSON.parse(calls[0].args.at(-1)).repository,repository);
  assert.deepEqual(scan.repository,repository);
  assert.equal(calls[0].args[0],'-B');assert.equal(calls[0].options.on,'captured-machine');
  const graph=await gitData({action:'layout',commits:[{id:'head',parents:[],timestamp:1}],heads:['head']});
  assert.equal(graph.rows[0].id,'head');assert.equal(calls[1].options.on,null);
  const result=await workspaceOperation({action:'rename',name:'feature',newName:'renamed',repositories:[repository]});
  assert.equal(result.results[0].ok,true);
  assert.equal(await f.git(f.checkout,'branch','--show-current'),'renamed');
  assert.equal(calls[2].args[0],'-c');assert.match(calls[2].args[1],/types.ModuleType/);
  assert.equal(calls[2].options.timeout,600000);
});
