import {View,div,svg,PathBuilder} from 'gpui-kit';
import {h_flex,v_flex,h_resizable,v_resizable,resizable_panel,InputState,Input,ScrollHandle,Popup,v_virtual_list,VirtualListScrollHandle,Scrollbar} from 'gpui-base';
import {shared,setShared,exec,run,theme,settings,checking,nextCommand,window,layout} from 'herdr';
import {RADIUS,WORKSPACE} from './geometry.js';
import {RepositoryFilter} from './repository-filter.js';
import {refreshRepositories} from './repositories.js';
import {visibleRepositories} from './repository-model.js';
import {allWorkspaces,activeWorkspace,selectWorkspace,registerWorkspace,renameWorkspaceBranches,deleteWorkspaceBranches,workspaceProject} from './workspaces.js';
import {menuRows,branchMenuActions,branchStarKey} from './branches.js';
import {joinHistories,branchGroups,graphRequest,commitId} from './log-model.js';
import {gitData,workspaceOperation} from './git-client.js';
import {holdGitOperation,releaseGitOperation} from './git-operation.js';
import {mapConcurrent} from './tasks.js';
import {TransferResolution} from './transfer-resolution.js';
import {sideBySide,unified} from './history-diff.js';
import {createContextMenu} from './context-menu.js';
import {gitExec,reloadGitEnvironment} from './git-exec.js';
const get=k=>shared('agent-workbench.'+k);
const put=(k,v)=>setShared('agent-workbench.'+k,v);
const icon=name=>svg(`mods/workbench-nav/icons/${name}.svg`).size(16).text_color(theme().muted);
const BRANCH_PAGE=150;

export default class GitToolWindow extends View {
  get busy(){return Boolean(this.operation);}
  init(_props,cx){
    this.scans=[];this.history=[];this.groups=[];this.commitFiles=[];this.graphColumns=1;this.limit=300;this.query='';this.detail=null;
    this.generation=0;this.detailGeneration=0;this.diffGeneration=0;this.toggled=new Set();this.visibleRows=[];this.treeCursor=0;this.branchPage=0;
    const previous=get('checkout-result');this.pendingTransfer=previous?.workspace?.transfers?.some(t=>t.state!=='complete')?previous:null;
    this.scroll=ScrollHandle.new();this.logScroll=VirtualListScrollHandle.new();this.diffScroll=VirtualListScrollHandle.new();this.diffMode='split';this.diffRows=[];this.handle=cx.focus_handle();
    this.transferResolution=new TransferResolution();this.contextMenu=createContextMenu(WORKSPACE.outerInset);
    this.repositoryFilter=new RepositoryFilter(cx,cx=>this.refresh(cx));
    this.search=InputState.new({placeholder:'Search branches…'});this.search.on('change',(_e,cx)=>{this.query=this.search.value();this.branchPage=0;this.treeCursor=0;this.scroll.scroll_to_item(0);cx.notify();});
    this.name=InputState.new({placeholder:'Branch name'});this.name.on('change',(_e,cx)=>cx.notify());this.name.on('submit',(_e,cx)=>this.submitDialog(cx));
    this.remote=InputState.new({placeholder:'Remote name, e.g. origin'});this.remote.on('submit',(_e,cx)=>this.submitDialog(cx));
    if(checking())return;
    this.refreshIfDue(cx);
    cx.timer.every(1000,cx=>this.refreshIfDue(cx));
    cx.spawn(async cx=>{for(;;){const cmd=(await nextCommand()).split('.').pop();
      if(cmd==='refresh'){refreshRepositories();this.refresh(cx);}
      else if(cmd==='fetch')this.fetch(cx);
      else if(cmd==='reload-git-environment'){reloadGitEnvironment(workspaceProject()?.on);cx.notify();}
      else if(cmd==='filter')this.repositoryFilter.toggle(cx);
      else if(cmd==='new-workspace'||cmd==='new-branch')this.askCreate(cx);
      else if(cmd==='checkout')this.offerBranchMenu(this.selectedBranch,cx);
      else if(cmd==='dismiss'){this.checkoutMenu=null;this.dialog=null;this.repositoryFilter.dismiss(cx);cx.notify();}
      else if(cmd.startsWith('select-branch-')){const b=this.groups[Number(cmd.slice(14))-1];if(b)this.browse(b,cx);}
      else if(cmd.startsWith('select-commit-')){const c=this.history[Number(cmd.slice(14))-1];if(c)this.selectCommit(c,cx);}
      else if(cmd.startsWith('select-file-')){const f=this.commitFiles[Number(cmd.slice(12))-1];if(f)this.showFile(f,cx);}
    }});
  }
  key(){const p=workspaceProject();return JSON.stringify([p?.id,p?.on,visibleRepositories(p,get('repositories'),get('git-filters')).map(r=>[r.id,r.root])]);}
  visible(){
    if(get('dock')!=='branches')return false;
    const shown=node=>Boolean(node&&!node.hidden&&(node.id==='branches'||(node.children||[])
      .some(child=>(node.type!=='stack'||child.id===(node.active||node.children[0]?.id))&&shown(child))));
    return shown(layout());
  }
  refreshIfDue(cx){
    // Invalidate a departed project even while this retained panel is hidden.
    if(this.project!==get('project')){this.refresh(cx);return;}
    if(window()?.active===false||!this.visible())return;
    // A cancelled/failed native task may not run its JS finally block.
    if(this.loading&&this.scanTask?.is_done()){this.loading=false;this.again=true;}
    const context=this.key();
    if(context!==this.context||get('refresh')!==this.revision||!this.loading&&(this.again||Date.now()-(this.loadedAt||0)>15000))this.refresh(cx,context);
  }
  begin(){if(get('git-busy'))return false;this.operation=holdGitOperation('branches');return true;}
  end(){releaseGitOperation(this.operation);this.operation=null;}
  columnWidths(){
    const saved=get('git-column-widths');
    const left=Number.isFinite(saved?.left)?Math.max(160,Math.min(500,saved.left)):240;
    const right=Number.isFinite(saved?.right)?Math.max(180,Math.min(600,saved.right)):280;
    const revision=Number.isSafeInteger(saved?.revision)&&saved.revision>=0?saved.revision:0;
    // Only completed user drags update preferences; fitting is presentation-only.
    const width=this.columnViewportWidth;
    const room=width>0?Math.max(0,width-8-180-160-180):Infinity;
    const extra=left-160+right-180,scale=extra?Math.min(1,room/extra):1;
    return {left:160+(left-160)*scale,right:180+(right-180)*scale,revision};
  }
  saveColumnWidths(sizes){
    if(!Array.isArray(sizes)||sizes.length!==3||!sizes.every(n=>Number.isFinite(n)&&n>0))return;
    const left=Math.max(160,Math.min(500,sizes[0])),right=Math.max(180,Math.min(600,sizes[2]));
    const old=get('git-column-widths');if(old?.left===left&&old?.right===right)return;
    const revision=Number.isSafeInteger(old?.revision)&&old.revision>=0?old.revision+1:1;
    put('git-column-widths',{left,right,revision});
  }
  refresh(cx,context=this.key()){
    // Clear the previous project's view before waiting for any running scan or Git operation.
    this.project=get('project');
    if(context!==this.context){this.generation++;this.context=context;this.loadedAt=0;this.branchPage=0;this.treeCursor=0;this.visibleRows=[];this.history=[];this.scans=[];this.groups=[];this.selectedBranch=null;this.checkoutMenu=null;this.checkoutChoice=null;this.dialog=null;this.actionError=null;this.error=null;this.detail=null;this.detailError=null;this.detailLoading=false;this.selectedCommit=null;this.commitFiles=[];this.diffText=null;this.diffRows=[];this.detailGeneration++;this.diffGeneration++;}
    if(this.loading||get('git-busy')||!this.visible()){this.again=true;return;}
    const p=workspaceProject(),generation=++this.generation;
    const repositories=visibleRepositories(p,get('repositories'),get('git-filters'));
    this.loading=true;this.again=false;this.revision=get('refresh');
    put('branches-context',{project:p?.id,phase:'loading',repositories:repositories.length,branches:this.groups.length,commits:this.history.length,errors:null});
    const current=()=>generation===this.generation&&context===this.key();
    try{this.scanTask=cx.spawn(async cx=>{try{
      await cx.sleep(0); // Leave the render/initialization turn before processing scan data.
      const scans=[],errors=[];let paused=false;
      if(p&&this.recoveredProject!==p.id){this.recoveredProject=p.id;
        try{const recovery=await workspaceOperation({action:'recover',root:p.root},p.on);if(recovery.pending?.length&&current()){this.pendingTransfer={project:p.id,workspace:recovery.pending[0]};put('checkout-result',this.pendingTransfer);}}
        catch(error){errors.push('Transfer recovery: '+String(error.message||error));}}
      await mapConcurrent(repositories,3,async repo=>{
         if(!current())return;
         if(!this.visible()){paused=true;return;}
         try{scans.push(await gitData({action:'scan',repository:repo,limit:this.limit},p.on));}
        catch(error){errors.push(`${repo.name}: ${error.message||error}`);}});
      if(!current())return;
      if(paused||!this.visible()){this.again=true;return;}
      await cx.sleep(0);
      if(!current())return;
      const groups=branchGroups(scans);
      await cx.sleep(0);
      if(!current())return;
      this.scans=scans;this.groups=groups;this.error=errors.join('\n')||null;
      put('branches-context',{project:p?.id,phase:'graph',repositories:scans.length,branches:groups.length,commits:0,errors:this.error});
      const inventory=get('repositories')||{},scan=inventory[p?.id];
      if(scan&&!get('git-busy')){const next={...scan,repositories:scan.repositories.map(r=>{const found=scans.find(s=>s.repository.id===r.id);return found?{...r,refs:found.refs.filter(ref=>ref.kind==='local'),worktrees:found.worktrees}:r;})};
        if(JSON.stringify(next)!==JSON.stringify(scan))put('repositories',{...inventory,[p.id]:next});}
      await this.buildGraph(generation,context,cx);
    }catch(error){if(current()){this.error=String(error.message||error);put('branches-context',{project:p?.id,phase:'error',errors:this.error});}}
      finally{this.loading=false;this.loadedAt=Date.now();cx.notify();if(this.visible()&&(this.again||!current()))this.refresh(cx);}});
    }catch(error){this.loading=false;this.loadedAt=Date.now();this.error=String(error.message||error);}
  }
  async buildGraph(generation,context,cx){
    await cx.sleep(0);
    if(generation!==this.generation||context!==this.key())return;
    const rows=joinHistories(this.scans);
    await cx.sleep(0);
    if(generation!==this.generation||context!==this.key())return;
    const request=graphRequest(this.scans,rows);
    // Layout runs locally even for remote repositories: graph data is portable.
    const cacheKey=JSON.stringify(request);
    const graph=this.graphCache?.key===cacheKey?this.graphCache.value:await gitData({action:'layout',...request});
    this.graphCache={key:cacheKey,value:graph};
    if(generation!==this.generation||context!==this.key())return;
    this.history=graph.rows.map(row=>({...rows[Number(row.id)],elements:row.elements}));this.graphColumns=graph.width;
    put('branches-context',{project:workspaceProject()?.id,phase:'ready',engine:graph.engine,repositories:this.scans.length,branches:this.groups.length,commits:this.history.length,errors:this.error});cx.notify();
  }
  browse(branch,cx){
    if(this.context!==this.key()||!this.groups.includes(branch))return;
    this.checkoutMenu=null;
    this.selectedBranch=branch;
    const heads=new Set(branch.members.map(m=>commitId(m.repository.id,m.ref.hash)));
    const index=this.history.findIndex(c=>heads.has(c.key));
    if(index>=0){this.logScroll.scroll_to_item(index,'center');this.selectCommit(this.history[index],cx);}
    cx.notify();
  }
  offerBranchMenu(branch,cx,event){if(branch&&this.context===this.key()&&this.groups.includes(branch)&&!get('git-busy')){this.selectedBranch=branch;this.checkoutMenu={branch,context:this.context};this.contextMenu.open(event);cx.notify();}}
  branchStars(){const saved=get('branch-stars')?.[workspaceProject()?.id];return new Set(Array.isArray(saved)?saved:[]);}
  toggleStar(branch,cx){
    const project=workspaceProject();if(!project||branch.detached)return;
    const all=get('branch-stars')||{},stars=this.branchStars(),key=branchStarKey(branch);
    stars.has(key)?stars.delete(key):stars.add(key);put('branch-stars',{...all,[project.id]:[...stars]});
    this.branchPage=0;this.treeCursor=0;this.prepareBranchRows(cx,stars);cx.notify();
  }
  menuAction(menu,action,cx){
    this.checkoutMenu=null;
    if(menu.context!==this.key()||!this.groups.includes(menu.branch)||get('git-busy')||!branchMenuActions(menu.branch).some(a=>a.id===action&&a.enabled)){cx.notify();return;}
    if(action==='star')this.toggleStar(menu.branch,cx);
    else if(action==='checkout')this.checkout(menu.branch,cx);
    else if(action==='create')this.askCreate(cx,menu.branch);
    else if(action==='rename'){
      this.dialog={kind:'rename',project:workspaceProject()?.id,context:this.key(),from:menu.branch};
      this.createError=null;this.name.set_value(menu.branch.name);this.name.focus();
    }else if(action==='delete'){
      this.dialog={kind:'delete',project:workspaceProject()?.id,context:this.key(),from:menu.branch};
      this.createError=null;this.name.blur();this.remote.blur();
    }else this.branchOperation(action,menu.branch,cx);
    cx.notify();
  }
  treeKey(e,cx){
    const rows=this.visibleRows;if(!rows.length)return;
    if(e.key==='up'||e.key==='down'){this.treeCursor=Math.max(0,Math.min(rows.length-1,this.treeCursor+(e.key==='down'?1:-1)));this.branchPage=Math.floor(this.treeCursor/BRANCH_PAGE);this.scroll.scroll_to_item(this.treeCursor%BRANCH_PAGE);cx.stop_propagation();cx.notify();}
    const row=rows[this.treeCursor];
    if(e.key==='enter'){if(row?.ref)this.offerBranchMenu(row.ref,cx);else if(row){this.toggled.has(row.key)?this.toggled.delete(row.key):this.toggled.add(row.key);cx.notify();}cx.stop_propagation();}
    if(e.key==='escape'){this.checkoutMenu=null;cx.notify();}
    if(e.key==='space'||e.key===' '){if(row?.ref)this.browse(row.ref,cx);cx.stop_propagation();}
  }
  pageBranches(page,cx){
    this.branchPage=Math.max(0,Math.min(Math.ceil(this.visibleRows.length/BRANCH_PAGE)-1,page));
    this.treeCursor=this.branchPage*BRANCH_PAGE;this.checkoutMenu=null;this.scroll.scroll_to_item(0);cx.notify();
  }
  prepareBranchRows(cx,stars=this.branchStars()){
    const signature=JSON.stringify([this.query,[...this.toggled],[...stars]]),groups=this.groups;
    if(this.rowGroups===groups&&this.rowSignature===signature)return;
    this.rowGroups=groups;this.rowSignature=signature;
    this.visibleRows=[];
    const query=this.query,toggled=new Set(this.toggled);
    cx.spawn(async cx=>{
      await cx.sleep(0);
      if(this.groups!==groups||this.rowSignature!==signature)return;
      const rows=await menuRows({refs:{local:groups.filter(b=>b.kind==='local'),remote:groups.filter(b=>b.kind==='remote')},query,toggled,stars},()=>cx.sleep(0));
      if(this.groups!==groups||this.rowSignature!==signature)return;
      this.visibleRows=rows;
      this.branchPage=Math.max(0,Math.min(this.branchPage||0,Math.ceil(this.visibleRows.length/BRANCH_PAGE)-1));
      cx.notify();
    });
  }
  selectCommit(commit,cx){
    if(!commit?.repository||this.context!==this.key()||!this.history.includes(commit))return;
    const request=++this.detailGeneration;this.diffGeneration++;this.selectedCommit=commit.key;this.detail=null;this.commitFiles=[];this.diffText=null;this.detailLoading=true;
    this.diffRows=[];const context=this.key();cx.spawn(async cx=>{try{const d=await gitData({action:'details',root:commit.repository.root,hash:commit.hash},workspaceProject()?.on);
      if(request!==this.detailGeneration||context!==this.key())return;this.detail={...d,repository:commit.repository,key:commit.key};this.commitFiles=d.files;this.detailError=null;
      put('commit-details-context',{repository:commit.repository.name,hash:d.hash,parents:d.parents.length,files:d.files.length,author:d.author,committer:d.committer,messageLoaded:Boolean(d.message)});
    }catch(error){if(request===this.detailGeneration)this.detailError=String(error.message||error);}finally{if(request===this.detailGeneration)this.detailLoading=false;cx.notify();}});cx.notify();
  }
  parent(hash,cx){const commit=this.detail;if(!commit)return;const request=++this.detailGeneration,context=this.key();this.diffGeneration++;this.diffText=null;this.diffRows=[];
    cx.spawn(async cx=>{try{const d=await gitData({action:'details',root:commit.repository.root,hash:commit.hash,parent:hash},workspaceProject()?.on);if(request!==this.detailGeneration||context!==this.key())return;this.detail={...d,repository:commit.repository,key:commit.key};this.commitFiles=d.files;cx.notify();}catch(error){if(request===this.detailGeneration)this.detailError=String(error);cx.notify();}});}
  showFile(file,cx){const commit=this.detail;if(!commit)return;const request=++this.diffGeneration,context=this.key();this.diffText='Loading diff…';this.diffRows=[];this.diffTruncated=false;
    cx.spawn(async cx=>{try{const d=await gitData({action:'diff',root:commit.repository.root,hash:commit.hash,parent:commit.parent,path:file.path,oldPath:file.oldPath},workspaceProject()?.on);
      if(request!==this.diffGeneration||context!==this.key())return;this.diffText=d.text||'No text changes';this.diffTruncated=d.truncated;this.prepareDiff();
      put('history-diff-context',{hash:commit.hash,path:file.path,parent:commit.parent,rows:this.diffRows.length,mode:this.diffMode});
    }catch(error){if(request===this.diffGeneration)this.diffText=String(error.message||error);}finally{cx.notify();}});}
  verifySignature(cx){const commit=this.detail,request=this.detailGeneration;if(!commit)return;
    cx.spawn(async cx=>{try{const result=await gitData({action:'signature',root:commit.repository.root,hash:commit.hash},workspaceProject()?.on);
      if(request===this.detailGeneration)this.detail={...this.detail,signature:[result.status,result.signer,result.fingerprint].filter(Boolean).join(' · ')};
    }catch(error){if(request===this.detailGeneration)this.detailError=String(error);}finally{cx.notify();}});}
  async runWorkspace(request,project,cx){
    const result=await workspaceOperation(request,project.on),workspace=result.workspace;
    if(workspace?.members.length)registerWorkspace(project,workspace);
    if(workspace){put('checkout-result',{project:project.id,workspace});
      this.pendingTransfer=workspace.transfers?.some(t=>t.state!=='complete')?{project:project.id,workspace}:null;
      this.error=workspace.errors?.join('\n')||null;
    }
    this.end();
    if(workspace?.members.length&&workspaceProject()?.id===project.id){selectWorkspace(workspace.id);run('workbench-nav.git',{});}
    refreshRepositories();this.refresh(cx);return result;
  }
  prepareDiff(){const lines=(this.diffText||'').split('\n'),first=lines.findIndex(l=>l.startsWith('@@ '));
    this.diffRows=first<0?[]:(this.diffMode==='split'?sideBySide:unified)(lines.slice(first),5000);this.diffScroll?.scroll_to_item(0);}
  checkout(branch,cx,paths={}){
    const project=workspaceProject();if(!branch||!project||this.context!==this.key()||!this.groups.includes(branch)||get('git-busy'))return;
    if(this.pendingTransfer?.project===project.id){this.error='Finish the pending portable-edit transfer before starting another checkout.';cx.notify();return;}
    const ambiguous=branch.members.find(m=>m.worktrees.length>1&&!paths[m.repository.id]);
    if(ambiguous){this.checkoutChoice={project:project.id,branch,member:ambiguous,paths};cx.notify();return;}
    if(!this.begin())return;
    if(branch.detached){this.end();const path=branch.members[0].worktrees[0].path,w=allWorkspaces().find(w=>w.members.some(m=>m.cwd===path));if(w){selectWorkspace(w.id);run('workbench-nav.git',{});}return;}
    const enabled=visibleRepositories(project,get('repositories'),get('git-filters'));
    const request={action:'checkout',root:project.root,name:branch.name,remote:branch.kind==='remote',repositories:enabled,
      sources:activeWorkspace()?.members||[],carry:true,paths};
    this.error=null;cx.spawn(async cx=>{try{await this.runWorkspace(request,project,cx);}catch(error){this.error=String(error.message||error);}finally{if(this.busy)this.end();cx.notify();}});cx.notify();
  }
  resume(cx){const pending=this.pendingTransfer;if(!pending||pending.project!==workspaceProject()?.id||!this.begin())return;
    cx.spawn(async cx=>{try{const result=await workspaceOperation({action:'resume',transfers:pending.workspace.transfers.filter(t=>t.state!=='complete'),resolved:true},workspaceProject().on);pending.workspace.transfers=result.transfers;put('checkout-result',pending);this.pendingTransfer=null;this.error=null;}
      catch(error){this.error=String(error.message||error);}finally{this.end();put('refresh',Date.now());this.refresh(cx);cx.notify();}});}
  askCreate(cx,branch=this.selectedBranch){if(get('git-busy')||this.context!==this.key()||branch&&!this.groups.includes(branch))return;this.dialog={kind:'create',project:workspaceProject()?.id,context:this.context,from:branch};this.createError=null;this.name.set_value('');this.name.focus();cx.notify();}
  submitDialog(cx){
    const d=this.dialog;if(!d||d.context!==this.key()||get('git-busy'))return;
    if(d.kind==='create')return this.create(cx);
    if(d.kind==='delete'){
      if(!d.from.members.some(m=>m.worktrees?.length))this.branchOperation('delete',d.from,cx);
      return;
    }
    if(d.kind==='delete-remote'){
      this.branchOperation('delete-remote',d.from,cx,{targets:Object.fromEntries(d.destinations.map(t=>[t.repository,{remote:t.remote,branch:t.branch,urls:t.urls}]))});
      return;
    }
    const value=this.name.value().trim();if(!value)return;
    if(d.kind==='rename')this.branchOperation('rename',d.from,cx,{newName:value});
    else if(d.kind==='push'){
      if(d.destinations.some(t=>!t.remotes.includes(t.selected)))return;
      this.branchOperation('push',d.from,cx,{targets:Object.fromEntries(d.destinations.map(t=>[t.repository,{remote:t.selected,branch:value}]))});
    }
  }
  branchOperation(action,branch,cx,options={}){
    const project=workspaceProject(),context=this.key();
    const fromDialog=this.dialog?.from===branch&&this.dialog.context===context;
    if(!project||context!==this.context||!this.groups.includes(branch)&&!fromDialog||!branchMenuActions(branch).some(a=>a.id===action&&a.enabled)||!this.begin())return;
    if(action==='delete'){this.generation++;this.again=true;}
    const enabled=visibleRepositories(project,get('repositories'),get('git-filters'));
    const repositories=branch.members.filter(m=>enabled.some(r=>r.id===m.repository.id)).map(m=>({...m.repository,expected:m.ref.hash}));
    this.actionError=null;this.createError=null;
    cx.spawn(async cx=>{try{
      const request={action,name:branch.name,kind:branch.kind,repositories,...options};
      if(action==='delete-remote'&&!options.targets){
        const plan=await workspaceOperation({...request,action:'delete-remote-plan'},project.on);
        if(context!==this.key())return;
        this.dialog={kind:'delete-remote',project:project.id,context,from:branch,destinations:plan.destinations};
        this.name.blur();this.remote.blur();return;
      }
      if(action==='push'&&!options.targets){
        const plan=await workspaceOperation({...request,action:'push-plan'},project.on);
        if(context!==this.key())return;
        if(plan.destinations.some(t=>!t.remote||!t.branch||t.remotes.length>1)){
          this.dialog={kind:'push',project:project.id,context,from:branch,destinations:plan.destinations.map(t=>({...t,selected:t.remotes.includes(t.remote)?t.remote:t.remotes.includes('origin')?'origin':t.remotes[0]}))};
          this.name.set_value(branch.name);this.name.focus();return;
        }
      }
      if(context!==this.key())return;
      const result=await workspaceOperation(request,project.on);
      if(action==='rename')renameWorkspaceBranches(project,branch.name,options.newName.trim(),result.results);
      if(action==='delete')deleteWorkspaceBranches(project,branch.name,result.results);
      if(context!==this.key())return;
      const failed=result.results.filter(r=>!r.ok),completed=result.results.filter(r=>r.ok).map(r=>r.name);
      this.actionError=failed.length?`${completed.length?'Completed: '+completed.join(', ')+'. ':''}${failed.map(r=>r.name+': '+r.error).join('\n')}`:null;
      if((action==='delete'||action==='delete-remote')&&failed.length){const untouched=repositories.filter(r=>!result.results.some(done=>done.repository===r.id));if(untouched.length)this.actionError+='\nNot attempted: '+untouched.map(r=>r.name).join(', ');}
      this.dialog=null;this.name.blur();this.remote.blur();
    }catch(error){if(context===this.key()){this.actionError=String(error.message||error);if(this.dialog)this.createError=this.actionError;}}
      finally{this.end();put('refresh',Date.now());refreshRepositories();this.refresh(cx);cx.notify();}
    });cx.notify();
  }
  create(cx){const p=workspaceProject(),name=this.name.value().trim();if(!name||p?.id!==this.dialog?.project||this.dialog.context!==this.key()||!this.begin())return;
    const from=this.dialog.from;const enabled=visibleRepositories(p,get('repositories'),get('git-filters'));
    const repos=from?from.members.filter(m=>enabled.some(r=>r.id===m.repository.id)).map(m=>({...m.repository,expected:m.ref.hash})):enabled;
    cx.spawn(async cx=>{try{await this.runWorkspace({action:'create',root:p.root,name,repositories:repos,sources:activeWorkspace()?.members||[],from:from?Object.fromEntries(from.members.map(m=>[m.repository.id,m.ref.full])):{}},p,cx);this.dialog=null;this.name.blur();}
      catch(error){this.createError=String(error.message||error);}finally{if(this.busy)this.end();cx.notify();}});}
  fetch(cx){const p=workspaceProject(),context=this.key(),repos=visibleRepositories(p,get('repositories'),get('git-filters'));if(!p||!this.begin())return;
    this.actionError=null;
    cx.spawn(async cx=>{try{const errors=[];for(const r of repos){const result=await gitExec('env',['GIT_TERMINAL_PROMPT=0','git','fetch','--all','--prune'],{cwd:r.root,on:p.on,timeout:120000});if(result.code)errors.push('Fetch failed for '+r.name+': '+result.stderr);}if(context===this.key())this.actionError=errors.join('\n')||null;}
      catch(error){if(context===this.key())this.actionError='Fetch failed: '+String(error.message||error);}finally{this.end();refreshRepositories();this.refresh(cx);cx.notify();}});}
  tool(id,name,tip,action,enabled=true){const t=theme();return div().id(id).size(26).flex_none().rounded(RADIUS.control).flex().items_center().justify_center().tooltip(tip)
    .when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>action(cx))).child(icon(name));}
  button(id,label,action,selected=false,enabled=true){const t=theme();return div().id(id).h(26).px(7).flex_none().flex().items_center().rounded(RADIUS.control).bg(selected?t.selected:t.chrome)
    .text_color(enabled?t.foreground:t.dim).when(enabled,e=>e.cursor_pointer().hover(s=>s.bg(selected?t.selected:t.hover)).on_click((_e,cx)=>action(cx))).child(label);}
  graphCell(c,t){const width=Math.max(42,this.graphColumns*14+12),colors=[t.ansi4,t.ansi2,t.ansi5,t.ansi3,t.ansi6,t.ansi1],x=i=>10+i*14;
    const edges=c.elements.filter(e=>e.kind==='edge'),nodes=c.elements.filter(e=>e.kind==='node');
    return div().w(width).h(28).flex_none().relative().overflow_hidden().children(edges.flatMap(e=>{
      const x1=x(e.position),x2=x(e.other),y1=14,y2=e.direction==='UP'?-14:42;
      const pieces=e.style==='SOLID'?1:5;const out=[];
      for(let i=0;i<pieces;i++){const a=i/pieces,b=e.style==='SOLID'?1:(i+0.55)/pieces;
        const p=PathBuilder.stroke(1.5).move_to(x1+(x2-x1)*a,y1+(y2-y1)*a).line_to(x1+(x2-x1)*b,y1+(y2-y1)*b);
        out.push(globalThis.window.paint_path(p.build(),colors[Math.abs(e.color)%colors.length]).absolute().left(0).top(0).w(width).h(28));}
      if(e.arrow)out.push(div().absolute().left(x1-4).top(e.direction==='UP'?0:16).text_size(10).child(e.direction==='UP'?'⌃':'⌄'));return out;
    })).children(nodes.map(e=>div().absolute().left(x(e.position)-3).top(11).size(6).rounded(RADIUS.circle).bg(colors[Math.abs(e.color)%colors.length])));}
  render(cx){
    if(!checking())this.refreshIfDue(cx);
    const t=theme(),active=activeWorkspace();
    const columns=this.columnWidths();
    const stars=this.branchStars();
    if(!checking())this.prepareBranchRows(cx,stars);
    this.branchPage=Math.max(0,Math.min(this.branchPage||0,Math.ceil(this.visibleRows.length/BRANCH_PAGE)-1));
    const pageStart=this.branchPage*BRANCH_PAGE,pageRows=this.visibleRows.slice(pageStart,pageStart+BRANCH_PAGE),context=this.context;
    const left=v_flex().size_full().min_h(0).min_w(0).p(4).gap(4).rounded(RADIUS.panel).bg(t.background)
      .child(h_flex().h(30).flex_none().items_center().px(6).rounded(RADIUS.panel).bg(t.chrome).child(div().flex_1().min_w(0).truncate().font_semibold().child('Branches'))
        .child(this.tool('branch-new','add','New branch across included repositories',cx=>this.askCreate(cx),!get('git-busy')))
        .child(this.tool('branch-fetch','fetch','Fetch all included repositories',cx=>this.fetch(cx),!get('git-busy')))
        .child(this.tool('branch-refresh','refresh','Refresh',cx=>{refreshRepositories();this.refresh(cx);},!get('git-busy'))).child(this.repositoryFilter.render(t)))
      .child(div().h(28).flex_none().px(6).border_1().border_color(t.input).rounded(RADIUS.control).child(Input.new(this.search).size_full().text_size(12)))
      .child(v_flex().id('branches-tree').flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).track_focus(this.handle)
        .on_key_down((e,cx)=>this.treeKey(e,cx))
        .children(pageRows.map((row,index)=>{
          const rowIndex=pageStart+index;
          const branch=row.ref,dirty=branch?.members.reduce((n,m)=>n+m.worktrees.reduce((n,w)=>n+(w.dirty||0),0),0)||0;
          const isActive=branch?.kind==='local'&&active?.members.some(m=>m.branch===branch.name&&branch.members.some(b=>b.repository.id===m.repository));
          const branchRow=h_flex().id('branch-row-'+row.key).h(27).flex_none().min_w(0).pl(6+(row.depth||0)*12).pr(6).gap(4).items_center().rounded(RADIUS.control)
            .bg(t.background).cursor_pointer().hover(s=>s.bg(t.hover))
            .on_click((_e,cx)=>{if(context!==this.context||context!==this.key())return;this.treeCursor=rowIndex;this.handle.focus();if(branch)this.browse(branch,cx);else{this.toggled.has(row.key)?this.toggled.delete(row.key):this.toggled.add(row.key);cx.notify();}})
            .on_mouse_down('right',(event,cx)=>{if(branch){this.treeCursor=rowIndex;this.handle.focus();this.offerBranchMenu(branch,cx,event);}})
            .child(icon(branch?(row.starred?'star':'branch'):row.open?'chevronDown':'chevronRight').when(isActive,e=>e.text_color(t.ansi2)))
            .child(div().flex_1().min_w(0).truncate().when(isActive,e=>e.font_semibold()).child(row.label))
            .when(Boolean(branch),e=>e.child(div().max_w(160).truncate().text_size(10).text_color(t.dim).child('['+branch.members.map(m=>m.repository.name.split('/').pop()).join(', ')+']')))
            .when(dirty>0,e=>e.child(div().text_size(10).text_color(t.ansi3).child(String(dirty))))
            .tooltip(branch?[branch.name,...branch.members.map(m=>`${m.repository.name}: ${m.worktrees.map(w=>w.path).join(', ')||'not checked out'}`)].join('\n'):row.label);
          return branchRow;
        })))
      .when(this.visibleRows.length>BRANCH_PAGE,e=>e.child(h_flex().h(28).flex_none().items_center().gap(4)
        .child(this.button('branch-page-prev','Previous',cx=>this.pageBranches(this.branchPage-1,cx),false,this.branchPage>0))
        .child(div().flex_1().text_size(10).text_color(t.dim).child(`${pageStart+1}–${Math.min(pageStart+BRANCH_PAGE,this.visibleRows.length)} / ${this.visibleRows.length}`))
        .child(this.button('branch-page-next','Next',cx=>this.pageBranches(this.branchPage+1,cx),false,pageStart+BRANCH_PAGE<this.visibleRows.length))))
      .when(this.loading,e=>e.child(div().h(22).text_size(11).text_color(t.dim).child('Loading Git history…')));
    const menu=this.checkoutMenu?.context===this.key()?this.checkoutMenu:null;
    const branchMenu=menu&&v_flex().w(260).p(4).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down_out((_e,cx)=>{this.checkoutMenu=null;cx.notify();})
      .on_key_down((e,cx)=>{if(e.key==='escape'){this.checkoutMenu=null;cx.notify();}})
      .children(branchMenuActions(menu.branch,stars.has(branchStarKey(menu.branch))).map(action=>div().id('branch-action-'+action.id).h(28).px(8).flex_none().flex().items_center().rounded(RADIUS.control)
        .text_color(action.enabled&&!get('git-busy')?t.foreground:t.dim)
        .when(action.enabled&&!get('git-busy'),e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>this.menuAction(menu,action.id,cx)))
        .child(action.label)));
    const field=(state)=>div().h(27).flex_1().min_w(60).px(6).border_1().border_color(t.input).rounded(RADIUS.control).child(Input.new(state).size_full().text_size(11));
    const history=v_flex().size_full().min_h(0).min_w(Math.max(500,this.graphColumns*14+360)).p(4).gap(4).rounded(RADIUS.panel).bg(t.background)
      .child(h_flex().h(23).flex_none().gap(6).px(4).text_size(10).text_color(t.dim).child(div().w(Math.max(42,this.graphColumns*14+12)).child('Graph'))
        .child(div().flex_1().child('Commit / references')).child(div().w(90).child('Author')).child(div().w(75).child('Date')).child(div().w(62).child('Hash')))
      .child(div().flex_1().min_h(0).relative().child(v_virtual_list('git-history',this.history.length,28,i=>this.history[i].key,(range)=>this.history.slice(range.start,range.end).map(c=>
        h_flex().h(28).gap(6).px(4).items_center().rounded(RADIUS.control).bg(c.key===this.selectedCommit?t.selected:t.background)
          .child(this.graphCell(c,t)).child(h_flex().flex_1().min_w(0).gap(4).items_center()
            .child(div().w(5).h(18).rounded(RADIUS.detail).bg(t.ansi4).tooltip(c.repository.name))
            .children(c.refs.slice(0,4).map(r=>div().max_w(150).px(5).rounded(RADIUS.control).bg(t.raised).text_size(10).text_color(r.kind==='remote'?t.ansi5:r.kind==='tag'?t.ansi3:t.ansi2).truncate().child(r.name)))
            .when(c.worktrees.some(w=>w.dirty),e=>e.child(div().px(5).rounded(RADIUS.control).text_size(10).text_color(t.ansi3).child(`${c.worktrees.reduce((n,w)=>n+(w.dirty||0),0)} uncommitted`)))
            .child(div().flex_1().truncate().child(c.subject)))
          .child(div().w(90).truncate().text_size(11).text_color(t.dim).child(c.author))
          .child(div().w(75).text_size(10).text_color(t.dim).child(c.commitDate.slice(0,10)))
          .child(div().w(62).text_size(10).text_color(t.dim).child(c.hash.slice(0,8)))))
        .track_scroll(this.logScroll).on_item_click((key,cx)=>this.selectCommit(this.history.find(c=>c.key===key),cx)).size_full())
        .child(Scrollbar.vertical('git-history').mode('always').absolute().inset_0()))
      .when(this.scans.some(s=>s.limited),e=>e.child(this.button('history-more',this.loading?'Loading…':'Load older',cx=>{if(!this.loading){this.limit+=300;this.refresh(cx);}})));
    const d=this.detail;
    const metadata=v_flex().min_h(0).min_w(0).size_full().p(6).gap(4).overflow_y_scrollbar().id('commit-metadata')
      .child(div().font_semibold().child(this.detailLoading?'Loading commit…':d?.message.split('\n')[0]||'Select a commit'))
      .when(Boolean(d),e=>e.child(div().text_size(11).child(d.repository.name))
        .child(div().id('copy-full-hash').text_size(10).truncate().tooltip(d.hash).text_color(t.accent).cursor_pointer().on_click((_e,cx)=>cx.write_to_clipboard(d.hash)).child(d.hash))
        .child(div().text_size(11).child(`Author: ${d.author} <${d.email}>\n${d.date}`))
        .child(div().text_size(11).child(`Committer: ${d.committer} <${d.committerEmail}>\n${d.commitDate}`))
        .child(div().text_size(11).child(`Signature: ${d.signature}`))
        .when(d.signature.startsWith('Present'),e=>e.child(this.button('verify-commit-signature','Verify signature',cx=>this.verifySignature(cx))))
        .child(div().text_size(11).child(d.message))
        .child(div().text_size(10).text_color(t.dim).child('Containing refs: '+d.containing.map(r=>r.replace(/^refs\/(heads|remotes|tags)\//,'')).join(', ')))
        .children(d.parents.map((p,i)=>this.button('parent-'+p,`Parent ${i+1}: ${p.slice(0,10)}`,cx=>this.parent(p,cx),p===d.parent))))
      .when(Boolean(this.detailError),e=>e.child(div().text_color(t.ansi1).child(this.detailError)));
    const cell=side=>h_flex().flex_1().min_w(0).gap(5).px(3).h(20).bg(side?.type==='add'?t.ansi2+'22':side?.type==='del'?t.ansi1+'22':t.background)
      .child(div().w(32).flex_none().text_right().text_color(t.dim).child(String(side?.number||''))).child(div().flex_1().truncate().child(side?.text||''));
    const files=v_flex().size_full().min_h(0).min_w(0).p(5).gap(3).overflow_hidden()
      .child(v_flex().id('commit-files').h(Math.min(160,Math.max(25,this.commitFiles.length*25))).min_h(0).flex_none().overflow_y_scrollbar()
        .children(this.commitFiles.map(f=>div().id('file-'+f.path).h(25).flex_none().px(5).rounded(RADIUS.control).cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>this.showFile(f,cx))
          .truncate().tooltip(f.path).child(`${f.status} ${f.oldPath!==f.path?f.oldPath+' → ':''}${f.path}`))))
      .when(Boolean(this.diffText),e=>e.child(this.button('history-diff-mode',this.diffMode==='split'?'Side by side':'Unified',cx=>{this.diffMode=this.diffMode==='split'?'unified':'split';this.prepareDiff();cx.notify();})))
      .child(div().flex_1().min_h(0).relative().child(v_virtual_list('history-file-diff',this.diffRows.length,20,i=>String(i),range=>this.diffRows.slice(range.start,range.end).map(row=>
        row.kind==='hunk'?div().h(20).text_color(t.dim).text_size(10).truncate().child(row.text):h_flex().h(20).font_family(settings().font_family||'JetBrains Mono').text_size(11)
          .when(this.diffMode==='split',e=>e.child(cell(row.left)).child(cell(row.right)))
          .when(this.diffMode==='unified',e=>e.child(cell(row.right||row.left)))))
        .track_scroll(this.diffScroll).size_full()).child(Scrollbar.vertical('history-file-diff').absolute().inset_0()))
      .when(Boolean(this.diffText&&!this.diffRows.length),e=>e.child(div().text_size(11).child(this.diffText)))
      .when(Boolean(this.diffTruncated),e=>e.child(div().text_color(t.dim).child('Diff preview limited to 1 MiB')));
    const detail=v_flex().size_full().min_h(0).min_w(0).p(4).rounded(RADIUS.panel).bg(t.background).overflow_hidden()
      .child(v_resizable('git-details').flex_1().min_h(0).child(resizable_panel().size(160).size_range(60,600).child(metadata)).child(resizable_panel().size_range(60,2000).child(files)));
    const anchor=div().w(0).h(0);
    return v_flex().size_full().min_h(0).min_w(0).relative().p(WORKSPACE.outerInset).gap(4).bg(t.canvas).text_color(t.foreground).text_size(12)
      .on_mouse_down('right',(event,cx)=>this.contextMenu.position(event,cx))
      .child(this.contextMenu.layer('branch-menu-popup',branchMenu))
      .child(this.transferResolution.render(t).absolute().top(WORKSPACE.outerInset).left(WORKSPACE.outerInset))
      .child(Popup.new('checkout-path-popup',div().h(0).w(0)).absolute().top(WORKSPACE.outerInset).left(WORKSPACE.outerInset).anchor('top_left').when(Boolean(this.checkoutChoice),e=>e.content(v_flex().w(500).p(12).gap(6).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border)
        .child(div().font_semibold().child('Choose checkout · '+this.checkoutChoice.member.repository.name))
        .children(this.checkoutChoice.member.worktrees.map(w=>this.button('choose-path-'+w.path,w.path,cx=>{
          const choice=this.checkoutChoice;this.checkoutChoice=null;if(choice.project===workspaceProject()?.id)this.checkout(choice.branch,cx,{...choice.paths,[choice.member.repository.id]:w.path});})))
         .child(this.button('cancel-path-choice','Cancel',cx=>{this.checkoutChoice=null;cx.notify();})))))
      .child(Popup.new('new-branch-popup',anchor).absolute().top(WORKSPACE.outerInset).left(WORKSPACE.outerInset).anchor('top_left').when(Boolean(this.dialog),e=>e.content(v_flex().w(420).p(12).gap(10).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border)
        .on_key_down((event,cx)=>{if(event.key==='escape'&&!this.busy){this.dialog=null;this.name.blur();this.remote.blur();cx.stop_propagation();cx.notify();}})
        .child(div().font_semibold().child(this.dialog.kind==='delete-remote'?'Delete Remote Branch?':this.dialog.kind==='delete'?'Delete Branch?':this.dialog.kind==='rename'?'Rename branch':this.dialog.kind==='push'?'Push destination':'New branch from selected branch'))
        .child(div().text_size(11).child((this.dialog.kind==='create'?'From: ':'Branch: ')+(this.dialog.from?.name||'each repository’s main-checkout HEAD')))
        .when(this.dialog.kind==='push',e=>e.children(this.dialog.destinations.map((target,index)=>v_flex().gap(4)
          .child(div().text_size(11).child(target.name+' → '+(target.selected||'No configured remote')))
          .child(h_flex().gap(4).children(target.remotes.map((remote,i)=>this.button(`push-target-${index}-${i}`,remote,cx=>{target.selected=remote;cx.notify();},target.selected===remote))))))
          .child(div().text_size(11).child('Destination branch:')))
        .when(this.dialog.kind==='delete',e=>e.child(div().text_size(11).child('Delete this local branch in the included repositories below. Git will refuse unmerged or checked-out branches.'))
          .child(v_flex().id('delete-branch-repositories').h(Math.min(180,Math.max(28,this.dialog.from.members.length*48))).flex_none().overflow_y_scrollbar()
            .children(this.dialog.from.members.map(m=>v_flex().flex_none().gap(3).py(4).child(div().font_semibold().child(m.repository.name))
              .child(div().text_size(10).truncate().tooltip(m.repository.root).child(m.repository.root))
              .children((m.worktrees||[]).map(w=>div().text_size(11).text_color(t.ansi3).child('Checked out: '+w.path))))))
          .child(div().text_size(11).text_color(t.dim).child('Working directories and remote branches are kept.')))
        .when(this.dialog.kind==='delete-remote',e=>e
          .child(div().text_size(11).child('Delete the branch on the following remote destinations? This affects everyone using them.'))
          .child(v_flex().id('delete-remote-destinations').max_h(220).overflow_y_scrollbar().gap(6)
            .children(this.dialog.destinations.map(t=>v_flex().gap(3)
              .child(div().font_semibold().child(t.name))
              .child(div().text_size(11).child(`Remote: ${t.remote} · Branch: ${t.branch}`)))))
          .child(div().text_size(11).text_color(t.dim).child('Local branches and worktrees are kept.')))
        .when(!['delete','delete-remote'].includes(this.dialog.kind),e=>e.child(field(this.name))).when(Boolean(this.createError),e=>e.child(div().text_color(t.ansi1).child(this.createError)))
        .child(h_flex().gap(6).child(this.button('create-branch',this.busy?'Working…':this.dialog.kind==='delete-remote'?'Delete Remote Branch':this.dialog.kind==='delete'?'Delete Branch':this.dialog.kind==='rename'?'Rename':this.dialog.kind==='push'?'Push':'Create',cx=>this.submitDialog(cx),false,
          !this.busy&&(this.dialog.kind!=='delete'||!this.dialog.from.members.some(m=>m.worktrees?.length))&&(this.dialog.kind!=='push'||this.dialog.destinations.every(t=>t.remotes.includes(t.selected)))))
          .child(this.button('cancel-branch','Cancel',cx=>{if(!this.busy){this.dialog=null;this.name.blur();this.remote.blur();cx.notify();}}))))))
      .when(Boolean(this.actionError||this.error),e=>e.child(h_flex().h(24).flex_none().gap(6)
        .child(div().flex_1().truncate().tooltip(this.actionError||this.error).text_color(t.ansi1).text_size(11).child(this.actionError||this.error))
        .child(div().text_size(11).cursor_pointer().on_click((_e,cx)=>{reloadGitEnvironment(workspaceProject()?.on);this.actionError=null;cx.notify();}).child('Reload Git environment'))
        .child(div().text_size(11).cursor_pointer().on_click((_e,cx)=>{this.actionError=null;cx.notify();}).child('Dismiss'))))
      .when(Boolean(this.pendingTransfer&&this.pendingTransfer.project===workspaceProject()?.id),e=>e.child(v_flex().gap(3)
        .child(div().text_color(t.ansi3).child('Portable edits need resolution. Original working copies are retained.'))
        .children(this.pendingTransfer.workspace.transfers.filter(t=>t.state!=='complete').map(tr=>div().id('resolution-'+tr.id).text_size(11).text_color(t.accent).cursor_pointer().tooltip(tr.resolution||tr.id)
          .on_click((_e,cx)=>{if(tr.state==='conflict')this.transferResolution.show(tr,workspaceProject()?.on,cx);else cx.write_to_clipboard(tr.id);}).child(tr.state==='conflict'?'Resolve: '+tr.destination:tr.id)))
        .child(this.button('transfer-resume','Continue resolved transfer',cx=>this.resume(cx)))))
      .child(v_flex().id('git-column-viewport').flex_1().min_h(0).min_w(0)
        .on_size_change((size,cx)=>{const width=Math.round(size.width/(settings().zoom||1));if(width>0&&width!==this.columnViewportWidth){this.columnViewportWidth=width;cx.notify();}})
        .child(h_resizable(`git-columns:${columns.revision}:${this.columnViewportWidth||0}:${columns.left}:${columns.right}`).flex_1().min_h(0).min_w(0)
        .on_resize(sizes=>this.saveColumnWidths(sizes))
        .child(resizable_panel().size(columns.left).size_range(160,500).child(div().size_full().min_w(0).pr(WORKSPACE.gutter).child(left)))
        .child(resizable_panel().size_range(180,10000).child(div().size_full().min_w(0).px(WORKSPACE.gutter)
          .child(div().id('git-history-width').size_full().min_w(0).rounded(RADIUS.panel).overflow_x_scrollbar().child(history))))
        .child(resizable_panel().size(columns.right).size_range(180,600).child(div().size_full().min_w(0).pl(WORKSPACE.gutter).child(detail)))));
  }
  close(){for(const state of [this.search,this.name,this.remote])state.release();this.scroll.release();this.logScroll.release();this.diffScroll.release();this.repositoryFilter.close();this.transferResolution.close();}
}
