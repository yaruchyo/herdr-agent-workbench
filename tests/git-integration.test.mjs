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
const {WorkspaceChanges}=await import('../mods/workbench-git/workspace-controller.js');
const {activeWorkspaceKey}=await import('../mods/workbench-git/workspaces.js');
const {BranchMenu}=await import('../mods/workbench-git/branch-menu.js');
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

test('workspace Push targets one configured remote and Update fetches through the environment adapter',async t=>{
  const f=await fixture(t),calls=[];
  for(const remote of ['origin','mirror']){
    const bare=path.join(f.root,remote);await mkdir(bare);await f.git(bare,'init','--bare');
    await f.git(f.repo,'remote','add',remote,bare);
  }
  globalThis.testHerdr={state:new Map(),exec:async(command,args,options)=>{
    calls.push({command,args,options});
    // Isolated environment fixture: the actual helper parsing is tested in Python.
    if(command==='python3'&&args[2]?.includes('def shell_socket'))return {code:0,stdout:'{"socket":"/fixture/agent"}'};
    return f.exec(command,args,{...options,cwd:options.cwd||f.repo});
  },readTextFile:file=>readFile(new URL('../'+file.replace('/fixture-home/',''),import.meta.url),'utf8')};
  const repository={id:f.member.repository,root:f.repo,name:'repo'};
  const request={action:'push',name:'feature',repositories:[repository],targets:{[repository.id]:{remote:'mirror',branch:'feature'}}};
  const pushed=await workspaceOperation(request);
  assert.equal(pushed.results[0].ok,true,JSON.stringify(pushed));
  assert.equal(await f.git(path.join(f.root,'mirror'),'rev-parse','refs/heads/feature'),await f.git(f.checkout,'rev-parse','HEAD'));
  assert.equal(await f.git(path.join(f.root,'origin'),'for-each-ref','refs/heads'), '');
  assert.ok(calls.some(c=>c.command==='env'&&c.args[0]==='SSH_AUTH_SOCK=/fixture/agent'));
  const updated=await workspaceOperation({action:'update',name:'feature',repositories:[repository]});
  assert.equal(updated.results[0].ok,true,JSON.stringify(updated));
  await assert.rejects(workspaceOperation({...request,targets:{[repository.id]:{remote:'https://not-configured.invalid',branch:'feature'}}}),/not configured/);
});

test('Commit and Push commits once then opens the destination dialog; cancellation cannot push',async t=>{
  const f=await fixture(t),opened=[],tasks=[];
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  globalThis.testHerdr={state:new Map([
    ['agent-workbench.project','p'],['agent-workbench.projects',[{id:'p',root:f.repo,on:null}]],
    ['agent-workbench.repositories',{p:{repositories:[{id:f.member.repository,root:f.repo,name:'repo',worktrees:[{path:f.repo,branch:'main'},{path:f.checkout,branch:'feature'}]}]}}],
    ['agent-workbench.workspace-selections',{p:'checkout:'+JSON.stringify(['tree',f.checkout])}]
  ]),exec:async(command,args,options)=>{assert.ok(!args.includes('push'),'push waits for its dialog');return f.exec(command,args,options);}};
  const host={message:'one commit',busy:false,loading:false,textarea:{set_value(){}},branches:{pushCheckouts:members=>opened.push(members)}};
  const controller=new WorkspaceChanges(host);controller.context=activeWorkspaceKey();controller.refresh=()=>{};
  controller.snapshots.set(f.checkout,await scanMember(f.exec,f.member));
  const cx={notify(){},spawn(fn){tasks.push(fn(cx));}};
  controller.commit(cx,true);await Promise.all(tasks);
  assert.equal(await f.git(f.checkout,'log','-1','--format=%s'),'one commit');
  assert.equal(await f.git(f.checkout,'rev-list','--count','HEAD'),'2');
  assert.deepEqual(opened,[[f.member]]);assert.equal(host.message,'');assert.equal(host.busy,false);
});

test('Commit branch menu performs real push, update and exact remote deletion in a disposable checkout',async t=>{
  const f=await fixture(t),bare=path.join(f.root,'server');await mkdir(bare);await f.git(bare,'init','--bare');
  await f.git(f.repo,'remote','add','origin',bare);
  globalThis.testHerdr={state:new Map(),readTextFile:async()=> 'resolver',
    exec:async(command,args,options)=>command==='python3'&&args[2]==='resolver'?{code:0,stdout:'{"socket":null}'}:f.exec(command,args,options)};
  const location={root:f.checkout,on:null,workspace:'test'};
  const menu=Object.assign(Object.create(BranchMenu.prototype),{host:{root:f.checkout},menuLocation:location,validTarget:t=>t.root===f.checkout});
  await menu.git(['push','-u','--','origin','refs/heads/feature:refs/heads/feature']);
  assert.equal(await f.git(bare,'rev-parse','refs/heads/feature'),await f.git(f.checkout,'rev-parse','HEAD'));
  // A separate publisher advances the remote, then the real Update command fetches/fast-forwards.
  const publisher=path.join(f.root,'publisher');await f.git(f.repo,'clone',bare,publisher);await f.git(publisher,'switch','feature');
  await f.git(publisher,'config','user.name','Fixture');await f.git(publisher,'config','user.email','fixture@example.invalid');
  await f.git(publisher,'config','commit.gpgsign','false');await writeFile(path.join(publisher,'incoming'),'remote change');
  await f.git(publisher,'add','.');await f.git(publisher,'commit','-m','incoming');await f.git(publisher,'push');
  menu.remotes=['origin'];const tasks=[],cx={notify(){},spawn(fn){tasks.push(fn(cx));}};
  menu.perform=(_label,work)=>tasks.push(work(cx));menu.update('feature',cx,false);await Promise.all(tasks);
  assert.equal(await f.git(f.checkout,'log','-1','--format=%s'),'incoming');
  let confirmation;menu.ask=d=>confirmation=d;menu.remove({kind:'remote',name:'origin/feature',remote:'origin',short:'feature'},cx);
  assert.match(confirmation.title,/on the server/);confirmation.run(cx);await Promise.all(tasks);
  assert.equal(await f.git(bare,'for-each-ref','refs/heads/feature'),'');
});
