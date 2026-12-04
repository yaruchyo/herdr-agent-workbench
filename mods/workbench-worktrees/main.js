// Checkout browsing adapted from Herdr's shipped mods/worktree. Workbench rows
// activate exact multi-repository directories without creating spaces or moving edits.
import {View,div,svg} from 'gpui-kit';
import {v_flex,h_flex,InputState,Input,ScrollHandle,Scrollbar} from 'gpui-base';
import {shared,setShared,theme,checking,nextCommand,window} from 'herdr';
import {RADIUS} from './geometry.js';
import {workspaceFrame,panelShell,panelHeader} from './panel.js';
import {workspaceProject,allCheckoutWorkspaces,activeWorkspace,selectWorkspace} from './workspaces.js';
import {visibleRepositories} from './repository-model.js';
import {refreshRepositories} from './repositories.js';
import {RepositoryFilter} from './repository-filter.js';
import {gitData} from './git-client.js';
import {mapConcurrent} from './tasks.js';
import {WorktreeDeletion} from './delete-menu.js';

const get=k=>shared('agent-workbench.'+k);
const identity=w=>JSON.stringify(w.members.map(m=>[m.repository,m.cwd]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
export default class Worktrees extends View {
  init(_props,cx){
    this.query='';this.cursor=0;this.generation=0;this.scroll=ScrollHandle.new();this.handle=cx.focus_handle();
    this.search=InputState.new({placeholder:'Search worktrees, branches or paths…'});
    this.search.on('change',(_e,cx)=>{this.query=this.search.value();this.cursor=0;this.scroll.scroll_to_item(0);cx.notify();});
    this.filter=new RepositoryFilter(cx,cx=>this.refresh(cx));
    this.deletion=new WorktreeDeletion(this,cx);
    if(checking())return;
    this.refresh(cx);
    cx.timer.every(1000,cx=>{
      if(this.deletion.menu&&!this.deletion.busy&&(get('dock')!=='worktrees'||!this.deletion.valid()))this.deletion.dismiss(cx);
      if(window()?.active!==false&&get('dock')==='worktrees'&&
        (this.context!==this.key()||this.revision!==get('refresh')||Date.now()-(this.loadedAt||0)>12000))this.refresh(cx);
    });
    cx.spawn(async cx=>{for(;;){const command=(await nextCommand()).split('.').pop();
      if(command==='focus')this.handle.focus();
      else if(command==='refresh'){refreshRepositories();this.refresh(cx);}
      else if(command==='filter')this.filter.toggle(cx);
      else if(command==='dismiss'){this.filter.dismiss(cx);this.deletion.dismiss(cx);}
      else if(command.startsWith('menu-worktree-')){const row=this.rows()[Number(command.slice(14))-1];if(row)this.deletion.show(row,cx);}
      else if(command.startsWith('select-worktree-')){const row=this.rows()[Number(command.slice(16))-1];if(row)this.activate(row,workspaceProject()?.id,cx);}
    }});
  }
  key(){const p=workspaceProject();return JSON.stringify([p?.id,p?.on,this.repositories().map(r=>[r.id,r.root,r.worktrees.map(w=>[w.path,w.branch])])]);}
  repositories(){return visibleRepositories(workspaceProject(),get('repositories'),get('git-filters'));}
  rows(){
    const enabled=new Set(this.repositories().map(r=>r.id)),query=this.query.trim().toLowerCase();
    return allCheckoutWorkspaces().map(w=>({...w,members:w.members.filter(m=>enabled.has(m.repository))}))
      .filter(w=>w.members.length&&(!query||[w.name,w.root,...w.members.flatMap(m=>[m.name,m.branch,m.cwd])].join(' ').toLowerCase().includes(query)));
  }
  activate(row,project,cx){
    if(project!==workspaceProject()?.id||get('git-busy'))return false;
    const current=this.rows().find(w=>w.id===row.id);
    if(!current||identity(row)!==identity(current))return false;
    const selected=selectWorkspace(row.id);if(selected){this.handle.focus();cx.notify();}return selected;
  }
  refresh(cx){
    if(this.loading||get('git-busy'))return;
    const project=workspaceProject(),context=this.key(),generation=++this.generation,repositories=this.repositories();
    this.context=context;this.revision=get('refresh');this.error=null;
    if(!project||!repositories.length){this.loadedAt=Date.now();cx.notify();return;}
    this.loading=true;
    cx.spawn(async cx=>{try{
      const results=new Map(),errors=[];
      await mapConcurrent(repositories,3,async repo=>{
          try{results.set(repo.id,await gitData({action:'worktrees',repository:repo},project.on));}
          catch(error){errors.push(repo.name+': '+String(error.message||error));}
      });
      if(generation!==this.generation||context!==this.key()||get('git-busy'))return;
      const inventory=get('repositories')||{},scan=inventory[project.id];
      if(scan){
        const next={...scan,repositories:scan.repositories.map(repo=>results.has(repo.id)?{...repo,worktrees:results.get(repo.id)}:repo)};
        if(JSON.stringify(next)!==JSON.stringify(scan))setShared('agent-workbench.repositories',{...inventory,[project.id]:next});
      }
      this.error=errors.join('\n')||null;this.context=this.key();
    }finally{this.loading=false;this.loadedAt=Date.now();cx.notify();}});
  }
  render(cx){
    if(this.deletion?.menu&&!this.deletion.valid())this.deletion.dismiss(cx);
    const t=theme(),project=workspaceProject(),rows=this.rows(),active=activeWorkspace(),activePaths=active&&identity(active),busy=get('git-busy');
    const button=(id,name,tip,action)=>div().id(id).size(26).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
      .tooltip(tip).cursor_pointer().hover(e=>e.bg(t.hover)).on_click((_e,cx)=>action(cx))
      .child(svg('mods/workbench-nav/icons/'+name+'.svg').size(16).text_color(t.muted));
    this.cursor=Math.max(0,Math.min(this.cursor,rows.length-1));
    const header=panelHeader('worktrees-header',t).px(6).gap(8)
      .child(div().font_semibold().child('Worktrees'))
      .child(div().flex_1().min_w(100).h(28).px(6).rounded(RADIUS.control).border_1().border_color(t.input)
        .child(Input.new(this.search).size_full().text_size(12)))
      .child(this.filter.render(t))
      .child(button('worktrees-refresh','refresh','Refresh worktrees',cx=>{refreshRepositories();this.refresh(cx);}));
    return workspaceFrame('workbench-worktrees',t).relative().on_mouse_down('right',(event,cx)=>this.deletion.popup.position(event,cx))
      .child(this.deletion.layer(t)).child(panelShell('worktrees-panel',t).child(header)
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id('worktrees-list').size_full().min_h(0).overflow_y_scroll().track_scroll(this.scroll).track_focus(this.handle).pr(12)
          .on_key_down((e,cx)=>{
            if(e.key==='up'||e.key==='down'){this.cursor=Math.max(0,Math.min(rows.length-1,this.cursor+(e.key==='down'?1:-1)));this.scroll.scroll_to_item(this.cursor);cx.stop_propagation();cx.notify();}
            else if(e.key==='enter'&&rows[this.cursor]){this.activate(rows[this.cursor],project?.id,cx);cx.stop_propagation();}
          })
          .children(rows.map((row,index)=>{
            const selected=row.id===active?.id||Boolean(activePaths&&identity(row)===activePaths);
            const unknown=row.members.some(m=>!Number.isFinite(m.dirty)||m.statusError),count=row.members.reduce((n,m)=>n+(m.dirty||0),0);
            const status=unknown?(count?`${count}+ changes`:'…'):count?`${count} ${count===1?'change':'changes'}`:'Clean';
            const item=v_flex().id('worktree-'+row.id).flex_none().min_w(0).px(10).py(7).gap(3).rounded(RADIUS.control)
              .tooltip([row.root,...row.members.map(m=>`${m.name} [${m.branch}]\n${m.cwd}${m.statusError?'\n'+m.statusError:''}`)].join('\n'))
              .when(!busy,e=>e.cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{this.cursor=index;this.activate(row,project?.id,cx);}))
              .child(h_flex().gap(8).items_center()
                .child(div().w(12).flex_none().text_color(t.accent).child(selected?'●':''))
                .child(div().flex_1().min_w(0).truncate().when(selected,e=>e.font_semibold()).child(row.name))
                .child(div().flex_none().text_size(11).text_color(count?t.foreground:t.dim).child(status)))
              .child(div().pl(20).truncate().text_size(11).text_color(t.muted).child(row.members.map(m=>`${m.name} [${m.branch}]`).join(' · ')))
              .child(div().pl(20).truncate().text_size(10).text_color(t.dim).child(row.root));
            return item.on_mouse_down('right',(event,cx)=>this.deletion.show(row,cx,event));
          }))
          .when(!rows.length,e=>e.child(div().p(12).text_color(t.dim).child(this.query?'No matching worktrees':
            !project?'Open a project':!get('repositories')?.[project.id]?'Discovering worktrees…':!this.repositories().length?'No repositories selected':'No available worktrees'))))
        .child(Scrollbar.vertical('worktrees-list').absolute().inset_0()))
      .when(Boolean(this.error),e=>e.child(div().h(22).text_size(11).text_color(t.ansi1).truncate().tooltip(this.error).child(this.error))));
  }
  close(cx){this.generation++;this.deletion.close(cx);this.search.release();this.scroll.release();this.filter.close();}
}
