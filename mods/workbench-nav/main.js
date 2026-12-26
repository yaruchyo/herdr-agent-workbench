import { View, div, svg } from "gpui-kit";
import { RADIUS, TABS, CHROME, WORKSPACE } from "./geometry.js";
import { frostedSelection } from "./selection.js";
import { tabBar, tabViewport, tabSurface, tabLabel, tabClose } from "./tabs.js";
import { h_flex, v_flex, ScrollHandle, Popup } from "gpui-base";
import { spaces, machines, panes, focused, theme, shared, setShared, props, exec, run, pickFolder,
  nextCommand, window, checking, openOverlay, layout, settings, appHome, notify } from "herdr";
import { basename, tabLocations, buildProjects, reviewFor, terminalLabel, parseWorktrees, locationKey, orderedTabs, reorderTabs, projectCatalog, orderedProjects, projectOrder } from "./model.js";
import { TabDrag, tabSlots, RailDrag, railItems, RAIL_METRICS, railHeight, railTopPadding } from "./tab-drag.js";
import { tabMotion } from "./tab-motion.js";
import { RepositoryDiscovery } from "./repository-discovery.js";
import { WindowControls } from "./window-controls.js";
import { mapConcurrent } from "./tasks.js";
import { selectBranch } from "./workspaces.js";

const KEY = "agent-workbench.";
const get = name => shared(KEY + name);
const put = (name, value) => {
  if (JSON.stringify(get(name)) !== JSON.stringify(value)) setShared(KEY + name, value);
};
const visibleProject = () => (get("projects") || []).find(p => p.id === get("project"));
const icon = (name, size=16) => svg(`mods/workbench-nav/icons/${name}.svg`).size(size).text_color(theme().muted);
const findNode = (node,id) => node?.id===id ? node : (node?.children||[]).map(n=>findNode(n,id)).find(Boolean);

export default class Navigation extends View {
  init(input, cx) {
    this.role = (input || props() || {}).role || "projects";
    this.scroll = ScrollHandle.new(); this.inventory = {}; this.checked = {}; this.busy = false;
    this.handle = cx.focus_handle(); this.request = get("picker-request");
    this.drag = null; this.tabWidths = {}; this.stripSize = null;
    this.railDrag = null; this.railSize = null;
    this.windowControls = new WindowControls();
    if (checking()) return;
    if (this.role === "projects") {
      // Selection requests are window transitions, not restart state.
      put('project-order-preview',null);
      put("terminal-selection",null);
      put("terminal-creations",[]);
      put("project-opening",null);
      put("project-picker-open",false);
      put("move-terminal-request",null);
      this.focusedTab=focused()?.tab;
      // Seed discovery on hot reload/restart so a closed project's provisional
      // folder identity cannot briefly reopen it before Git discovery finishes.
      for(const p of get("catalog")||get("projects")||[]) for(const tab of p.tabs) {
        this.inventory[tab.key]={root:tab.root,common:p.common,worktrees:p.worktrees};
      }
      this.sync(cx);
      this.repositories = new RepositoryDiscovery();
      this.repositories.refresh(cx);
      // Git discovery is cached; this timer does not repaint while idle.
      cx.timer.every(1500, cx => { if (window()?.active !== false) {this.sync(cx);this.repositories.refresh(cx);} });
      cx.spawn(async cx => { for (;;) { const cmd = await nextCommand(); this.command(cmd, cx); } });
    }
  }

  sync(cx) {
    this.reconcileFocus();
    if (this.busy) return;
    const ready=new Set(machines().filter(m=>m.layout==='ready').map(m=>m.name||null));
    const locations = tabLocations(spaces(), panes()).filter(t=>ready.has(t.on||null));
    const signature = JSON.stringify(locations.map(({key,tab,space}) => [key,tab,space]));
    if (get("git-busy")) return;
    // Known sessions are usable immediately; Git only refines their metadata.
    if(signature!==this.signature)this.publish(locations,signature);
    if (this.revision !== get("refresh")) { this.revision=get("refresh"); this.checked={}; }
    const due = [...new Map(locations.filter(x => x.cwd).map(x => [x.key,x])).values()]
      .filter(x => !(x.key in this.inventory) || Date.now() - (this.checked[x.key] || 0) > 30000);
    if (!due.length) { if (signature !== this.signature) this.publish(locations, signature); return; }
    this.busy = true;
    cx.spawn(async cx => {
      try {
        await mapConcurrent(due, 3, async item => {
            try {
              const args = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
              const query = rest => exec("git", [...args,...rest], {cwd:item.cwd,on:item.on,timeout:10000});
              const top = await query(["rev-parse","--path-format=absolute","--show-toplevel","--git-common-dir"]);
              if(top.code !== 0) {
                if (/not a git repository/i.test(top.stderr)) this.inventory[item.key] = {root:item.cwd,common:null,worktrees:[]};
              } else {
                const [root,common] = top.stdout.trimEnd().split("\n");
                const wt = await query(["worktree","list","--porcelain","-z"]);
                if (wt.code !== 0) throw Error(wt.stderr);
                this.inventory[item.key] = {root,common,worktrees:parseWorktrees(wt.stdout)};
              }
            } catch(error) { this.discoveryError = String(error); }
            this.checked[item.key] = Date.now();
        });
        this.publish(tabLocations(spaces(),panes()));
        this.reconcileFocus();
      } finally { this.busy = false; cx.notify(); }
    });
  }

  publish(locations, signature) {
    const remembered=get('catalog')||get('projects')||[];
    const ready=new Set(machines().filter(m=>m.layout==='ready').map(m=>m.name||null));
    const live=new Set(spaces().flatMap(s=>s.tabs.map(t=>t.id)));
    locations=locations.filter(t=>ready.has(t.on||null)&&live.has(t.tab));
    signature=JSON.stringify(locations.map(({key,tab,space})=>[key,tab,space]));
    const known=locations.filter(t=>this.inventory[t.key]||remembered.some(p=>p.tabs.some(tab=>tab.tab===t.tab)));
    const discovered=buildProjects(known,this.inventory,remembered,get('terminal-owners')||{});
    // An unavailable/loading machine has not supplied authoritative absences.
    discovered.push(...remembered.filter(p=>!ready.has(p.on||null)));
    const catalog=projectCatalog(discovered,remembered,get('tab-order')||{},get('project-order')||[]);
    put("catalog",catalog);
    const closed=new Set(get("closed-projects")||[]);
    const projects = catalog.filter(p=>!closed.has(p.id));
    put("projects",projects);
    let project = projects.find(p=>p.id===get("project"));
    if(!project) project=projects.find(p=>p.tabs.some(t=>t.active)) || projects[0];
    if(project) {
      put("project",project.id);
      put("review",reviewFor(project,(get("reviews") || {})[project.id]));
    } else { put("project",null); put("review",null); }
    this.signature=signature;
    this.followTerminal();
    this.syncViews();
  }

  syncViews() {
    if(typeof layout!=="function")return;
    const root=layout(),project=visibleProject();
    this.viewTargets ||= {};
    const header=findNode(root,"projects");
    const height=window()?.fullscreen?CHROME.titlebarHeight:
      CHROME.windowedTitlebarHeight+CHROME.headerRowGap+CHROME.projectTabHeight+2*CHROME.projectRowInset;
    const pendingHeight=this.viewTargets.headerHeight;
    if(header?.size?.px===pendingHeight)delete this.viewTargets.headerHeight;
    // Supersede an older queued resize when full-screen transitions reverse.
    if(header&&(header.size?.px!==height||(pendingHeight!==undefined&&pendingHeight!==height))&&pendingHeight!==height) {
      run("layout.resize",{id:"projects",px:height});
      this.viewTargets.headerHeight=height;
    }
    const select=(id,child)=>{
      const node=findNode(root,id);
      const pending=this.viewTargets[id];
      if(node?.active===pending)delete this.viewTargets[id];
      // A previous select may still be queued even when layout() currently
      // matches the newest target. Supersede that command as well.
      if(node&&(node.active!==child||(pending&&pending!==child))&&pending!==child) {
        run("layout.select",{stack:id,child});
        this.viewTargets[id]=child;
      }
    };
    const workspace=project?"workspace":"welcome";
    select("workspace-view",workspace);
    const pending=get("terminal-selection");
    const creating=pending?.kind==="create" && pending.project===project?.id;
    const selected=pending&&!creating&&pending.project===project?.id?pending.tab:focused()?.tab;
    const terminal=project?.tabs.some(t=>t.tab===selected)?"terminal-content":creating?"terminal-starting":"terminal-empty";
    select("terminal-panel",terminal);
  }

  reconcileFocus() {
    this.reconcileClosedTabs();
    this.adoptCreatedTerminals();
    const pending=get("terminal-selection"),focus=focused();
    if(pending && pending.kind!=="create") {
      const project=visibleProject();
      const exists=project?.id===pending.project && project.tabs.some(t=>t.tab===pending.tab) &&
        spaces().some(s=>s.id===pending.space && s.tabs.some(t=>t.id===pending.tab));
      const arrived=focus?.tab===pending.tab && (!pending.pane || focus?.pane===pending.pane);
      const ready=machines().some(m=>(m.name||null)===(project?.on||null)&&m.layout==='ready');
      if((!exists&&ready) || arrived || Date.now()-pending.at>5000) {
        put("terminal-selection",null);
        // Invalid destinations must not pull us back into the previous project.
        this.focusedTab=focus?.tab;
      }
    }
    this.followTerminal();
    this.syncViews();
  }

  queueFocusSync(cx) {
    if(this.focusSync)return;
    // Titles, status spinners and terminal output do not change selection.
    // Reconcile on structural/focus changes, rather than every native redraw.
    const focus=focused(), signature=JSON.stringify([focus?.space,focus?.tab,focus?.pane,window()?.fullscreen,
      machines(),spaces().map(s=>[s.id,s.tabs.map(t=>t.id)]),get('project'),get('closed-projects'),
      (get('projects')||[]).map(p=>[p.id,p.tabs.map(t=>t.tab)]),get('terminal-selection'),get('terminal-creations'),get('git-busy')]);
    if(signature===this.focusSignature)return;
    this.focusSignature=signature;
    // Run after queued native selection commands. Live focus/model renders
    // trigger this even while slow Git discovery owns the background worker.
    this.focusSync=cx.timer.after(0,()=>{
      this.focusSync=null;
      this.reconcileFocus();
    });
  }

  closeProject(id,cx) {
    if(get("git-busy"))return;
    const projects=get("projects")||[],index=projects.findIndex(p=>p.id===id);
    if(index<0)return;
    const {root,on}=projects[index];
    if(!checking()&&!on&&root)cx.spawn(async()=>{
      try {
        const result=await exec("python3",["-B",appHome()+"/mods/workbench-agents/herdr_run.py","down","--project",root,"--from-herdr"],{timeout:600000});
        if(result.code!==0)throw Error(result.stderr.trim()||"Service shutdown failed");
      } catch(error) {
        notify({title:"Could not stop project services",body:`${root}: ${error.message||error}`,level:"error"});
      }
    });
    put("project-opening",null);
    if(!get("catalog"))put("catalog",projects);
    put("closed-projects",[...(get("closed-projects")||[]).filter(p=>p!==id),id]);
    const remaining=projects.filter(p=>p.id!==id);
    put("projects",remaining);
    if(get("project")===id){
      const next=remaining[Math.min(index,remaining.length-1)];
      if(next)this.chooseProject(next);
      else {put("project",null);put("review",null);}
    }
    this.syncViews();
  }

  reopenProject(id,launch=null) {
    if(get("git-busy"))return;
    const p=(get("catalog")||[]).find(p=>p.id===id);if(!p)return;
    put("closed-projects",(get("closed-projects")||[]).filter(p=>p!==id));
    const closed=new Set(get("closed-projects")||[]);
    put("projects",orderedProjects(get("catalog")||[],get("project-order")||[]).filter(p=>!closed.has(p.id)));
    const project=(get("projects")||[]).find(p=>p.id===id);
    if(project){
      this.chooseProject(project);
      if(!project.tabs.length){
        // Repeated Open/Reopen requests reuse a terminal already being created.
        const pending=(get("terminal-creations")||[]).find(r=>r.project===id);
        if(pending){
          put("terminal-selection",{kind:"create",creation:pending.id,project:id,at:Date.now()});
          this.dock("terminals");this.syncViews();
        }else this.newTerminal(launch);
      }
    }
    this.projectMenu=false;
  }

  followTerminal(locations) {
    if (get("git-busy") || get("terminal-selection")) return;
    const tab=focused()?.tab;
    if (this.focusedTab === tab) return;
    // An unknown tab may be waiting for Git discovery. Consume its focus only
    // once ownership is known, so publication can retry the same focused tab.
    if(!(get("catalog")||get("projects")||[]).some(p=>p.tabs.some(t=>t.tab===tab)))return;
    this.focusedTab=tab;
    const project=(get("projects")||[]).find(p=>p.tabs.some(t=>t.tab===tab));
    if (project && project.id !== get("project")) {
      put("project-opening",null);
      put("project",project.id);
      put("review",reviewFor(project,(get("reviews")||{})[project.id]));
      this.syncViews();
    }
  }

  chooseProject(project) {
    if (!project || get("git-busy")) return;
    put("project-opening",null);
    put("terminal-selection",null);
    this.focusedTab=focused()?.tab;
    put("project",project.id);
    put("review",reviewFor(project,(get("reviews")||{})[project.id]));
    const last=(get("lastTerminal")||{})[project.id];
    const terminal=project.tabs.find(t=>t.tab===last)||project.tabs.find(t=>t.active)||project.tabs[0];
    if(terminal) this.chooseTerminal(terminal,project);
    this.syncViews();
  }

  chooseTerminal(item, project = visibleProject(), targetPane = null) {
    if (!project || !item || !project.tabs.some(t=>t.tab===item.tab)) return;
    put("project-opening",null);
    const pane=targetPane || panes().find(p=>p.tab===item.tab&&p.terminal);
    put("terminal-selection",{project:project.id,space:item.space,tab:item.tab,pane:pane?.pane||null,at:Date.now()});
    put("lastTerminal",{...(get("lastTerminal")||{}),[project.id]:item.tab});
    run("space.select",{id:item.space});
    run("tab.select",{id:item.tab});
    this.dock("terminals");
    const zoomed=targetPane && panes().find(p=>p.tab===item.tab&&p.zoomed&&p.pane!==targetPane.pane);
    if(zoomed)run("pane.zoom",{pane:zoomed.pane});
    if(pane) run("pane.focus",{pane:pane.pane});
    this.syncViews();
  }

  openAgent(address) {
    if (!address) return;
    const pane = panes().find(p => p.terminal === address);
    if (!pane) return;
    let project = (get("catalog") || get("projects") || []).find(p => p.tabs.some(t => t.tab === pane.tab));
    // A queued click must not reopen a project closed after its row was drawn.
    if(project&&(get("closed-projects")||[]).includes(project.id))return;
    // Git writes hold the review context. A peek still lets the person respond.
    if (get("git-busy")) { run("terminal.peek", {terminal:address}); return; }
    if (!project) {
      this.publish(tabLocations(spaces(),panes()), this.signature);
      project = (get("catalog") || []).find(p => p.tabs.some(t => t.tab === pane.tab));
    }
    if (!project) { run("terminal.peek", {terminal:address}); return; }
    if((get("closed-projects")||[]).includes(project.id))return;
    const item = project.tabs.find(t => t.tab === pane.tab);
    const closed = get("closed-projects") || [];
    put("projects", orderedProjects(get("catalog") || get("projects") || [],get("project-order") || []).filter(p => !closed.includes(p.id)));
    put("project", project.id);
    put("review", reviewFor(project,(get("reviews") || {})[project.id]));
    this.chooseTerminal(item,project,pane);
    put("agents-navigation", {terminal:address, project:project.id, pane:pane.pane,
      dock:get("dock"), at:Date.now()});
  }

  chooseWorktree(path) {
    if (get("git-busy")) return;
    const project=visibleProject(); if(!project) return;
    put("reviews",{...(get("reviews")||{}),[project.id]:path});
    put("review",reviewFor(project,path));
    this.picker=false;
  }

  mode(name) {
    put("mode",name);
    run("layout.select",{stack:"review-view",child:name});
  }

  dock(name) {
    put("dock",name);
    run("layout.show",{id:"bottom-dock"});
    run("layout.show",{id:"dock-view"});
    const size=get("dock-collapsed-size");
    if(size){run("layout.resize",{id:"bottom-dock",...size});put("dock-collapsed-size",null);}
    run("layout.select",{stack:"dock-view",child:name});
  }

  hideDock() {
    const node=findNode(layout(),"bottom-dock");
    if(!get("dock-collapsed-size"))put("dock-collapsed-size",node?.size||{weight:2});
    run("layout.hide",{id:"dock-view"});
    run("layout.resize",{id:"bottom-dock",px:railHeight(railItems("dock-rail").length)});
  }

  newTerminal(launch=null) {
    const project=visibleProject();if(!project)return;
    put("project-opening",null);
    // Worktree selection only changes what is reviewed; terminals start in the
    // opened project unless a caller (e.g. a worktree's "New terminal here") asks.
    const review=launch||{cwd:project.root,on:project.on||null};
    if(!review.cwd)return;
    const own=project.tabs.find(t=>t.root===review.cwd)||project.tabs[0];
    const id=(get("terminal-creation-sequence")||0)+1;
    put("terminal-creation-sequence",id);
    put("terminal-creations",[...(get("terminal-creations")||[]),
      {id,project:project.id,space:own?.space||null,cwd:review.cwd,on:review.on||null,status:"queued"}]);
    put("terminal-selection",{kind:"create",creation:id,project:project.id,at:Date.now()});
    this.dock("terminals");
    this.syncViews();
    run("workbench-nav.create-terminal");
  }

  // Agents panel +: select that project first so the dock shows the new terminal.
  newTerminalIn(projectId,launch=null) {
    const project=(get("projects")||[]).find(p=>p.id===projectId);
    if(!project)return;
    if(project.id!==get("project")){
      if(get("git-busy"))return;
      this.chooseProject(project);
    }
    if(visibleProject()?.id===project.id)this.newTerminal(launch);
  }

  launchTerminals(cx) {
    for(const request of get("terminal-creations")||[]) {
      if(request.status!=="queued")continue;
      // Seed discovery before the core publishes the new tab. Otherwise a
      // provisional folder identity can survive as an empty duplicate project.
      const project=(get("catalog")||get("projects")||[]).find(p=>p.id===request.project);
      if(project){
        const key=locationKey(request.on,request.cwd);
        this.inventory ||= {};this.checked ||= {};
        this.inventory[key] ||= {root:request.cwd,common:project.common,worktrees:project.worktrees};
        this.checked[key]=Date.now();
      }
      put("terminal-creations",(get("terminal-creations")||[]).map(r=>r.id===request.id?{...r,status:"launching"}:r));
      cx.spawn(async cx=>{
        try {
          const command=request.space?"tab.new":"space.new";
          const args=request.space?{space:request.space,folder:request.cwd,name:"",focus:false}:
            {folder:request.cwd,machine:request.on||"",focus:false};
          // The JS run() API returns no IDs. The app CLI supplies the exact
          // created tab so concurrent + clicks never claim another session.
          // Explicit app home targets this window's core/layout configuration.
          const result=await exec("env",[`HERDR_APP_HOME=${appHome()}`,"herdr-app","do",command,JSON.stringify(args)],{timeout:10000});
          if(result.code!==0)throw Error(result.stderr||result.stdout||"Terminal creation failed");
          const made=JSON.parse(result.stdout);
          if(made.error||typeof made.tab!=="string"||typeof made.space!=="string")
            throw Error(made.error||"Herdr did not return the new terminal's tab and space");
          put("terminal-creations",(get("terminal-creations")||[]).map(r=>r.id===request.id?
            {...r,status:"created",tab:made.tab,space:made.space,terminal:made.terminal,at:Date.now()}:r));
          this.reconcileFocus();
        } catch(error) {
          this.finishCreation(request.id,String(error));
        } finally {cx.notify();}
      });
    }
  }

  finishCreation(id,error=null) {
    put("terminal-creations",(get("terminal-creations")||[]).filter(r=>r.id!==id));
    if(get("terminal-selection")?.creation===id) {
      put("terminal-selection",null);
      this.focusedTab=focused()?.tab;
    }
    if(error)notify({title:"Could not open terminal",body:error,level:"error"});
    this.syncViews();
  }

  adoptCreatedTerminals() {
    const requests=(get("terminal-creations")||[]).filter(r=>r.status==="created");
    if(!requests.length)return;
    const allSpaces=spaces(),allPanes=panes();
    for(const request of requests) {
      const space=allSpaces.find(s=>s.id===request.space),tab=space?.tabs.find(t=>t.id===request.tab);
      const pane=allPanes.find(p=>p.tab===request.tab&&p.terminal);
      if(!tab||!pane) {
        if(Date.now()-request.at>10000)this.finishCreation(request.id,"The new terminal is no longer available.");
        continue;
      }
      let catalog=get("catalog")||get("projects")||[];
      const project=catalog.find(p=>p.id===request.project);
      if(!project){this.finishCreation(request.id);continue;}
      const cwd=pane.cwd||request.cwd,on=space.machine||null,key=locationKey(on,cwd);
      const item={space:space.id,spaceName:space.name,tab:tab.id,on,cwd,key,root:request.cwd,
        active:Boolean(space.active&&tab.active)};
      put("terminal-owners",{...(get("terminal-owners")||{}),[tab.id]:project.id});
      // Attach immediately using the captured project/worktree. Git discovery
      // can subsequently refine the live cwd; it does not gate terminal UI.
      catalog=catalog.map(p=>({...p,tabs:orderedTabs([
        ...p.tabs.filter(t=>t.tab!==tab.id),...(p.id===project.id?[item]:[])
      ],(get("tab-order")||{})[p.id]||p.tabs.map(t=>t.tab))}));
      put("catalog",catalog);
      const closed=new Set(get("closed-projects")||[]);
      put("projects",catalog.filter(p=>!closed.has(p.id)));
      this.inventory ||= {};
      if(cwd===request.cwd)this.inventory[key]={root:request.cwd,common:project.common,worktrees:project.worktrees};
      const select=get("terminal-selection")?.creation===request.id && get("project")===project.id && !closed.has(project.id);
      // Background creation cannot steal focus after a newer + or project click.
      put("terminal-creations",(get("terminal-creations")||[]).filter(r=>r.id!==request.id));
      if(select)this.chooseTerminal(item,catalog.find(p=>p.id===project.id),pane);
      else if(get("terminal-selection")?.creation===request.id)put("terminal-selection",null);
    }
  }

  addProject(cx) {
    if(get("project-picker-open")||get("git-busy"))return;
    this.projectMenu=false;
    put("project-picker-open",true);
    const request=(get("project-open-sequence")||0)+1;
    put("project-open-sequence",request);put("project-opening",request);
    cx.spawn(async cx=>{
      try{
        const folder=await pickFolder({prompt:"Open project in Agent Workbench"});
        if(folder&&get("project-opening")===request)await this.openProjectFolder(folder,request);
      }catch(error){
        if(get("project-opening")===request)notify({title:"Could not open project",body:String(error.message||error),level:"error"});
      }finally{
        if(get("project-opening")===request)put("project-opening",null);
        put("project-picker-open",false);cx.notify();
      }
    });
    cx.notify();
  }

  async openProjectFolder(folder,request) {
    const current=()=>get("project-opening")===request&&!get("git-busy");
    if(!current())return;
    const physical=await exec("pwd",["-P"],{cwd:folder,timeout:10000});
    if(!current())return;
    if(physical.code!==0)throw Error(physical.stderr||"The selected folder is unavailable.");
    folder=physical.stdout.trimEnd();
    if(!folder)throw Error("Herdr could not resolve the selected folder.");
    const query=args=>exec("git",["--no-optional-locks","-c","core.fsmonitor=false",...args],{cwd:folder,timeout:10000});
    const found=await query(["rev-parse","--path-format=absolute","--show-toplevel","--git-common-dir"]);
    if(!current())return;
    let root=folder,common=null,worktrees=[{path:folder,branch:"folder"}];
    if(found.code===0){
      [root,common]=found.stdout.trimEnd().split("\n");
      if(!root||!common)throw Error("Git did not return the project's root and common directory.");
      const result=await query(["worktree","list","--porcelain","-z"]);
      if(!current())return;
      if(result.code!==0)throw Error(result.stderr||"Could not list project worktrees.");
      worktrees=parseWorktrees(result.stdout);
      if(!worktrees.some(tree=>tree.path===root))throw Error("The selected checkout is missing from Git's worktree list.");
    }else if(!/not a git repository/i.test(found.stderr||""))throw Error(found.stderr||"Could not inspect the selected project.");
    const id=locationKey(null,common||folder),catalog=get("catalog")||get("projects")||[];
    if(!catalog.some(p=>p.id===id)){
      const project={id,name:basename(worktrees[0].path),on:null,common,root:worktrees[0].path,worktrees,tabs:[]};
      put("catalog",orderedProjects([...catalog,project],get("project-order")||[]));
      put("reviews",{...(get("reviews")||{}),[id]:root});
    }
    // Registration precedes core creation. Selection and exact-tab adoption use
    // the same pending request machinery as Terminal +, even from Welcome.
    this.reopenProject(id,{cwd:folder,on:null});
  }

  moveTerminal(projectId,from,target,after=false) {
    const project=(get("projects")||[]).find(p=>p.id===projectId);if(!project)return;
    if(from===target||![from,target].every(id=>this.liveTerminalTabs(project).some(tab=>tab.tab===id)))return;
    const order=reorderTabs(project.tabs,from,target,after);
    this.saveTerminalOrder(projectId,order);
  }

  saveTerminalOrder(projectId,order) {
    put("tab-order",{...(get("tab-order")||{}),[projectId]:order});
    for(const key of ["projects","catalog"])put(key,(get(key)||[]).map(p=>p.id===projectId?{...p,tabs:orderedTabs(p.tabs,order)}:p));
  }

  saveProjectOrder(visibleOrder) {
    const catalog=orderedProjects(get("catalog")||get("projects")||[],get("project-order")||[]);
    const order=projectOrder(catalog,visibleOrder);
    put("project-order",order);
    put("catalog",orderedProjects(catalog,order));
    put("projects",orderedProjects(get("projects")||[],order));
  }

  closeTerminal(item,project) {
    if(!project?.tabs.some(t=>t.tab===item.tab))return;
    // Explicit tab close uses the core's existing close/last-tab semantics.
    // Project close above deliberately never calls this operation.
    run("tab.close",{id:item.tab});
  }

  liveTerminalTabs(project, sp=spaces()) {
    const live=new Set(sp.flatMap(space=>space.tabs.map(tab=>tab.id)));
    // A missing tab only means closed when its machine has an authoritative
    // layout. A disconnected/loading remote must retain its remembered tabs.
    const ready=new Set((typeof machines==='function'?machines():[{name:null,layout:'ready'}])
      .filter(machine=>machine.layout==='ready').map(machine=>machine.name||null));
    return (project?.tabs||[]).filter(item=>live.has(item.tab)||!ready.has(item.on||project.on||null));
  }

  reconcileClosedTabs() {
    const sp=spaces();
    for(const name of ['catalog','projects']) {
      const list=get(name);
      if(!list)continue;
      const next=list.map(project=>{
        const tabs=this.liveTerminalTabs(project,sp);
        return tabs.length===project.tabs.length?project:{...project,tabs};
      });
      if(next.some((project,i)=>project!==list[i]))put(name,next);
    }
  }

  dragIds() {
    return this.role==="projects" ? (get("projects")||[]).map(p=>p.id) : this.liveTerminalTabs(visibleProject()).map(t=>t.tab);
  }

  dragContext() { return this.role==="projects" ? null : visibleProject()?.id; }

  startDrag(id,event,cx) {
    cx.stop_propagation();
    this.cancelDrag(cx);
    if(this.role==="terminals"&&event.click_count===2){run("tab.rename",{id});return;}
    if(!event.bounds||!event.local_position||!this.stripSize)return;
    const ids=this.dragIds(),zoom=settings().zoom||1,gap=this.role==="projects"?CHROME.projectTabGap:TABS.gap;
    const widths=Object.fromEntries(ids.map(key=>[key,this.tabWidths[key]]));
    widths[id]=event.bounds.width/zoom;
    if(!ids.includes(id)||ids.some(key=>!Number.isFinite(widths[key])||widths[key]<=0))return;
    const offset=this.role==="terminals"?this.scroll.offset().x:0;
    const slot=tabSlots(ids,widths,gap).find(s=>s.id===id);
    // Window-wide move events remember the actual viewport, including while a
    // tab is still settling. Its animated label is not the viewport's origin.
    const bounds=this.stripBounds||{x:event.bounds.x-(slot.left-offset)*zoom,
      y:event.bounds.y-(this.stripSize.height-event.bounds.height)/2,
      width:this.stripSize.width,height:this.stripSize.height};
    this.drag=new TabDrag({kind:this.role,id,project:this.dragContext(),ids,widths,gap,zoom,
      itemHeight:this.role==="projects"?CHROME.projectTabHeight:TABS.height,
      position:event.position,grab:{x:event.local_position.x/zoom,y:event.local_position.y/zoom},bounds,offset});
    this.drag.focus=focused();
  }

  validDrag() {
    return this.drag?.matches(this.dragIds(),this.dragContext(),settings().zoom||1) && window()?.active!==false;
  }

  updateDrag(event,cx) {
    if(event.bounds)this.stripBounds={...event.bounds};
    if(!this.drag)return;
    if(event.pressed_button!=="left"||!this.validDrag()){this.cancelDrag(cx);return;}
    const drag=this.drag,wasActive=drag.active;
    const previous=drag.order.indexOf(drag.id);
    drag.update(event.position,event.bounds,this.role==="terminals"?this.scroll.offset().x:0);
    // Share only slot changes. Keep the real project order stable until drop.
    if(this.role==='projects'&&drag.order[previous]!==drag.id)put('project-order-preview',[...drag.order]);
    if(drag.active&&!wasActive){this.handle.focus();this.topTab=drag.id;}
    if(drag.active){this.scheduleDragScroll(cx);cx.notify();}
  }

  scheduleDragScroll(cx) {
    const drag=this.drag;
    if(!drag||drag.edgeIndex()<0){this.dragScroll?.cancel();this.dragScroll=null;return;}
    if(this.dragScroll)return;
    // Edge navigation, one item at a time. This is not an animation timer;
    // it exists only while a dragged tab is held at an overflowing edge.
    this.dragScroll=cx.timer.after(160,cx=>{
      this.dragScroll=null;
      if(!this.validDrag()){this.cancelDrag(cx);return;}
      drag.update(drag.pointer,drag.bounds,this.scroll.offset().x);
      const index=drag.edgeIndex();
      if(index>=0){this.scroll.scroll_to_item(index);cx.notify();this.scheduleDragScroll(cx);}
    });
  }

  restoreDragFocus(drag) {
    if(drag?.active&&window()?.active!==false&&this.handle.is_focused()&&drag.focus?.tab===focused()?.tab&&drag.focus?.pane&&panes().some(p=>p.pane===drag.focus.pane))
      run("pane.focus",{pane:drag.focus.pane});
  }

  cancelDrag(cx) {
    const drag=this.drag;this.drag=null;
    if(drag?.active&&this.role==='projects')put('project-order-preview',null);
    this.dragScroll?.cancel();this.dragScroll=null;
    this.restoreDragFocus(drag);
    if(drag)cx.notify();
  }

  finishDrag(event,cx) {
    if(!this.drag)return;
    if(!this.validDrag()){this.cancelDrag(cx);return;}
    const drag=this.drag;
    drag.update(event.position,event.bounds,this.role==="terminals"?this.scroll.offset().x:0);
    if(drag.active)this.topTab=drag.id;
    this.drag=null;this.dragScroll?.cancel();this.dragScroll=null;
    if(drag.active&&drag.valid){
      if(drag.order.some((id,i)=>id!==drag.original[i])){
        if(this.role==="projects")this.saveProjectOrder(drag.order);
        else this.saveTerminalOrder(drag.project,drag.order);
      }
    } else if(drag.clickedSource()) {
      if(this.role==="projects")this.chooseProject((get("projects")||[]).find(p=>p.id===drag.id));
      else {const p=visibleProject();this.chooseTerminal(p.tabs.find(t=>t.tab===drag.id),p);}
    }
    if(drag.active&&this.role==='projects')put('project-order-preview',null);
    this.restoreDragFocus(drag);
    cx.notify();
  }

  // `herdr-run switch BRANCH` already switched the servers; select the same
  // feature so Worktrees, Project and Commit follow. A just-created worktree may
  // need one discovery pass first, so retry briefly; a newer request wins.
  syncSelection(cx) {
    cx.spawn(async cx=>{
      try {
        const result=await exec("python3",["-B",appHome()+"/mods/workbench-agents/herdr_run.py","selection"],{timeout:15000});
        const request=JSON.parse(result.stdout||"{}");
        if(!request.project||!request.branch||request.at<=(this.selectionAt||0))return;
        this.selectionAt=request.at;
        put("repositories-refresh",(get("repositories-refresh")||0)+1);this.repositories.refresh(cx);
        for(let attempt=0;attempt<20&&this.selectionAt===request.at;attempt++){
          if(selectBranch(request.project,request.branch,request.removed||[])){cx.notify();return;}
          await cx.sleep(500);
        }
      } catch {}
    });
  }

  command(command,cx) {
    const id=command.split(".").pop();
    if(id==="git" || id==="files") this.mode(id);
    else if(id==="move-terminal") {
      const request=get("move-terminal-request");put("move-terminal-request",null);
      const project=(get("projects")||[]).find(p=>p.id===request?.project);
      if(project&&JSON.stringify(project.tabs.map(t=>t.tab))===JSON.stringify(request.order))
        this.moveTerminal(project.id,request.from,request.target,request.after);
    }
    else if(id==="open-agent") { const address=get("open-agent-request");put("open-agent-request",null);this.openAgent(address); }
    else if(id==="close-project")this.closeProject(get("project"),cx);
    else if(id==="reopen-project")this.reopenProject((get("closed-projects")||[]).at(-1));
    else if(id==="open-project")this.addProject(cx);
    else if(id==="new") this.newTerminal();
    else if(id==="new-in-project") {
      // A project id, or {project,cwd,on} from a worktree's "New Terminal Here".
      const request=get("new-terminal-request");put("new-terminal-request",null);
      if(request?.cwd)this.newTerminalIn(request.project,{cwd:request.cwd,on:request.on||null});else this.newTerminalIn(request);
    }
    else if(id==="create-terminal") this.launchTerminals(cx);
    else if(id==="refresh-repositories") {put("repositories-refresh",(get("repositories-refresh")||0)+1);this.repositories.refresh(cx);}
    else if(id==="sync-selection") this.syncSelection(cx);
    else if(id==="worktrees" || id==="branches") this.dock(id);
    else if(id==="terminals") this.dock("terminals");
    else if(id==="hide-dock")this.hideDock();
    else if(id==="dismiss") {this.projectMenu=false;cx.notify();put("picker-request",0);run("workbench-branches.dismiss",{});}
    else if(id==="project-menu") {this.projectMenu=!this.projectMenu;cx.notify();}
    else if(id==="toggle-fullscreen") this.windowControls?.perform('fullscreen',cx);
    else if(id==="project-next" || id==="project-prev") {
      const projects=get("projects")||[], index=projects.findIndex(p=>p.id===get("project"));
      if(projects.length) this.chooseProject(projects[(index+(id==="project-next"?1:-1)+projects.length)%projects.length]);
    }
    else if(id.startsWith("worktree-")) {
      const tree=visibleProject()?.worktrees[Number(id.slice(9))-1];
      if(tree) this.chooseWorktree(tree.path);
    }
    else if(id==="next" || id==="prev") {
      const project=visibleProject(); if(!project?.tabs.length) return;
      const active=focused()?.tab, index=project.tabs.findIndex(t=>t.tab===active);
      this.chooseTerminal(project.tabs[(index+(id==="next"?1:-1)+project.tabs.length)%project.tabs.length],project);
    }
    else if(id.startsWith("terminal-")) {
      const item=visibleProject()?.tabs[Number(id.slice(9))-1]; if(item) this.chooseTerminal(item);
    }
    else if(id.startsWith("project-")) {
      const project=(get("projects")||[])[Number(id.slice(8))-1]; if(project) this.chooseProject(project);
    }
  }

  button(id,label,tip,action,selected=false) {
    const t=theme();
    return h_flex().id(id).h(28).min_w(28).px(6).gap(5).items_center().justify_center().rounded(RADIUS.control).flex_none()
      .bg(selected?t.selected:["projects","titlebar"].includes(this.role)?t.canvas:t.chrome).text_color(selected?t.foreground:t.muted).tooltip(tip)
      .when(selected,e=>frostedSelection(e,t,28))
      .cursor_pointer().hover(s=>s.bg(selected?t.selected:t.hover).text_color(t.foreground))
      .on_mouse_down("left",(_e,cx)=>cx.stop_propagation()).on_click((_e,cx)=>{cx.stop_propagation();action(cx);}).child(label);
  }

  projectTab(p,preview=false,measure=false) {
    const t=theme(),selected=p.id===get("project");
    return h_flex().id(`${measure?"measure-project":preview?"drag-project":"project"}-${p.id}`).h(CHROME.projectTabHeight).px(12).gap(6).items_center().flex_1().min_w(0).rounded(RADIUS.control)
      .bg(preview?t.surface:selected?t.selected:t.canvas)
      .when(selected&&!preview,e=>frostedSelection(e,t,CHROME.projectTabHeight))
      .when(preview,e=>e.border_1().border_color(t.muted))
      .text_color(selected?t.foreground:t.muted)
      .when(!preview&&!measure,e=>e.cursor_pointer().hover(s=>s.bg(selected?t.selected:t.hover))
        .when(!this.drag?.active,e=>e.tooltip(p.root+(p.on?` · ${p.on}`:"")))
        .on_mouse_down("left",(event,cx)=>this.startDrag(p.id,event,cx)))
      .child(div().size(20).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_center().text_size(12).child(p.name))
      .child(preview||measure?div().size(20).flex_none().child(icon("closeSmall",14)):
        this.closeButton(`close-project-${p.id}`,"Close project and stop managed services",cx=>this.closeProject(p.id,cx)));
  }

  terminalTab(item,project,sp,ps,preview=false,measure=false) {
    const tab=sp.find(s=>s.id===item.space)?.tabs.find(x=>x.id===item.tab);
    if(!tab)return div().h(TABS.height).w(TABS.minWidth);
    const t=theme(),own=ps.filter(p=>p.tab===tab.id),lead=own.find(p=>p.program?.agent)||own[0];
    const label=terminalLabel(tab,lead),wt=project.worktrees.find(w=>w.path===item.root),selected=tab.id===focused()?.tab;
    return tabSurface(`${measure?"measure-terminal":preview?"drag-terminal":"terminal"}-${tab.id}`,t,selected,preview)
      .when(!preview&&!measure,e=>e
        .when(!this.drag?.active,e=>e.tooltip(`${label}\n${wt?.branch||lead?.branch||""}\n${item.root||item.cwd}`))
        .on_mouse_down("left",(event,cx)=>this.startDrag(item.tab,event,cx))
        .on_mouse_down("right",(_e,cx)=>{this.cancelDrag(cx);cx.stop_propagation();openOverlay({mod:"menu",kind:"popup",width:220,props:{tab:"tab",target:{id:tab.id,space:item.space}}});}))
      .child(tabLabel(label))
      .when(tab.status==="working",e=>e.child(svg("mods/workspace-chrome/spinner.svg").size(TABS.statusSize).text_color(t.working).spin(900)))
      .when(tab.status==="done"||tab.status==="blocked",e=>e.child(div().text_color(t[tab.status]).child(tab.status==="done"?"✓":"!")))
      .child(tabClose(`${measure?'measure-close':'close'}-terminal-${tab.id}`,icon("closeSmall",TABS.closeIconSize),t,
        ()=>this.closeTerminal(item,project),cx=>this.cancelDrag(cx),preview||measure));
  }

  tabStrip(items,draw,tail=null) {
    const projects=this.role==="projects",drag=this.drag?.active?this.drag:null;
    const key=item=>projects?item.id:item.tab,byId=new Map(items.map(item=>[key(item),item]));
    const order=drag?drag.order:items.map(key),height=projects?CHROME.projectTabHeight:TABS.height;
    const zoom=settings().zoom||1,gap=projects?CHROME.projectTabGap:TABS.gap;
    const equalWidth=this.stripSize?Math.max(0,(this.stripSize.width/zoom-gap*Math.max(0,order.length-1))/Math.max(1,order.length)):null;
    const widths=Object.fromEntries(order.map(id=>[id,drag?.widths[id]??(projects?equalWidth:null)??this.tabWidths[id]??TABS.minWidth]));
    const slots=tabSlots(order,widths,gap),top=((this.stripSize?.height/zoom||height+2*TABS.inset)-height)/2;
    // Keep the same native motion element through idle, drag and release. Only
    // its targets change; ongoing springs can be redirected without a jump.
    const painted=[...slots.filter(slot=>slot.id!==(drag?.id||this.topTab)),...slots.filter(slot=>slot.id===(drag?.id||this.topTab))];
    const strip=projects?h_flex().id("project-strip").flex_1().min_w(0).h_full().gap(CHROME.projectTabGap).items_center():tabViewport("project-terminals").track_scroll(this.scroll);
    return strip.relative()
      .track_focus(this.handle)
      .on_key_down((event,cx)=>{
        if(event.key==="escape"&&this.projectMenu){cx.stop_propagation();this.projectMenu=false;cx.notify();}
        else if(event.key==="escape"&&this.drag){cx.stop_propagation();this.cancelDrag(cx);}
      })
      .on_size_change((size,cx)=>{
        if(!this.stripSize||size.width!==this.stripSize.width||size.height!==this.stripSize.height){
          if(this.drag)this.cancelDrag(cx);
          this.stripBounds=null;this.stripSize=size;cx.notify();
        }
      })
      .on_window_mouse_move((event,cx)=>this.updateDrag(event,cx))
      .on_window_mouse_up("left",(event,cx)=>this.finishDrag(event,cx))
      .children(order.map(id=>{
        const slot=h_flex().id(`tab-slot-${id}`).h(height).min_w(0)
          .when(projects&&!drag,e=>e.flex_1()).when(!projects||drag,e=>e.flex_none())
          .when(Boolean(drag),e=>e.w(drag.widths[id]))
          .on_size_change((size,cx)=>{
            const width=size.width/(settings().zoom||1);
            if(Math.abs((this.tabWidths[id]??-1)-width)>0.1){this.tabWidths[id]=width;cx.notify();}
          });
        if(drag?.id===id)return slot;
        const label=draw(byId.get(id),false,true);
        if(drag)label.w(drag.widths[id]);
        // Natural in-flow slots measure labels and keep native scroll-to-item
        // navigation. Only the absolutely positioned spring layer is painted.
        return slot.invisible().child(label);
      }))
      .when(Boolean(tail),e=>e.child(div().id('tab-tail-slot').w(this.tailWidth||28).h(height).flex_none()))
      .children(painted.map(slot=>{
        const held=drag?.id===slot.id;
        return tabMotion({id:`tab-motion-${slot.id}`,left:held?drag.left:slot.left,top:held?drag.top:top,
          width:slot.width,height,held,child:draw(byId.get(slot.id),held,false).w_full().min_w(0)});
      }))
      .when(Boolean(tail),e=>e.child(tabMotion({id:'tab-tail-motion',left:slots.length?slots.at(-1).left+slots.at(-1).width+gap:0,
        top,height,child:tail.on_size_change((size,cx)=>{
          const width=size.width/(settings().zoom||1);
          if(Math.abs((this.tailWidth||28)-width)>0.1){this.tailWidth=width;cx.notify();}
        })})));
  }

  railItems() { return railItems(this.role,get("rail-order")?.[this.role]); }

  railPadding() {
    const root=typeof layout==="function"?layout():null;
    const tabs=findNode(root,"terminal-tabs"),terminals=findNode(root,"terminals"),surface=findNode(root,"terminal-surface"),dock=findNode(root,"dock-view");
    const padding=Array.isArray(terminals?.padding)?terminals.padding[0]:terminals?.padding;
    const header=(padding??WORKSPACE.outerInset)+(tabs?.size?.px??CHROME.terminalHeaderHeight)+(surface?.gap??0);
    return railTopPadding(this.role,this.railSize?this.railSize.height/(settings().zoom||1):Infinity,
      header,Boolean(dock?.hidden),this.railItems().length,WORKSPACE.outerInset);
  }

  activateRailItem(id) {
    const item=this.railItems().find(item=>item.id===id);
    if(!item)return;
    if(this.role==="review-rail")this.mode(item.target);
    else this.dock(item.target);
  }

  startRailDrag(id,event,cx) {
    cx.stop_propagation();
    this.cancelRailDrag(cx);
    if(!event.bounds||!event.local_position||!this.railSize)return;
    const ids=this.railItems().map(item=>item.id),index=ids.indexOf(id);
    if(index<0)return;
    const zoom=settings().zoom||1,{height,gap}=RAIL_METRICS,paddingTop=this.railPadding();
    const bounds={x:event.bounds.x-(this.railSize.width-event.bounds.width)/2,
      y:event.bounds.y-(paddingTop+index*(height+gap))*zoom,
      width:this.railSize.width,height:this.railSize.height};
    this.railDrag=new RailDrag({id,role:this.role,ids,zoom,position:event.position,bounds,paddingTop,
      grab:{x:event.local_position.x/zoom,y:event.local_position.y/zoom}});
    this.railDrag.focus=focused();
  }

  validRailDrag() {
    return this.railDrag?.matches(this.railItems().map(item=>item.id),this.role,settings().zoom||1) &&
      this.railDrag.paddingTop===this.railPadding() && window()?.active!==false;
  }

  updateRailDrag(event,cx) {
    if(!this.railDrag)return;
    if(event.pressed_button!=="left"||!this.validRailDrag()){this.cancelRailDrag(cx);return;}
    const drag=this.railDrag,wasActive=drag.active;
    drag.update(event.position,event.bounds);
    if(drag.active&&!wasActive)this.handle.focus();
    if(drag.active)cx.notify();
  }

  cancelRailDrag(cx) {
    const drag=this.railDrag;this.railDrag=null;
    this.restoreDragFocus(drag);
    if(drag)cx.notify();
  }

  finishRailDrag(event,cx) {
    if(!this.railDrag)return;
    if(!this.validRailDrag()){this.cancelRailDrag(cx);return;}
    const drag=this.railDrag;
    drag.update(event.position,event.bounds);
    this.railDrag=null;
    if(drag.active&&drag.valid){
      if(drag.order.some((id,i)=>id!==drag.original[i]))
        put("rail-order",{...(get("rail-order")||{}),[this.role]:drag.order});
    } else if(drag.clickedSource())this.activateRailItem(drag.id);
    this.restoreDragFocus(drag);
    cx.notify();
  }

  railButton(item,preview=false) {
    const t=theme(),selected=item.target===(this.role==="review-rail"?(get("mode")||"git"):(get("dock")||"terminals"));
    const height=RAIL_METRICS.height;
    return h_flex().id(preview?`rail-preview-${item.id}`:item.id).w(RAIL_METRICS.width).h(height)
      .flex_none().items_center().justify_center().rounded(RADIUS.control)
      .bg(preview?t.surface:selected?t.selected:t.canvas).text_color(selected?t.foreground:t.muted)
      .when(selected&&!preview,e=>frostedSelection(e,t,height))
      .when(preview,e=>e.border_1().border_color(t.muted))
      .when(!preview,e=>e.cursor_pointer().hover(s=>s.bg(selected?t.selected:t.hover).text_color(t.foreground))
        .when(!this.railDrag?.active,e=>e.tooltip(item.title))
        .on_mouse_down("left",(event,cx)=>this.startRailDrag(item.id,event,cx)))
      .child(icon(item.icon,20).text_color(selected?t.foreground:t.muted));
  }

  toolRail() {
    const t=theme(),items=this.railItems(),drag=this.railDrag?.active?this.railDrag:null;
    const byId=new Map(items.map(item=>[item.id,item])),order=drag?drag.order:items.map(item=>item.id);
    return v_flex().id(this.role).size_full().pt(this.railPadding()).pb(RAIL_METRICS.padding).gap(RAIL_METRICS.gap)
      .items_center().rounded(RADIUS.panel).bg(t.canvas).relative().overflow_hidden().track_focus(this.handle)
      .on_key_down((event,cx)=>{if(event.key==="escape"&&this.railDrag){cx.stop_propagation();this.cancelRailDrag(cx);}})
      .on_size_change((size,cx)=>{
        if(this.railDrag&&this.railSize&&(size.width!==this.railSize.width||size.height!==this.railSize.height))this.cancelRailDrag(cx);
        const previousPadding=this.railPadding();
        this.railSize=size;
        if(this.railPadding()!==previousPadding)cx.notify();
      })
      .on_window_mouse_move((event,cx)=>this.updateRailDrag(event,cx))
      .on_window_mouse_up("left",(event,cx)=>this.finishRailDrag(event,cx))
      .children(order.map(id=>drag?.id===id?
        div().id(`rail-slot-${id}`).w(RAIL_METRICS.width).h(RAIL_METRICS.height).flex_none().rounded(RADIUS.control).bg(t.hover).border_1().border_color(t.muted):
        this.railButton(byId.get(id))))
      .when(Boolean(drag),e=>e.child(div().id("dragged-rail-preview").absolute().left(drag.left).top(drag.top)
        .w(RAIL_METRICS.width).h(RAIL_METRICS.height).opacity(0.85).child(this.railButton(byId.get(drag.id),true))));
  }

  render(cx) {
    if(this.role==="projects"&&!checking())this.queueFocusSync(cx);
    if(this.drag&&!this.validDrag())this.cancelDrag(cx);
    if(this.railDrag&&!this.validRailDrag())this.cancelRailDrag(cx);
    const t=theme(), project=visibleProject(), review=get("review");
    if(this.role==="projects") {
      const fullscreen=Boolean(window()?.fullscreen);
      if(this.fullscreen!==undefined&&this.fullscreen!==fullscreen) {
        this.cancelDrag(cx);this.projectMenu=false;this.stripBounds=null;this.stripSize=null;
      }
      this.fullscreen=fullscreen;
      const connections=machines(),closed=new Set(get('closed-projects')||[]);
      const settled=new Set(connections.filter(m=>m.layout!=='loading').map(m=>m.name||null));
      const projects=(get("projects")||[]).filter(p=>!closed.has(p.id)&&settled.has(p.on||null));
      const loading=!connections.length||connections.some(m=>m.layout==='loading');
      const recent=(get("catalog")||[]).filter(p=>(get("closed-projects")||[]).includes(p.id));
      const trigger=this.button("project-add",icon("add"),"Open / reopen project",cx=>{this.projectMenu=!this.projectMenu;this.handle.focus();cx.notify();});
      const strip=this.tabStrip(projects,(p,preview,measure)=>this.projectTab(p,preview,measure))
        .when(!projects.length,e=>e.child(div().text_size(12).text_color(t.dim).child(loading?'Loading projects…':
          connections.some(m=>m.layout==='unavailable')?'Machine unavailable':this.busy?"Discovering projects…":"Open a project with +")));
      // The layout owns window dragging in the strip's gaps and the explicit
      // handle. Tabs and buttons consume presses before they reach that region.
      const bar=h_flex().id("workbench-titlebar").w_full().h(fullscreen?CHROME.titlebarHeight:CHROME.windowedTitlebarHeight)
        .flex_none().min_w(0).pr(CHROME.titlebarRightInset).gap(CHROME.projectTabGap).items_center().bg(t.canvas)
        .child(this.windowControls.render(t))
        .child(fullscreen?strip:div().flex_1().h_full())
        .child(div().id('titlebar-drag-handle').w(CHROME.titlebarDragWidth).h_full().flex_none().tooltip('Drag to move window'))
        .child(Popup.new("project-menu",trigger).anchor("top_right").when(this.projectMenu,e=>e.content(
          v_flex().w(340).p(6).gap(4).rounded(RADIUS.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg()
             .track_focus(this.handle)
             .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
             .on_key_down((event,cx)=>{if(event.key==='escape'){cx.stop_propagation();this.projectMenu=false;cx.notify();}})
             .on_mouse_down_out((_e,cx)=>{this.projectMenu=false;cx.notify();})
            .child(this.button("open-folder","Open Folder…","Open a project folder",cx=>this.addProject(cx)))
            .when(recent.length,e=>e.child(div().px(8).py(4).text_size(11).text_color(t.dim).child("Reopen Project")))
            .children(recent.map(p=>this.button(`reopen-${p.id}`,p.name,p.root,cx=>{this.reopenProject(p.id);cx.notify();}))))))
        .child(this.button("settings",icon("settings"),"Herdr settings",()=>run("app.settings",{})));
      return v_flex().id("workbench-header").size_full().min_w(0).gap(CHROME.headerRowGap).bg(t.canvas)
        .child(bar)
        .when(!fullscreen,e=>e.child(h_flex().id("windowed-projects").w_full().min_w(0)
          .h(CHROME.projectTabHeight+2*CHROME.projectRowInset).flex_none()
          .px(CHROME.railWidth+CHROME.railGap+WORKSPACE.outerInset)
          .on_mouse_down('left',(_e,cx)=>cx.stop_propagation()).child(strip)));
    }
    if(this.role==="review-rail"||this.role==="dock-rail")return this.toolRail();
    if(this.role==="worktree") {
      const request=get("picker-request");
      if(request!==this.request) { this.picker=Boolean(request); this.request=request; }
      const trigger=this.button("worktree-picker",`⑂  ${review?.branch||"Select worktree"}${review?.main?" · main checkout":review?` · ${basename(review.cwd)}`:""}  ▾`,review?.cwd||"Choose a worktree",cx=>{this.picker=!this.picker;cx.notify();},this.picker);
      const menu=v_flex().id("worktree-list").w(460).max_h(330).overflow_y_scrollbar().p(6).gap(3).bg(t.popover).border_1().border_color(t.border).rounded(RADIUS.panel).shadow_lg()
        .on_mouse_down_out((_e,cx)=>{this.picker=false;cx.notify();})
        .children((project?.worktrees||[]).map(w=>v_flex().id(`wt-${w.path}`).px(10).py(7).gap(3).rounded(RADIUS.control).cursor_pointer()
          .bg(w.path===review?.cwd?t.selected:t.popover).hover(s=>s.bg(w.path===review?.cwd?t.selected:t.hover))
          .on_click((_e,cx)=>{this.chooseWorktree(w.path);cx.notify();})
          .child(div().text_color(t.foreground).child(`${w.path===review?.cwd?"✓ ":""}${w.branch} · ${w.path===project.root?"main checkout":basename(w.path)}`))
          .child(div().text_size(10).text_color(t.dim).truncate().child(w.path))));
      return h_flex().size_full().min_w(0).px(10).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(Popup.new("worktree-menu",trigger).anchor("top_left").when(this.picker,e=>e.content(menu)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(review?.cwd||"").child(review?.cwd||""))
        .child(div().text_size(11).text_color(t.dim).child("Review pinned"));
    }
    if(this.role==="terminals") {
      const sp=spaces(), ps=panes();
      const ready=machines().some(m=>(m.name||null)===(project?.on||null)&&m.layout==='ready');
      return v_flex().id("terminal-tabs-panel").size_full().min_w(0).px(CHROME.panelInset).justify_center().rounded(RADIUS.panel).bg(t.background)
        .child(tabBar("terminal-tabs-header",t).relative().top(CHROME.terminalTabOffsetY)
        .child(this.tabStrip(ready?this.liveTerminalTabs(project,sp):[],(item,preview,measure)=>this.terminalTab(item,project,sp,ps,preview,measure),
          this.button("terminal-new",icon("add"),`New terminal in ${project?.name||"project"}`,()=>this.newTerminal()).h(TABS.height)))
        .child(this.button("terminal-split",icon("diff"),"Split Right",()=>run("pane.split",{direction:"right"})))
        .child(this.button("terminal-hide",icon("hide"),"Hide Terminal",()=>this.hideDock())));
    }
    if(this.role==="terminal-starting")return div().size_full().rounded(RADIUS.panel).bg(t.background);
    if(this.role==="welcome"||this.role==="terminal-empty") {
      const welcome=this.role==="welcome";
      return v_flex().size_full().gap(14).items_center().justify_center().rounded(RADIUS.panel).bg(t.background).text_color(t.foreground)
        .child(div().text_size(20).font_semibold().child(welcome?"Open a Project":"No terminal selected"))
        .child(this.button("empty-open",welcome?"Open Folder…":"New Terminal",welcome?"Open a project":"Start in the opened project",cx=>welcome?this.addProject(cx):this.newTerminal()))
        .when(welcome,e=>e.children((get("catalog")||[]).filter(p=>(get("closed-projects")||[]).includes(p.id)).map(p=>
          this.button(`recent-${p.id}`,p.name,p.root,()=>this.reopenProject(p.id)))));
    }
    return div();
  }

  closeButton(id,tip,action) {
    const t=theme();
    return div().id(id).size(20).flex_none().rounded(RADIUS.control).flex().items_center().justify_center().cursor_pointer().tooltip(tip)
      .hover(e=>e.bg(t.hover)).on_mouse_down("left",(_e,cx)=>{this.cancelDrag(cx);cx.stop_propagation();})
      .on_click((_e,cx)=>{cx.stop_propagation();action(cx);cx.notify();}).child(icon("closeSmall",14));
  }

  close() { this.windowControls?.cancel();this.focusSync?.cancel();this.dragScroll?.cancel();this.scroll?.release();this.handle?.release(); }
}
