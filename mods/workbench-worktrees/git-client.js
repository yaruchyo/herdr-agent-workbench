// GENERATED from workbench-branches/git-client.js; run scripts/sync-workbench-ui.py.
import {exec,readTextFile,appHome} from 'herdr';
export async function gitData(request,on=null){
  const source=await readTextFile(`${appHome()}/mods/workbench-branches/${request.action==='layout'?'graph_layout.py':'git_data.py'}`);
  const r=await exec('python3',['-B','-c',source,JSON.stringify(request)],{on,timeout:90000});
  if(r.code)throw Error(r.stderr||r.stdout);const result=JSON.parse(r.stdout);if(!result.ok)throw Error(result.error);return result.result;
}
export async function workspaceOperation(request,on=null){
  // Import the helper from its own folder. Remote execution carries both source
  // modules without copying project files or relying on remote Herdr installation.
  const source=await readTextFile(`${appHome()}/mods/workbench-branches/create_workspace.py`);
  const transfer=await readTextFile(`${appHome()}/mods/workbench-branches/transfer_changes.py`);
  const bootstrap='import types,sys\nm=types.ModuleType("transfer_changes")\nsys.modules["transfer_changes"]=m\nexec('+JSON.stringify(transfer)+',m.__dict__)\n'+source;
  const r=await exec('python3',['-c',bootstrap,JSON.stringify(request)],{on,timeout:600000});
  if(r.code)throw Error(r.stderr||r.stdout);const result=JSON.parse(r.stdout);if(!result.ok)throw Error(result.error);return result;
}
