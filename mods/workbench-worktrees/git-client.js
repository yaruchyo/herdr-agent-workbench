// GENERATED from workbench-branches/git-client.js; run scripts/sync-workbench-ui.py.
import {readTextFile,appHome} from 'herdr';
import {runPythonHelper} from './python-helper.js';
import {gitExec,reloadGitEnvironment} from './git-exec.js';
export async function gitData(request,on=null){
  if(request.repository){
    const {id,root,name}=request.repository;
    request={...request,repository:{id,root,name}};
  }
  const source=await readTextFile(`${appHome()}/mods/workbench-branches/${request.action==='layout'?'graph_layout.py':'git_data.py'}`);
  const result=await runPythonHelper(['-B','-c',source,JSON.stringify(request)],{on,timeout:90000});
  return result.result;
}
export async function workspaceOperation(request,on=null){
  // Import the helper from its own folder. Remote execution carries both source
  // modules without copying project files or relying on remote Herdr installation.
  const source=await readTextFile(`${appHome()}/mods/workbench-branches/create_workspace.py`);
  const transfer=await readTextFile(`${appHome()}/mods/workbench-branches/transfer_changes.py`);
  const bootstrap='import types,sys\nm=types.ModuleType("transfer_changes")\nsys.modules["transfer_changes"]=m\nexec('+JSON.stringify(transfer)+',m.__dict__)\n'+source;
  const result=await runPythonHelper(['-c',bootstrap,JSON.stringify(request)],{on,timeout:600000},
    ['update','push','delete-remote'].includes(request.action)?gitExec:undefined);
  if(result.results?.some(r=>!r.ok&&/Permission denied|authentication failed|sign_and_send_pubkey/i.test(r.error||'')))reloadGitEnvironment(on);
  return result;
}
