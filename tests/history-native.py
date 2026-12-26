"""Check history/agent states; --live DIR also exercises magnetic motion in a native overlay."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / 'tests/native/host.js'
SOURCE = '''
import WorkbenchAgents from './agents/main.js';
import { historyRows } from './agents/history-model.js';
import { setShared } from './agents/fixture-herdr.js';
export default class HistoryFixture extends WorkbenchAgents {
  init(input,cx) {
    super.init({role:'history'},cx);
    const state=this.history.state;
    state.target={address:'fixture',title:'History verification',registration:'fixture.json'};
    state.connection={sessionID:'fixture',title:'History verification',navigation:true};
    state.loaded=true;
    state.rows=historyRows(Array.from({length:125},(_,index)=>124-index).map(i=>({id:'m'+i,created:1700000000000+i*60000,
      text:i===4?'':i===3?'A long message '.repeat(100):'History message '+i,files:i===4?['image.png']:[]})));
    state.selected='m1';
    MODE
  }
}
'''
MODES = {
    'populated': '',
    'rename': 'state.connection.rename=true;this.titleEditor.begin(cx);',
    'empty': 'state.rows=[];',
    'loading': 'state.connection=null;state.loaded=false;state.loading=true;state.rows=[];',
    'disconnected': 'state.error="OpenCode disconnected. Reconnecting…";',
    'unsupported': 'state.connection.navigation=false;',
    'unselected': 'state.target=null;state.rows=[];',
    'older': 'state.cursor="older";state.rows=state.rows.slice(0,3);',
    'reactions': "this.reactions.sync();this.reactions.saved.set('m124','⭐');this.reactions.open('m124',null,cx);",
    'library': "this.reactions.sync();this.reactions.open('m124',null,cx);this.reactions.menu.expanded=true;this.reactions.library={Smileys:[['😀','grinning face']]};",
    'services-drag-source': "setShared('agent-workbench.services-drag',{from:'rail',phase:'active',at:1});",
}

RAIL_SOURCE = '''
import WorkbenchAgents from './agents/main.js';
import { setShared } from './agents/fixture-herdr.js';
import { BlockDrag } from './agents/services-placement.js';
export default class RailFixture extends WorkbenchAgents {
  init(input,cx) {
    super.init({role:'rail'},cx);
    MODE
  }
  // A drag over a 280x600 column left of the rail, with each block's top rows.
  lift(from, real, points) {
    this.railBox={x:290,y:0,width:42,height:600};
    this.blockDrag=new BlockDrag({from,start:points[0],grab:{x:24,y:18},zoom:1,column:{x:0,y:0,width:280,height:600},
      real,rail:this.railBox,iconTop:44,servicesHeight:180,gap:0});
    for (const point of points) this.blockDrag.update(point);
    const rows=n=>Array.from({length:n},(_,i)=>({text:'Row '+i,meta:'12:0'+i}));
    this.previewContent={agents:{title:null,lines:[{heading:true,text:'cronvy'},...rows(4)]},
      messages:{title:'Your messages',lines:rows(6)},services:{title:'Services',lines:[{heading:true,text:'cronvy'},{text:'Cronvy',meta:'3/3'}]}};
  }
  rows() { return []; }
  isOpen(view) { return view==='agents'; }
}
'''

AGENTS_SOURCE = '''
import WorkbenchAgents from './agents/main.js';
import { setShared } from './agents/fixture-herdr.js';
import { checking as nativeChecking, nextCommand } from 'herdr';
export default class AgentsFixture extends WorkbenchAgents {
  init(input,cx) {
    super.init({role:'panel'},cx);
    setShared('agent-workbench.projects',[{id:'p',name:'Project',tabs:['a','shell','b','c'].map(tab=>({tab}))}]);
    this.fixtureRows=[['one','a'],['two','b'],['helper',null],['split','b'],['three','c']].map(([address,tab])=>({address,title:'Agent '+address,
      tab,pane:tab?address:null,parent:tab?null:'two',projectId:'p',groupKey:'p',project:'Project',status:'idle'}));
    MODE
    if(!nativeChecking())cx.spawn(async cx=>{
      for(;;) {
        const command=(await nextCommand()).split('.').pop();
        if(command==='drag')this.begin(cx);
        else if(command==='release') {
          this.finishDrag({position:{x:150,y:210},button:'left'},cx);
          const groups=new Map(['a','b','c'].map(tab=>[tab,this.fixtureRows.filter(r=>r.tab===tab||!r.tab&&tab==='b')]));
          this.fixtureRows=['b','a','c'].flatMap(tab=>groups.get(tab));
          setShared('agent-workbench.projects',[{id:'p',name:'Project',tabs:['shell','b','a','c'].map(tab=>({tab}))}]);
          setShared('agent-workbench.move-terminal-request',null);
        } else if(command==='cancel')this.cancelDrag(cx);
        else if(command==='menu')this.menu='one';
        cx.notify();
      }
    });
  }
  begin(cx) {
    this.agentBounds=null;
    this.startDrag(this.fixtureRows.find(r=>r.address==='one'),{position:{x:150,y:115},local_position:{x:50,y:15},
      bounds:{x:100,y:100,width:300,height:30}},cx);
    this.updateDrag({position:{x:150,y:210},pressed_button:'left'},cx);
  }
  rows() { return this.fixtureRows; }
  isOpen() { return true; }
}
'''

SERVICES_SOURCE = '''
import WorkbenchAgents from './agents/main.js';
import { setShared } from './agents/fixture-herdr.js';
import { serviceScope } from './agents/services-order.js';
import { checking as nativeChecking, nextCommand, setShared as report, closeOverlay, props } from 'herdr';
export default class ServicesFixture extends WorkbenchAgents {
  init(input,cx) {
    super.init({role:'services'},cx);
    const base={managed:true,stack:'shop-1',root:'/work/shop',projectId:'p',groupKey:'p',project:'Shop',error:'',details:[],group:'Shop'};
    const api={...base,key:'shop-1/api',name:'api',label:'Platform API',state:'ready',ports:[8000],urls:['http://localhost:8000'],
      port:8000,url:'http://localhost:8000',
      terminal:'t1',cwd:'/work/shop/.worktrees/login/api',checkout:'.worktrees/login/api',branch:'feature/login',
      details:[{label:'Login',value:'admin@example.test',secret:false},{label:'Password',value:'dev123',secret:true}]};
    const web={...base,key:'shop-1/web',name:'web',label:'Frontend',state:'starting',ports:[],urls:[],terminal:'t2',
      port:5173,url:'http://localhost:5173',cwd:'/work/shop/.worktrees/login/web',checkout:'.worktrees/login/web',branch:'feature/login'};
    const catalog={...base,group:'',key:'shop-1/catalog',name:'catalog',label:'Catalog API',state:'failed',ports:[],urls:[],terminal:null,
      port:8001,url:'http://localhost:8001',cwd:'/work/shop/.worktrees/login/catalog',checkout:'.worktrees/login/catalog',
      error:'Catalog API exited with code 1\\\\nModuleNotFoundError: No module named fastapi'};
    const other={key:'9',pids:['9','10'],program:'python3.13',label:'tools',branch:'main',cwd:'/work/shop/tools',
      ports:[5001],urls:['http://localhost:5001'],projectId:'p',groupKey:'p',project:'Shop'};
    this.fixtureServices=[api,web,catalog,other];
    // The stack also has a stopped Shop member, which has no row but counts.
    this.fixtureStack={key:'shop-1',project:'/work/shop',desired:'running',workspace:'login',requested:'login',
      transition:{phase:'ready',target:'login'},services:[...[api,web,catalog].map(({name,state,group})=>({name,state,group})),
        {name:'docs',state:'stopped',group:'Shop'}]};
    this.fixtureSelected={name:'login',members:[]};
    this.services.stacks=()=>[this.fixtureStack];
    this.scanned=true;
    this.serviceSort.write=(scope,order)=>{setShared('agent-workbench.services-order',
      {...(this.fixtureOrder||{}),[scope]:order});this.fixtureOrder={...(this.fixtureOrder||{}),[scope]:order};};
    // Scripted gestures must not be cancelled by the person's real pointer
    // moving while this fixture is open. Production listeners are unchanged.
    const update=this.serviceSort.update.bind(this.serviceSort);
    this.serviceSort.update=(event,cx)=>{if(!this.sortSimulating||event.scripted)update(event,cx);};
    MODE
    if(!nativeChecking())cx.spawn(async cx=>{
      for(;;){
        const command=(await nextCommand()).split('.').pop();
        if(command==='dismiss'){report('workbench-test-services-sort',null);closeOverlay(props().overlay);break;}
        if(command==='inner'||command==='outer')this.reorder(command,cx);
        if(command==='release'){this.serviceSort.finish({...this.sortPointer,button:'left'},cx);this.sortSimulating=false;}
        if(command==='cancel'){this.serviceSort.cancel(cx);this.sortSimulating=false;}
        if(command==='expand'){this.expanded.add('shop-1/api');this.expanded.add('shop-1/catalog');}
        if(command==='collapse')this.collapsed.add('group:shop-1/shop');
        if(command==='stop'){this.stopped=this.fixtureServices.find(s=>s.name==='api');this.fixtureServices=this.fixtureServices.filter(s=>s!==this.stopped);}
        if(command==='start'&&this.stopped){this.fixtureServices.unshift(this.stopped);this.stopped=null;}
        report('workbench-test-services-sort', {order:this.fixtureOrder||{},
          heights:[...this.serviceSort.heights], drag:this.serviceSort.drag?.order||null,
          blocks:this.serviceBlocks().map(p=>p.blocks.map(b=>({id:b.id,members:b.members.map(s=>s.name)})))});
        cx.notify();
      }
    });
  }
  reorder(kind,cx) {
    this.sortSimulating=true;
    const project=this.serviceBlocks()[0], group=project.blocks.find(b=>b.group);
    const scope=serviceScope(project.id,kind==='inner'?group.id:null);
    const ids=kind==='inner'?group.members.map(s=>s.key):project.blocks.filter(b=>b.id!=='detected').map(b=>b.id);
    if(!this.serviceSort.scopes.has(scope))this.serviceSort.sync([{key:scope,ids}],cx);
    // Native --check has not laid out yet. Live commands use the actual measured heights.
    for(const id of ids)if(!this.serviceSort.heights.has(this.serviceSort.sizeKey(scope,id)))
      this.serviceSort.measure(scope,id,kind==='inner'?30:id===group.id?100:60,cx);
    const height=Object.values(this.serviceSort.widths(scope)).reduce((a,b)=>a+b,0);
    const bounds={x:10,y:20,width:280,height};
    this.serviceSort.scopes.get(scope).bounds=bounds;
    this.serviceSort.start(scope,ids[0],{position:{x:22,y:30}},cx);
    this.sortPointer={scripted:true,position:{x:22,y:20+height-5},pressed_button:'left',bounds:{x:0,y:0,width:320,height:900}};
    this.serviceSort.update(this.sortPointer,cx);
  }
  servicesShown(){return true;}
  serviceRows() { return this.fixtureServices; }
  selectedWorkspace() { return this.fixtureSelected; }
  isOpen() { return true; }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', type=Path)
    parser.add_argument('--live-services', type=Path)
    args = parser.parse_args()
    base = os.environ.get('TMPDIR')
    with tempfile.TemporaryDirectory(prefix='history-native-', dir=base) as temp:
        target = Path(temp) / 'fixture'
        shutil.copytree(ROOT / 'mods/workbench-agents', target / 'agents')
        for file in (target / 'agents').glob('*.js'):
            file.write_text(file.read_text().replace('from "herdr"', 'from "./fixture-herdr.js"')
                            .replace("from 'herdr'", "from './fixture-herdr.js'"))
        shutil.copy2(HOST, target / 'agents/fixture-herdr.js')
        (target / 'mod.json').write_text('{"place":"none","overlay":{"width":320,"height":440}}')
        for name, body in MODES.items():
            (target / 'main.js').write_text(SOURCE.replace('MODE',body))
            subprocess.run(['herdr-app','check',str(target)],check=True)
            print('History native:',name)
        for name, body in {
            'agents': '',
            'startup-loading': "setShared('fixture-machines',[{name:null,layout:'loading'}]);this.fixtureRows=[];",
            'startup-unavailable': "setShared('fixture-machines',[{name:null,layout:'unavailable'}]);this.fixtureRows=[];",
            'magnetic-drag': 'this.begin(cx);',
            'magnetic-landing': "this.begin(cx);this.finishDrag({position:{x:150,y:210},button:'left'},cx);",
            'close-menu': "this.menu='one';",
            'services-drag-source': "setShared('agent-workbench.services-drag',{from:'bottom',phase:'active',at:1});",
        }.items():
            (target / 'main.js').write_text(AGENTS_SOURCE.replace('MODE',body))
            subprocess.run(['herdr-app','check',str(target)],check=True)
            print('Agents native:',name)
        for name, body in {
            'services': '',
            'services-expanded': "this.expanded.add('shop-1/api');this.expanded.add('shop-1/catalog');",
            'services-revealed': "this.expanded.add('shop-1/api');this.revealed.add('shop-1/api/Password');",
            'services-busy': "this.serviceBusy='shop-1/api';this.expanded.add('shop-1/api');",
            'stack-preparing': "this.fixtureStack.transition={phase:'preparing',target:'checkout-flow'};this.fixtureSelected={name:'checkout-flow',members:[]};",
            'stack-mismatch': "this.fixtureSelected={name:'checkout-flow',members:[]};",
            'stack-failed': "this.fixtureStack={...this.fixtureStack,workspace:null,transition:{phase:'failed',target:'login',error:'Catalog API exited'}};",
            'services-error': "this.serviceError='No services registered for this project';",
            'group-collapsed': "this.collapsed.add('group:shop-1/shop');",
            'group-busy': "this.serviceBusy='group:shop-1/shop';",
            'port-copied': "this.expanded.add('shop-1/api');this.copied={key:'shop-1/api',at:Date.now()};",
            'group-all-running': "this.fixtureStack.services=this.fixtureStack.services.filter(s=>s.name!=='docs');",
            'empty': "this.fixtureServices=[];",
            'docked': "this.spot='middle';",
            # A one-server group: its header name opens the server (catalog made ready, alone in its group).
            'single-group-link': "const c=this.fixtureServices[2];Object.assign(c,{group:'Catalog',state:'ready',error:'',urls:['http://localhost:8001'],ports:[8001]});"
              "this.fixtureStack.services.find(s=>s.name==='catalog').group='Catalog';this.fixtureStack.services.find(s=>s.name==='catalog').state='ready';",
            'single-group-starting': "const c=this.fixtureServices[2];Object.assign(c,{group:'Catalog',state:'starting',error:''});"
              "this.fixtureStack.services.find(s=>s.name==='catalog').group='Catalog';",
            'docked-pressed': "this.spot='middle';setShared('agent-workbench.services-drag',{from:'middle',phase:'pressed',at:1,start:{x:0,y:0},grab:{x:4,y:4}});",
            'sort-inner': "this.reorder('inner',cx);",
            'sort-outer': "this.reorder('outer',cx);",
            'sort-saved': "setShared('agent-workbench.services-order',{[serviceScope('p')]:['service:shop-1/catalog','group:shop-1/shop'],[serviceScope('p','group:shop-1/shop')]:['shop-1/web','shop-1/api']});",
        }.items():
            (target / 'main.js').write_text(SERVICES_SOURCE.replace('MODE',body))
            subprocess.run(['herdr-app','check',str(target)],check=True)
            print('Services native:',name)
        for name, body in {
            'rail': '',
            'rail-docked': "setShared('agent-workbench.services-placement','middle');",
            'drag-from-rail-middle': "this.lift('rail',{agents:360,messages:240},[{x:310,y:60},{x:100,y:330}]);",
            'drag-from-rail-over-rail': "this.lift('rail',{agents:360,messages:240},[{x:310,y:60},{x:300,y:90}]);",
            'drag-from-spot-top': "setShared('agent-workbench.services-placement','middle');this.lift('middle',{agents:250,services:150,messages:200},[{x:100,y:300},{x:100,y:20}]);",
            'drag-from-spot-to-rail': "setShared('agent-workbench.services-placement','bottom');this.lift('bottom',{agents:250,messages:200,services:150},[{x:100,y:500},{x:310,y:60}]);",
            'drag-landing': "this.lift('rail',{agents:360,messages:240},[{x:310,y:60},{x:100,y:330}]);this.servicesLanding={cards:this.blockDrag.frame('middle'),column:this.blockDrag.column,rail:this.railBox,content:this.previewContent};this.blockDrag=null;",
        }.items():
            (target / 'main.js').write_text(RAIL_SOURCE.replace('MODE',body))
            subprocess.run(['herdr-app','check',str(target)],check=True)
            print('Rail native:',name)
        if args.live:
            home = Path(os.environ.get('HERDR_APP_HOME', Path.home() / '.config/herdr-app'))
            live = home / 'mods' / ('agents-motion-' + Path(temp).name)
            (target / 'main.js').write_text(AGENTS_SOURCE.replace('MODE',''))
            args.live.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copytree(target, live)
                subprocess.run(['herdr-app','check',str(live)],check=True)
                subprocess.run(['herdr-app','do','mod.open','--name',live.name],check=True)
                time.sleep(.5)
                for step in ('before','drag','cancel','drag','release','menu'):
                    if step!='before': subprocess.run(['herdr-app','do',live.name+'.'+step],check=True)
                    subprocess.run(['herdr-app','shot',str(args.live/(step+'-moving.png'))],check=True)
                    time.sleep(.65)
                    subprocess.run(['herdr-app','shot',str(args.live/(step+'.png'))],check=True)
            finally:
                subprocess.run(['herdr-app','do','overlay.close','--id',live.name],check=False)
                if live.exists(): shutil.rmtree(live)
        if args.live_services:
            import json
            home = Path(os.environ.get('HERDR_APP_HOME', Path.home() / '.config/herdr-app'))
            live = home / 'mods' / ('services-sort-' + Path(temp).name)
            (target / 'main.js').write_text(SERVICES_SOURCE.replace('MODE',''))
            (target / 'mod.json').write_text('{"place":"none","overlay":{"width":340,"height":620}}')
            args.live_services.mkdir(parents=True, exist_ok=True)
            overlay = None
            try:
                shutil.copytree(target, live)
                subprocess.run(['herdr-app','check',str(live)],check=True)
                result = subprocess.run(['herdr-app','do','mod.open','--name',live.name],check=True,capture_output=True,text=True)
                print(result.stdout)
                opened = json.loads(result.stdout)
                overlay = opened.get('id') or opened.get('overlay')
                if isinstance(overlay, dict): overlay=overlay.get('id')
                # Ask status for the exact overlay ID; names are not overlay IDs.
                if not overlay:
                    status = json.loads(subprocess.run(['herdr-app','status'],check=True,capture_output=True,text=True).stdout)
                    entries = status.get('overlays',[])
                    match = next((o for o in entries if live.name in str(o)),None)
                    overlay = match.get('id') if isinstance(match,dict) else match
                time.sleep(.8)
                for index, step in enumerate(('expand','inner','cancel','inner','release','stop','start','outer','release','collapse')):
                    subprocess.run(['herdr-app','do',live.name+'.'+step],check=True)
                    subprocess.run(['herdr-app','shot',str(args.live_services/f'{index}-{step}-moving.png')],check=True)
                    time.sleep(.65)
                    subprocess.run(['herdr-app','shot',str(args.live_services/f'{index}-{step}.png')],check=True)
                    state=json.loads((home/'shared.json').read_text())
                    proof=state.get('values',state).get('workbench-test-services-sort')
                    (args.live_services/f'{index}-{step}.json').write_text(json.dumps(proof,indent=2))
                    assert proof, 'Fixture did not report state'
                    inner=proof['order'].get('["p","group:shop-1/shop"]')
                    outer=proof['order'].get('["p",null]')
                    if step in ('inner','outer'): assert proof['drag'], 'Drag did not start'
                    if step=='cancel': assert not proof['order'] and proof['drag'] is None
                    if index>=4: assert inner==['shop-1/web','shop-1/api'], 'Server order was lost'
                    if index>=8: assert outer==['service:shop-1/catalog','group:shop-1/shop'], 'Group order was lost'
            finally:
                if overlay:
                    subprocess.run(['herdr-app','do',live.name+'.dismiss'],check=True)
                    time.sleep(.2)
                    shutil.rmtree(live)
                else:
                    print('Could not resolve overlay ID; fixture retained at',live)


if __name__ == '__main__':
    main()
