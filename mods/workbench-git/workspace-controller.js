import {exec,setShared,shared,watchFolder} from 'herdr';
import {refreshRepositories} from './repositories.js';
import {activeWorkspace,activeWorkspaceKey} from './workspaces.js';
import {scanMember,verifyMember,commitWorkspace,pushMember,changeKey,READ} from './workspace-changes.js';
import {gitExec} from './git-exec.js';
import {StagingQueue} from './staging.js';
import {mapConcurrent} from './tasks.js';

export class WorkspaceChanges {
  constructor(host){this.host=host;this.snapshots=new Map();this.queues=new Map();this.context=null;}
  current(){return this.context===activeWorkspaceKey();}
  file(key){return this.host.byPath.get(key)||this.retained?.get(key);}
  selectTarget(){
    const host=this.host,file=this.file(host.selected),member=file?.member||activeWorkspace()?.members[0];
    host.root=member?.cwd||null;host.on=member?.on||null;
    const snapshot=member&&this.snapshots.get(member.cwd);
    host.branch=snapshot?.branch||member?.branch||'';host.hasHead=Boolean(snapshot?.head);host.head=snapshot?.head||'';
  }
  stopWatching(){
    const watches=this.watches;
    this.watches=null;
    for(const pending of watches?.values()||[])pending.cancel();
  }
  watch(cx){
    const watches=this.watches=new Map();
    const listen=async dir=>{
      if(!dir||watches.has(dir)||watches.size>=24)return;
      try{
        while(this.watches===watches){
          const pending=watchFolder(dir);watches.set(dir,pending);
          const paths=await pending;
          if(this.watches!==watches||!paths.length)return;
          this.host.stale=true;
        }
      }catch{/* The periodic scan also covers unavailable watches. */}
    };
    // Leave capacity in the app's shared watch pool for Project and other panels.
    const local=(activeWorkspace()?.members||[]).filter(m=>!m.on).slice(0,24);
    for(const member of local){
      cx.spawn(()=>listen(member.cwd));
      // A linked checkout's index and HEAD live outside the working folder.
      if(!member.general)cx.spawn(async()=>{
        try{
          const r=await exec('git',['rev-parse','--absolute-git-dir'],{cwd:member.cwd,timeout:5000});
          const dir=r.stdout.trim();
          if(!r.code&&!dir.startsWith(member.cwd+'/'))await listen(dir);
        }catch{/* Fall back to the periodic scan. */}
      });
    }
  }
  follow(cx){
    const h=this.host,changed=!this.current(),visible=h.shown();
    if(changed&&!h.busy){
      this.stopWatching();h.splitView?.editor?.leave(cx);
      this.context=activeWorkspaceKey();this.snapshots.clear();this.retained=null;
      this.generation=(this.generation||0)+1;h.loading=false;this.discoveryAt=0;
      h.forget();h.root=null;h.message='';h.textarea.set_value('');h.setFiles([],new Map());
      h.error=null;h.note=null;h.done=null;h.detailError=null;h.detailLoading=false;
      h.again=true;cx.notify();
    }
    if(!visible){if(this.watches)this.stopWatching();return;}
    if(!this.watches&&!h.busy){this.watch(cx);h.again=true;}
    const blocked=shared('agent-workbench.git-busy');
    if(blocked||h.busy){h.again=true;return;}
    const age=Date.now()-h.loadedAt;
    if(!h.loading&&(h.again||(h.stale&&age>=750)||age>=10000))this.refresh(cx);
  }
  refresh(cx){
    const h=this.host;
    if(h.loading||h.busy||shared('agent-workbench.git-busy')){h.again=true;return;}
    const workspace=activeWorkspace(),key=activeWorkspaceKey(),generation=this.generation;
    if(this.context!==key){this.follow(cx);return;}
    h.loading=true;h.again=false;h.loadedAt=Date.now();h.stale=false;
    cx.spawn(async cx=>{
      try{
        const snapshots=[],errors=[];
        let branchChanged=false;
        await mapConcurrent(workspace?.members||[],3,async member=>{
          if(generation!==this.generation)return;
          try{snapshots.push(await scanMember(exec,member));}catch(error){
            if(error.branchChanged)branchChanged=true;
            errors.push(`${member.name}: ${error.message||error}`);
          }
        });
        if(generation!==this.generation||key!==activeWorkspaceKey())return;
        if(branchChanged&&Date.now()-this.discoveryAt>=10000){
          this.discoveryAt=Date.now();refreshRepositories();
        }
        this.snapshots=new Map(snapshots.map(s=>[s.member.cwd,s]));
        const previous=this.file(h.keepSelected);
        this.retained=new Map(h.files.map(f=>[f.path,f]));
        if(previous)this.retained.set(previous.path,previous);
        const files=snapshots.flatMap(s=>s.files).sort((a,b)=>a.member.name.localeCompare(b.member.name)||a.rawPath.localeCompare(b.rawPath));
        h.setFiles(files,new Map());this.selectTarget();
        h.progress=null;
        h.error=errors.length?errors.join('\n'):null;
        if(workspace?.ambiguous.length)h.note='Ambiguous checkouts excluded: '+workspace.ambiguous.map(r=>r.name).join(', ');
        h.limited=false;
        setShared('agent-workbench.git-context',{workspace:workspace?.name,checkouts:workspace?.members.map(m=>m.cwd)||[],files:files.length,errors});
        if(h.selected)await h.loadDetail(h.selected,cx);
      }catch(error){if(generation===this.generation&&key===activeWorkspaceKey())h.error=String(error.message||error);}
      finally{
        if(generation===this.generation){
          h.loading=false;
          if(this.queues.size)this.drain(cx);
          else if(h.again||key!==activeWorkspaceKey())this.follow(cx);
          cx.notify();
        }
      }
    });
  }
  stage(keys,add,cx){
    const h=this.host;
    if(!this.current()||(!this.queues.size&&(h.busy||shared('agent-workbench.git-busy')))||h.splitView?.editor?.blocked(cx))return;
    for(const key of keys){const file=this.file(key);if(!file||!this.snapshots.has(file.member.cwd))continue;
      let queue=this.queues.get(file.member.cwd);
      if(!queue){queue=new StagingQueue(file.member.cwd,file.member.on,h.files.filter(f=>f.member.cwd===file.member.cwd).map(f=>({...f,path:f.rawPath})));this.queues.set(file.member.cwd,queue);}
      queue.request([file.rawPath],add);
    }
    if(!this.queues.size)return;
    this.paint();h.busy=true;h.stagingQueue={workspace:true};h.note=null;h.done=null;this.drain(cx);cx.notify();
  }
  paint(){
    const h=this.host;
    for(const queue of this.queues.values()){
      const own=h.files.filter(f=>f.member.cwd===queue.root),plain=own.map(f=>({...f,path:f.rawPath}));queue.paint(plain);
      own.forEach((f,i)=>{f.staged=plain[i].staged;});
    }
    h.rebuildTree();
  }
  drain(cx){
    const h=this.host;if(this.running||h.loading)return;
    this.running=true;
    cx.spawn(async cx=>{
      try{
        while(this.queues.size&&this.current()){
          const [root,queue]=this.queues.entries().next().value,snapshot=this.snapshots.get(root);
          if(!snapshot)throw Error('Checkout is no longer available');
          await verifyMember(exec,snapshot);
          const git=args=>exec('git',['--literal-pathspecs',...args],{cwd:root,on:queue.on,timeout:30000});
          for(;;){
            if(!this.current())throw Error('Workspace changed during staging');
            const batch=queue.nextBatch();
            if(batch.length){const command=batch[0].add?['add','-A']:snapshot.head?['restore','--staged']:['rm','--cached','-r','-q'];
              const r=await git([...command,'--',...batch.map(i=>i.path)]);if(r.code)throw Error(r.stderr||r.stdout);queue.complete(batch);
            }else{
              const version=queue.version,current=await scanMember(exec,snapshot.member);
              queue.verify(current.files.map(f=>({...f,path:f.rawPath})),version);this.snapshots.set(root,current);this.paint();cx.notify();
              if(!queue.targets.size)break;
            }
          }
          this.queues.delete(root);
        }
      }catch(error){h.note=`Staging failed: ${error.message||error}`;}
      finally{this.queues.clear();this.running=false;h.stagingQueue=null;h.busy=false;this.refresh(cx);cx.notify();}
    });
  }
  commit(cx,push){
    const h=this.host,message=h.message.trim();
    if(!message||h.busy||h.loading||!this.current()||shared('agent-workbench.git-busy')||h.splitView?.editor?.blocked(cx))return;
    const selected=[...this.snapshots.values()].filter(s=>s.files.some(f=>f.staged!=='none'));
    const workspace=activeWorkspace(),context=this.context;
    if(!selected.length)return;
    if(!push)return this.commitSnapshots(cx,selected,message,null,context,workspace);
    h.busy=true;h.note=null;h.done=null;
    cx.spawn(async cx=>{
      let ready=false;
      try {
        const choices=[];
        for(const snapshot of selected){
          const member=snapshot.member;
          const result=await exec('git',['remote'],{cwd:member.cwd,on:member.on});
          if(result.code)throw Error(result.stderr||result.stdout);
          const remotes=result.stdout.trim().split('\n').filter(Boolean);
          if(remotes.length>1)choices.push({member,remotes,selected:null});
        }
        if(context!==activeWorkspaceKey())return;
        if(choices.length){
          const first=selected[0].member;
          h.branches.ask({kind:'commit-push',location:{root:first.cwd,on:first.on,workspace:context},choices,
            run:(targets,cx)=>this.commitSnapshots(cx,selected,message,targets,context,workspace)},null,cx);
        }else ready=true;
      }catch(error){h.note=String(error.message||error);}
      finally{h.busy=false;cx.notify();}
      if(ready)this.commitSnapshots(cx,selected,message,new Map(),context,workspace);
    });cx.notify();
  }
  commitSnapshots(cx,selected,message,targets,context,workspace){
    const h=this.host;
    if(context!==activeWorkspaceKey()||h.busy||h.loading||shared('agent-workbench.git-busy'))return;
    h.busy=true;h.note=null;h.done=null;
    cx.spawn(async cx=>{
      try{
        // Revalidate selected remote names before any commit, then retain the
        // captured checkout/index targets through commit and push.
        if(targets)for(const snapshot of selected){
          const remote=targets.get(snapshot.member.cwd);
          if(remote!=null){
            const r=await exec('git',['remote'],{cwd:snapshot.member.cwd,on:snapshot.member.on});
            if(r.code||!r.stdout.trim().split('\n').includes(remote))throw Error('Remote changed; choose the push destination again.');
          }
        }
        const results=await commitWorkspace(exec,selected,message,targets?member=>pushMember(gitExec,member,targets.get(member.cwd)??null):null);
        h.done=results.filter(r=>r.ok).map(r=>`${r.name}: committed${r.pushError?' (push failed)':''}`).join(' · ');
        const failed=results.filter(r=>!r.ok||r.pushError);
        h.note=failed.map(r=>`${r.name}: ${r.pushError||r.message}`).join('\n')||null;
        setShared('agent-workbench.workspace-commit',{workspace:workspace?.id,results});
        if(results.every(r=>r.ok)){h.message='';h.textarea.set_value('');}
      }catch(error){h.note=String(error.message||error);}
      finally{h.busy=false;this.refresh(cx);cx.notify();}
    });cx.notify();
  }
}
