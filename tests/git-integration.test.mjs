import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { scanMember, commitWorkspace, pushMember } from '../mods/workbench-git/workspace-changes.js';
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
  const deletion={action:'delete-remote',kind:'remote',name:'mirror/feature',repositories:[repository]};
  const plan=await workspaceOperation({...deletion,action:'delete-remote-plan'});
  calls.length=0;
  const deleted=await workspaceOperation({...deletion,targets:Object.fromEntries(plan.destinations.map(t=>[t.repository,{remote:t.remote,branch:t.branch,urls:t.urls}]))});
  assert.equal(deleted.results[0].ok,true,JSON.stringify(deleted));
  assert.ok(calls.some(c=>c.command==='env'&&c.args[0]==='SSH_AUTH_SOCK=/fixture/agent'),'remote deletion uses the SSH adapter');
  assert.equal(await f.git(path.join(f.root,'mirror'),'for-each-ref','refs/heads/feature'),'');
  assert.equal(await f.git(f.checkout,'branch','--show-current'),'feature');
});

async function commitController(f){
  const tasks=[],dialogs=[],calls=[];
  globalThis.testHerdr={state:new Map([
    ['agent-workbench.project','p'],['agent-workbench.projects',[{id:'p',root:f.repo,on:null}]],
    ['agent-workbench.repositories',{p:{repositories:[{id:f.member.repository,root:f.repo,name:'repo',worktrees:[{path:f.repo,branch:'main'},{path:f.checkout,branch:'feature'}]}]}}],
    ['agent-workbench.workspace-selections',{p:'checkout:'+JSON.stringify(['tree',f.checkout])}]
  ]),readTextFile:async()=>'resolver',exec:async(command,args,options)=>{
    calls.push({command,args,options});
    if(command==='python3')return {code:0,stdout:'{"socket":null}'};
    return f.exec(command,args,options);
  }};
  const host={message:'one commit',busy:false,loading:false,textarea:{set_value(){}},branches:{ask:dialog=>dialogs.push(dialog)}};
  const controller=new WorkspaceChanges(host);controller.context=activeWorkspaceKey();controller.refresh=()=>{};
  controller.snapshots.set(f.checkout,await scanMember(f.exec,f.member));
  const cx={notify(){},spawn(fn){tasks.push(fn(cx));}};
  return {host,controller,cx,dialogs,calls,finish:async()=>{for(let i=0;i<tasks.length;i++)await tasks[i];}};
}

async function remote(f,name){
  const bare=path.join(f.root,name);await mkdir(bare);await f.git(bare,'init','--bare');
  await f.git(f.repo,'remote','add',name,bare);return bare;
}

test('single-remote Commit and Push uses Git upstream policy with no dialog or upstream rewrite',async t=>{
  const f=await fixture(t),bare=await remote(f,'origin');
  await f.git(f.checkout,'push','-u','origin','feature:review-target');
  await f.git(f.repo,'config','push.default','upstream');
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  const c=await commitController(f);c.controller.commit(c.cx,true);await c.finish();
  assert.equal(await f.git(f.checkout,'log','-1','--format=%s'),'one commit');
  assert.equal(await f.git(bare,'rev-parse','review-target'),await f.git(f.checkout,'rev-parse','HEAD'));
  assert.equal(await f.git(bare,'for-each-ref','refs/heads/feature'),'');
  assert.equal(await f.git(f.checkout,'rev-parse','--abbrev-ref','@{upstream}'),'origin/review-target');
  assert.deepEqual(c.dialogs,[]);assert.equal(c.host.note,null);assert.equal(c.host.message,'');
  assert.deepEqual(c.calls.filter(c=>c.args.includes('push')).map(c=>c.args),[['GIT_TERMINAL_PROMPT=0','git','push']]);
});

test('multiple-remotes choice happens before commits; Git default honors pushRemote and remote refspec',async t=>{
  const f=await fixture(t),origin=await remote(f,'origin'),fork=await remote(f,'fork');
  await f.git(f.checkout,'push','-u','origin','feature:review-target');
  await f.git(f.repo,'config','remote.pushDefault','origin');
  await f.git(f.repo,'config','branch.feature.pushRemote','fork');
  await f.git(f.repo,'config','remote.fork.push','refs/heads/feature:refs/heads/published');
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  const c=await commitController(f);c.controller.commit(c.cx,true);await c.finish();
  assert.equal(c.dialogs.length,1);assert.equal(c.dialogs[0].kind,'commit-push');
  assert.equal(c.dialogs[0].choices[0].selected,null);
  assert.equal(await f.git(f.checkout,'rev-list','--count','HEAD'),'1','cancelling here leaves the index and commit intact');
  assert.equal(c.calls.filter(c=>c.args.includes('push')).length,0);
  c.dialogs[0].run(new Map(),c.cx);await c.finish();
  assert.equal(await f.git(fork,'rev-parse','published'),await f.git(f.checkout,'rev-parse','HEAD'));
  assert.notEqual(await f.git(origin,'rev-parse','review-target'),await f.git(f.checkout,'rev-parse','HEAD'));
  assert.equal(await f.git(f.repo,'config','branch.feature.merge'),'refs/heads/review-target');
  assert.equal(await f.git(f.repo,'config','branch.feature.remote'),'origin');
  assert.equal(c.host.note,null);
});

test('explicit remote choice retains its configured refspec without setting upstream',async t=>{
  const f=await fixture(t);await remote(f,'origin');const mirror=await remote(f,'mirror');
  await f.git(f.checkout,'push','-u','origin','feature:review-target');
  await f.git(f.repo,'config','remote.mirror.push','refs/heads/feature:refs/heads/different-name');
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  const c=await commitController(f);c.controller.commit(c.cx,true);await c.finish();
  c.dialogs[0].run(new Map([[f.checkout,'mirror']]),c.cx);await c.finish();
  assert.equal(await f.git(mirror,'rev-parse','different-name'),await f.git(f.checkout,'rev-parse','HEAD'));
  assert.equal(await f.git(f.repo,'config','branch.feature.remote'),'origin');
  assert.equal(await f.git(f.repo,'config','branch.feature.merge'),'refs/heads/review-target');
  assert.deepEqual(c.calls.filter(c=>c.args.includes('push')).map(c=>c.args),[['GIT_TERMINAL_PROMPT=0','git','push','--','mirror']]);
});

test('failed push preserves successful commit and Git simple-policy refusal; changed index cancels before commit',async t=>{
  const f=await fixture(t);await remote(f,'origin');
  await f.git(f.checkout,'push','-u','origin','feature:review-target');
  await f.git(f.repo,'config','push.default','simple');
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  const c=await commitController(f);c.controller.commit(c.cx,true);await c.finish();
  assert.match(c.host.note,/does not match/);assert.equal(c.host.message,'');
  const result=testHerdr.state.get('agent-workbench.workspace-commit').results;
  assert.equal(result.length,1);assert.equal(result[0].ok,true);assert.ok(result[0].pushError);
  assert.equal(await f.git(f.checkout,'rev-list','--count','HEAD'),'2');
  await remote(f,'mirror');await writeFile(path.join(f.checkout,'file'),'another staged\n');await f.git(f.checkout,'add','.');
  const next=await commitController(f);next.controller.commit(next.cx,true);await next.finish();
  await writeFile(path.join(f.checkout,'file'),'changed index\n');await f.git(f.checkout,'add','.');
  next.dialogs[0].run(new Map(),next.cx);await next.finish();
  assert.match(next.host.note,/staging changed/);assert.equal(await f.git(f.checkout,'rev-list','--count','HEAD'),'2');
});

test('remote.pushDefault is honored and thrown push errors are not duplicate failed commits',async t=>{
  const f=await fixture(t);await remote(f,'origin');const fork=await remote(f,'fork');
  await f.git(f.checkout,'push','-u','origin','feature');
  await f.git(f.repo,'config','remote.pushDefault','fork');await f.git(f.repo,'config','push.default','current');
  await writeFile(path.join(f.checkout,'file'),'new staged\n');await f.git(f.checkout,'add','.');
  const results=await commitWorkspace(f.exec,[await scanMember(f.exec,f.member)],'default remote',member=>pushMember(f.exec,member));
  assert.equal(results[0].pushError,undefined);
  assert.equal(await f.git(fork,'rev-parse','feature'),await f.git(f.checkout,'rev-parse','HEAD'));
  await writeFile(path.join(f.checkout,'file'),'timeout\n');await f.git(f.checkout,'add','.');
  const failure=await commitWorkspace(f.exec,[await scanMember(f.exec,f.member)],'timeout',async()=>{throw Error('timed out');});
  assert.equal(failure.length,1);assert.equal(failure[0].ok,true);assert.equal(failure[0].pushError,'timed out');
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
