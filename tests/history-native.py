"""Check history descriptions; deferred rows are also exercised by history-view.test.mjs."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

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
    'disconnected': 'state.error="OpenCode disconnected. Retry to reconnect.";',
    'unsupported': 'state.connection.navigation=false;',
    'unselected': 'state.target=null;state.rows=[];',
    'older': 'state.cursor="older";',
}


def main():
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


if __name__ == '__main__':
    main()
