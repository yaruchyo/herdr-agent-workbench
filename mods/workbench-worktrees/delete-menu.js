import {div} from 'gpui-kit';
import {v_flex,h_flex} from 'gpui-base';
import {readTextFile,appHome,shared,setShared,terminals,panes,run} from 'herdr';
import {runPythonHelper} from './python-helper.js';
import {holdGitOperation,releaseGitOperation} from './git-operation.js';
import {RADIUS,WORKSPACE} from './geometry.js';
import {createContextMenu} from './context-menu.js';
import {workspaceProject,allCheckoutWorkspaces,removeWorkspaceCheckouts} from './workspaces.js';
import {prepareWorktreeEditors,finishWorktreeEditors} from './worktree-editors.js';
import {refreshRepositories} from './repositories.js';

const get=k=>shared('agent-workbench.'+k),put=(k,v)=>setShared('agent-workbench.'+k,v);
const signature=row=>JSON.stringify(row?.members.map(m=>[m.repository,m.cwd,m.branch]));
const inside=(file,path)=>file===path||file?.startsWith(path+'/');
export class WorktreeDeletion {
  constructor(owner,cx){this.owner=owner;this.focus=cx.focus_handle();this.prepared=[];this.popup=createContextMenu(WORKSPACE.outerInset);}
  target(row){return allCheckoutWorkspaces().find(w=>w.id===row.id);}
  valid(menu=this.menu){return menu&&workspaceProject()?.id===menu.project.id&&this.owner.key()===menu.context&&signature(this.target(menu.row))===signature(menu.row);}
  show(row,cx,event){
    if(this.busy||get('git-busy'))return;
    this.dismiss(cx);
    const target=this.target(row);if(!target)return;
    this.menu={row:target,project:workspaceProject(),context:this.owner.key()};this.popup.open(event);
    this.focus.focus();cx.notify();
  }
  enabled(menu=this.menu){return this.valid(menu)&&!menu.row.primary&&!menu.row.members.some(m=>m.general)&&!get('git-busy');}
  dismiss(cx){
    if(this.busy)return;
    finishWorktreeEditors(this.prepared,[],cx);this.prepared=[];this.menu=null;cx.notify();
  }
  blockers(menu){
    const paths=menu.row.members.map(m=>m.cwd),on=menu.project.on||null;
    if(menu.row.root!==menu.project.root&&paths.every(path=>inside(path,menu.row.root)))paths.push(menu.row.root);
    const names=terminals().filter(t=>t.state==='live'&&(t.address?.includes('/')?t.address.split('/')[0]:null)===on)
      .filter(t=>paths.some(path=>inside(t.foreground?.cwd||panes().find(p=>p.terminal===t.address)?.cwd||t.cwd,path)))
      .map(t=>t.name||t.program?.name||t.address);
    return names.length?'Stop or move these terminals/agents out of the worktree first: '+names.join(', '):null;
  }
  async call(request,on){
    const source=await readTextFile(appHome()+'/mods/workbench-worktrees/delete_worktree.py');
    return runPythonHelper(['-c',source,JSON.stringify(request)],{on,timeout:600000});
  }
  // Explicitly start a terminal (e.g. an agent) inside this worktree.
  terminalHere(cx){
    const menu=this.menu;if(!this.valid(menu))return;
    const row=menu.row,cwd=row.members.every(m=>inside(m.cwd,row.root))?row.root:row.members[0]?.cwd;
    this.dismiss(cx);if(!cwd)return;
    put('new-terminal-request',{project:menu.project.id,cwd,on:menu.project.on||null});
    run('workbench-nav.new-in-project',{});
  }
  begin(){if(get('git-busy'))return false;this.busy=true;this.operation=holdGitOperation('worktree-delete');return true;}
  end(){releaseGitOperation(this.operation);this.operation=null;this.busy=false;}
  ask(cx){
    const menu=this.menu;if(!this.enabled(menu)||!this.begin())return;
    menu.confirm=true;menu.error=null;menu.discard=false;cx.notify();
    cx.spawn(async cx=>{try{
      const blocked=this.blockers(menu);if(blocked)throw Error(blocked);
      const pending=get('checkout-result')?.workspace?.transfers||[];
      if(pending.some(t=>t.state!=='complete'&&menu.row.members.some(m=>[t.source,t.destination].includes(m.cwd))))throw Error('Finish the pending change transfer before deleting this worktree.');
      this.prepared=await prepareWorktreeEditors(menu.row.members.map(m=>m.cwd),menu.project.on,cx);
      if(!this.valid(menu))throw Error('Worktree selection changed; reopen the menu.');
      const repos=get('repositories')?.[menu.project.id]?.repositories||[];
      const members=menu.row.members.map(m=>({...m,root:repos.find(r=>r.id===m.repository)?.root}));
      const result=await this.call({action:'plan',members,workspaceRoot:menu.row.root},menu.project.on);
      if(this.valid(menu))menu.plan=result.members;
      else{finishWorktreeEditors(this.prepared,[],cx);this.prepared=[];}
    }catch(error){menu.error=String(error.message||error);finishWorktreeEditors(this.prepared,[],cx);this.prepared=[];}
      finally{this.end();cx.notify();}});
  }
  confirm(cx){
    const menu=this.menu;
    if(!this.valid(menu)||!menu.plan||menu.plan.some(m=>m.dirty)&&!menu.discard||!this.begin())return;
    cx.spawn(async cx=>{let results=[];
      try{
        const blocked=this.blockers(menu);if(blocked)throw Error(blocked);
        const result=await this.call({action:'remove',members:menu.plan,discard:menu.discard,workspaceRoot:menu.row.root},menu.project.on);
        results=result.results;removeWorkspaceCheckouts(menu.project,results);
        const errors=results.filter(r=>!r.ok);this.owner.error=errors.length?results.filter(r=>r.ok).map(r=>'Deleted '+r.name).concat(errors.map(r=>r.name+': '+r.error)).join('\n'):null;
        this.menu=null;
      }catch(error){menu.error=String(error.message||error);menu.plan=null;}
      finally{
        finishWorktreeEditors(this.prepared,results.filter(r=>r.ok).map(r=>r.cwd),cx);this.prepared=[];
        this.end();put('refresh',Date.now());refreshRepositories();this.owner.refresh(cx);cx.notify();
      }
    });cx.notify();
  }
  panel(t){
    const menu=this.menu,enabled=this.enabled(menu);
    const button=(id,label,action,allowed=true)=>div().id(id).h(28).px(9).flex_none().flex().items_center().rounded(RADIUS.control)
      .text_color(allowed?t.foreground:t.dim).when(allowed,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{cx.stop_propagation();action(cx);})).child(label);
    const panel=v_flex().w(menu.confirm?520:200).p(8).gap(6).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .text_color(t.foreground).text_size(12).track_focus(this.focus)
      .on_mouse_down('left',(_e,cx)=>cx.stop_propagation()).on_mouse_down_out((_e,cx)=>this.dismiss(cx))
      .on_key_down((e,cx)=>{if(e.key==='escape'){cx.stop_propagation();this.dismiss(cx);}else if(e.key==='enter'&&!menu.confirm){cx.stop_propagation();this.ask(cx);}});
    if(!menu.confirm)return panel.child(button('worktree-terminal-here','New Terminal Here',cx=>this.terminalHere(cx),this.valid(menu)))
      .child(button('delete-worktree-menu','Delete Worktree…',cx=>this.ask(cx),enabled));
    const dirty=menu.plan?.reduce((n,m)=>n+m.dirty,0)||0;
    return panel.child(div().font_semibold().child('Delete Worktree — '+menu.row.name+'?'))
      .child(div().text_size(11).text_color(t.muted).child('Removes every checkout listed below, including filtered repositories. Branches and their commits stay.'))
      .child(v_flex().id('delete-worktree-paths').h(Math.min(220,(menu.plan||menu.row.members).length*64)).flex_none().overflow_y_scrollbar().gap(6)
        .children((menu.plan||menu.row.members).map(m=>v_flex().gap(2)
          .child(div().font_semibold().child(m.name+' ['+m.branch+']'))
          .child(div().text_size(11).truncate().tooltip(m.cwd).child(m.cwd))
          .when(Boolean(menu.plan),e=>e.child(div().text_size(11).text_color(m.dirty?t.ansi1:t.dim)
            .child((m.dirty?m.dirty+' uncommitted changes':'Clean')+(m.ignored?' · '+m.ignored+' ignored files also removed':'')))))))
      .when(dirty>0,e=>e.child(button('delete-worktree-discard',(menu.discard?'☑':'☐')+' Discard these uncommitted changes',cx=>{menu.discard=!menu.discard;cx.notify();},!this.busy)))
      .when(Boolean(menu.error),e=>e.child(div().text_color(t.ansi1).child(menu.error)))
      .child(h_flex().justify_end().gap(6)
        .child(button('delete-worktree-cancel','Cancel',cx=>this.dismiss(cx),!this.busy))
        .when(Boolean(menu.error&&!menu.plan),e=>e.child(button('delete-worktree-retry','Review again',cx=>this.ask(cx),!this.busy)))
        .child(button('delete-worktree-confirm',this.busy?'Working…':'Delete Worktree',cx=>this.confirm(cx),!this.busy&&Boolean(menu.plan)&&(!dirty||menu.discard))));
  }
  layer(t){return this.popup.layer('worktree-menu-popup',this.menu&&this.valid()?this.panel(t):null);}
  close(cx){if(!this.busy)this.dismiss(cx);this.focus.release?.();}
}
