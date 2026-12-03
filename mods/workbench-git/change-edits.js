import { appHome, readTextFile, exec, setShared } from 'herdr';
import { activeWorkspaceKey } from './workspaces.js';
import { markBlocks, wordParts } from './change-model.js';
import { fileLines } from './diff.js';
import { pythonResult } from './python-helper.js';

// GitUi owns selection, snapshots and undo stacks. Every write captures its target.
export const changeEdits = {
  async editorCall(request,root=this.root,on=this.on) {
    if(!this.editorSource)this.editorSource=await readTextFile(`${appHome()}/mods/workbench-git/change_ops.py`);
    if(!this.editorSource)throw Error("Change editor helper is unavailable");
    const r=await exec("python3",["-c",this.editorSource,JSON.stringify(request)],{cwd:root,on,timeout:30000});
    if(r.code!==0)throw Error(r.stderr.trim()||"Python 3 is required for interactive change editing");
    return pythonResult(r.stdout,"Change editing failed");
  },

  async loadDetail(path,cx) {
    this.workspace?.selectTarget();
    const file=this.workspace?.file(path),root=file?.member.cwd||this.root,on=file?.member.on||this.on,staged=this.stagedView,request=++this.detailRequest;
    const workspaceContext=this.workspace?.context;
    this.detailLoading=true;
    try {
      const detail=await this.editorCall({action:"snapshot",path:file?.rawPath||path,staged},root,on);
      if(this.workspace&&workspaceContext!==activeWorkspaceKey())return;
      if(request!==this.detailRequest||root!==this.root||on!==this.on||path!==this.selected||root!==this.reviewLocation().cwd)return;
      if(this.details.get(path)?.token!==detail.token)this.copySelection=null;
      detail.stagedView=staged;this.details.set(path,detail);
      const entry=this.rowsOf(detail.lines);
      for(const mode of ["split","unified"])entry[mode].rows=markBlocks(entry[mode].rows,detail.blocks);
      if(!detail.lines.length)entry.notice=staged?"No staged text changes":"No text changes";
      for(const mode of ["split","unified"])for(const row of entry[mode].rows)if(row.kind==="line"&&row.left&&row.right&&row.left.type==="del"&&row.right.type==="add"){
        row.left.parts=wordParts(row.left.text,row.right.text);row.right.parts=wordParts(row.right.text,row.left.text);
      }
      this.diffs.set(path,entry);this.sources.set(path,fileLines(detail.newText));this.changeList=null;
      this.rebuild();this.detailError=null;
      setShared("agent-workbench.change-editor",{root,path,staged,blocks:detail.blocks.length,ready:true});
      if(this.restoreTop!=null){this.scroll.scroll_to_item(Math.min(this.restoreTop,Math.max(0,this.items.length-1)),"top");this.restoreTop=null;}
    }catch(error){if(request===this.detailRequest){this.details.delete(path);this.detailError=String(error.message||error);setShared("agent-workbench.change-editor",{root,path,staged,ready:false,error:this.detailError});this.diffs.set(path,{notice:this.detailError});this.rebuild();}}
    finally{if(request===this.detailRequest)this.detailLoading=false;cx.notify();}
  },

  history() {
    const key=this.reviewKey;
    if(!this.histories.has(key))this.histories.set(key,{undo:[],redo:[]});
    return this.histories.get(key);
  },

  performEdit(request,label,cx,historyDirection=null) {
    if(this.busy||this.loading||this.detailLoading||!this.matchesReview())return;
    const root=this.root,on=this.on,history=this.history(),top=this.top;
    if(this.workspace&&request.files){
      const targets=request.files.map(f=>({...f,target:this.workspace.file(f.path)}));
      if(targets.some(f=>!f.target||f.target.member.cwd!==root)){this.note="Select files from one checkout for this edit.";cx.notify();return;}
      request={...request,files:targets.map(({target,...f})=>({...f,path:target.rawPath}))};
    }
    this.busy=true;this.note=null;this.editMenu=null;this.rollbackDialog=null;
    cx.spawn(async cx=>{
      try {
        const result=await this.editorCall(request,root,on);
        if(historyDirection){history[historyDirection].pop();history[historyDirection==="undo"?"redo":"undo"].push(result.record);}
        else {history.undo.push(result.record);history.redo=[];if(history.undo.length>50)history.undo.shift();}
        this.keepSelected=this.selected;this.restoreTop=top;this.copySelection=null;this.done=label;
        setShared("agent-workbench.refresh",Date.now());
      }catch(error){this.note=String(error.message||error);}
      finally{this.busy=false;this.refresh(cx);cx.notify();}
    });cx.notify();
  },

  revertBlock(item,cx) {
    const detail=this.details.get(item.path);
    if(!detail||detail.stagedView||item.block==null)return;
    this.performEdit({action:"revert",files:[{path:item.path,token:detail.token,block:item.block}]},"Change reverted",cx);
  },

  undoEdit(direction,cx) {
    const record=this.history()[direction].at(-1);if(!record)return;
    // Every inverse operation returns a new exact snapshot record. Undoing
    // that inverse is redo, including staging state and file creation/deletion.
    this.performEdit({action:"undo",record},direction==="undo"?"Rollback undone":"Rollback redone",cx,direction);
  },

  askRollback(cx) {
    if(this.busy||!this.matchesReview())return;
    const paths=[...(this.highlighted.size?this.highlighted:new Set(this.selected?[this.selected]:[]))];
    if(!paths.length)return;
    const root=this.root,on=this.on;
    const selectedFiles=this.workspace?paths.map(p=>this.workspace.file(p)):null;
    if(selectedFiles?.some(f=>!f||f.member.cwd!==root)){this.note="Select files from one checkout to roll back together.";cx.notify();return;}
    this.rollbackDialog={paths,loading:true,root,on};
    cx.spawn(async cx=>{
      try{const result=await this.editorCall({action:"prepare",paths:selectedFiles?selectedFiles.map(f=>f.rawPath):paths},root,on);
        if(selectedFiles)result.files=result.files.map(f=>({...f,path:selectedFiles.find(s=>s.rawPath===f.path)?.path||f.path}));
        if(this.rollbackDialog?.root===root&&this.rollbackDialog.on===on&&this.root===root&&this.on===on){this.rollbackDialog.files=result.files;this.rollbackDialog.loading=false;}}
      catch(error){this.note=String(error.message||error);this.rollbackDialog=null;}
      cx.notify();
    });cx.notify();
  },
};
