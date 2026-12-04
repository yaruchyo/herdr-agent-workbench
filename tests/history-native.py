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
export default class HistoryFixture extends WorkbenchAgents {
  init(input,cx) {
    super.init({role:'history'},cx);
    const state=this.history.state;
    state.target={address:'fixture',title:'History verification',registration:'fixture.json'};
    state.connection={sessionID:'fixture',title:'History verification',navigation:true};
    state.loaded=true;
    state.rows=historyRows(Array.from({length:125},(_,i)=>({id:'m'+i,created:1700000000000+i*60000,
      text:i===4?'':i===3?'A long message '.repeat(100):'History message '+i,files:i===4?['image.png']:[]})));
    state.selected='m1';
    MODE
  }
}
'''
MODES = {
    'populated': '',
    'empty': 'state.rows=[];',
    'loading': 'state.connection=null;state.loaded=false;state.loading=true;state.rows=[];',
    'disconnected': 'state.error="OpenCode disconnected. Reconnecting…";',
    'unsupported': 'state.connection.navigation=false;',
    'unselected': 'state.target=null;state.rows=[];',
    'older': 'state.cursor="older";',
}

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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', type=Path)
    args = parser.parse_args()
    base = os.environ.get('TMPDIR')
    with tempfile.TemporaryDirectory(prefix='history-native-', dir=base) as temp:
        target = Path(temp) / 'fixture'
        shutil.copytree(ROOT / 'mods/workbench-agents', target / 'agents')
        for file in (target / 'agents').glob('*.js'):
            file.write_text(file.read_text().replace('from "herdr"', 'from "./fixture-herdr.js"'))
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
        }.items():
            (target / 'main.js').write_text(AGENTS_SOURCE.replace('MODE',body))
            subprocess.run(['herdr-app','check',str(target)],check=True)
            print('Agents native:',name)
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


if __name__ == '__main__':
    main()
