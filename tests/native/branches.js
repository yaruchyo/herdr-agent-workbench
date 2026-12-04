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
  }
}
