import { View, div } from 'gpui-kit';
import { checking, props, nextCommand } from 'herdr';
import GitUi from './git/main.js';
import { setShared } from './git/fixture-herdr.js';
import { activeWorkspaceKey } from './git/workspaces.js';

// Real native components and real Commit methods, with memory-only repository data.
export default class CommitFixture extends View {
  init(_props, cx) {
    const project={id:'fixture',root:'/fixture',name:'Fixture',on:null};
    setShared('agent-workbench.projects',[project]);setShared('agent-workbench.project',project.id);
    setShared('agent-workbench.repositories',{fixture:{repositories:[{id:'repo',root:'/fixture',name:'Fixture',
      worktrees:[{path:'/fixture',branch:'main'}]}]}});
    const inert=new Proxy(cx,{get:(target,key)=>key==='timer'?{every(){}}:
      typeof target[key]==='function'?target[key].bind(target):target[key]});
    this.git=new GitUi();this.git.init({pinned:true},inert);
    const git=this.git;
    git.shown=()=>true;git.refresh=()=>{};git.follow=()=>{};
    git.root='/fixture';git.on=null;git.branch='main';git.workspace.context=activeWorkspaceKey();
    git.message='Preserve current behavior';git.textarea.set_value(git.message);
    const member={repository:'repo',cwd:'/fixture',name:'Fixture',branch:'main',on:null};
    const file={path:'sample',rawPath:'sample.txt',name:'sample.txt',member,status:'M',staged:'some',add:1,del:1};
    const detail={token:'fixture',stagedView:false,oldText:'one\nold\nthree\n',newText:'one\nnew\nthree\n',
      blocks:[{index:0,oldStart:1,oldCount:1,newStart:1,newCount:1}],
      lines:['@@ -1,3 +1,3 @@',' one','-old','+new',' three']};
    git.setFiles([file],new Map([[file.path,git.rowsOf(detail.lines)]]));
    git.details.set(file.path,detail);git.sources.set(file.path,['one','new','three']);git.rebuild();
    git.histories.set(git.reviewKey,{undo:['fixture-record'],redo:[]});
    this.mode(_props?.mode||props()?.mode||'split',cx);
    if(!checking())cx.spawn(async cx=>{for(;;){this.mode((await nextCommand()).split('.').pop(),cx);cx.notify();}});
  }
  mode(mode,cx) {
    const git=this.git;
    if(mode.startsWith('large-')){
      // Render a completed large snapshot. The model/selection logic is exercised
      // by the behavior test and the real async GitLab load, outside init's budget.
      const member={repository:'repo',cwd:'/fixture',name:'Fixture',branch:'main',on:null};
      const files=Array.from({length:9000},(_,i)=>({path:`large-${i}`,rawPath:`file-${i}.txt`,name:`file-${i}.txt`,
        member,status:'A',untracked:true,staged:i===8999?'all':'none',add:0,del:0}));
      const paths=files.map(f=>f.path),node={paths,staged:'some',name:'Unversioned Files'};
      git.files=files;git.byPath=new Map(files.map(f=>[f.path,f]));git.tree={paths};git.fileOrder=paths;
      git.treeRows=[{kind:'dir',key:'large-root',root:true,depth:0,node,open:true},
        ...files.map(f=>({kind:'file',key:f.path,file:f,depth:1}))];
      git.selected=null;git.items=[];git.sizes=[];git.splitView=null;git.reviewCompact=false;
      git.pageTree(mode==='large-first'?0:mode==='large-middle'?30:1000,cx);
      return;
    }
    this.height=mode==='compact'?80:640;
    git.editMenu=null;git.rollbackDialog=null;git.groupingOpen=false;git.submitting=false;git.draft=null;
    git.branches.dialog=null;git.branches.open=false;
    git.commentText='';git.saveComments([]);git.reviewCompact=mode==='compact';
    git.layout=mode==='unified'?'unified':'split';
    if(mode==='comments'){
      git.openDraft({path:'sample',side:'R',line:2,code:'new'},cx);
      git.commentText='Keep this line unchanged';git.saveDraft(cx);
    }
    if(mode==='draft')git.openDraft({path:'sample',side:'R',line:2,code:'new'},cx);
    if(mode==='rollback'||mode==='menu')git.files[0].staged='all';
    if(mode==='rollback')git.rollbackDialog={paths:['sample'],groups:[{root:git.root,on:null,files:[{path:'sample',token:'fixture'}]}]};
    if(mode==='grouping')git.groupingOpen=true;
    if(mode==='menu')git.changeMenu(null,cx,null,true);
    if(mode==='commit-push'){
      git.size={width:1000,height:640};
      git.branches.dialog={kind:'commit-push',location:{root:'/fixture',on:null,workspace:activeWorkspaceKey()},
        choices:[{member:{cwd:'/fixture',name:'Frontend'},remotes:['origin','mirror'],selected:null},
          {member:{cwd:'/fixture/backend',name:'Backend'},remotes:['upstream','fork'],selected:'fork'}]};
    }
    if(mode==='push'||mode==='push-remotes'||mode==='push-error'){
      git.size={width:1000,height:640};
      git.branches.dialog={kind:'push',location:{root:'/fixture',on:null,workspace:activeWorkspaceKey()},ref:{name:'main'},
        remotes:['origin','mirror'],target:{remote:'origin',branch:'main'},commits:[],total:0,tracked:false,isNew:true,
        info:{},collapsed:new Set(),menu:mode==='push-remotes'?'remotes':null,error:mode==='push-error'?'Cannot read branch':null};
    }
    if(mode==='resized'){
      git.messageAreaHeight=600;git.startMessageResize({position:{y:400}},cx);git.finishMessageResize({position:{y:272}},cx);
    }else setShared('agent-workbench.commit-message-height',32);
    git.rebuild();
  }
  render(cx) {
    return div().w(1000).h(this.height||640).child(this.git.render(cx));
  }
  close() { this.git.close(); }
}
