import GitToolWindow from './branches/main.js';

// Populated native descriptions: a large Remote section must construct one page.
export default class BranchPages extends GitToolWindow {
  init(props,cx){
    super.init(props,cx);
    const repository={id:'/fixture/.git',root:'/fixture',name:'fixture'};
    // Only this page is materialized. Async tree construction is exercised in
    // the live probe and JS model test, outside the native init/render budget.
    this.visibleRows=Array(35000);
    for(let i=PAGE*150;i<Math.min(35000,(PAGE+1)*150);i++){
      const ref={kind:'remote',name:`origin/branch-${i}`,key:`remote:${i}`,members:[{repository,worktrees:[]}]};
      this.visibleRows[i]={key:ref.key,label:ref.name,ref,kind:'branch',depth:1};
    }
    this.query='origin';this.branchPage=PAGE;
    if(MODE==='push')this.dialog={kind:'push',context:this.context,from:{name:'feature'},destinations:[
      {repository:'repo',name:'fixture',remotes:['origin','mirror'],selected:'mirror'},
      {repository:'repo2',name:'nested',remotes:['origin'],selected:'origin'}]};
    if(MODE==='error')this.actionError='Fetch failed for fixture: Permission denied (publickey)';
    if(MODE==='delete-remote')this.dialog={kind:'delete-remote',context:this.context,from:{name:'origin/feature'},destinations:[
      {repository:'repo',name:'frontend',remote:'origin',branch:'feature'},
      {repository:'repo2',name:'backend',remote:'origin',branch:'feature'}]};
  }
}
