// GENERATED from ui/git-exec.js; run scripts/sync-workbench-ui.py.
import {exec, readTextFile, appHome, checking, shared, setShared} from 'herdr';

const REVISIONS='agent-workbench.git-environment-revisions';
export function reloadGitEnvironment(on=null) {
  const revisions=shared(REVISIONS)||{},key=on||'';
  setShared(REVISIONS,{...revisions,[key]:(Number(revisions[key])||0)+1});
}

// One promise per machine/mod coalesces concurrent requests. Only the socket stays
// in memory; shared state contains revision counters, never authentication data.
export function createGitExecutor({execute,source,revision=()=>0,isChecking=()=>false}) {
  const cache=new Map();
  return async function(command,args,options={}) {
    if(isChecking())throw Error('Git authentication cannot run during a mod check');
    const target={...options},key=target.on||'',version=revision(key);
    let entry=cache.get(key);
    if(!entry||entry.version!==version){
      entry={version,promise:(async()=>{
        const code=await source();
        if(!code)throw Error('Git environment helper is unavailable');
        const r=await execute('python3',['-B','-c',code],{on:target.on,timeout:20000});
        if(r.code)throw Error('Could not load the Git SSH-agent environment');
        const result=JSON.parse(r.stdout);
        if(result.socket!=null&&(typeof result.socket!=='string'||!result.socket.startsWith('/')||result.socket.includes('\0')))
          throw Error('Invalid SSH-agent environment');
        return result;
      })().catch(()=>({socket:null,warning:'Could not load the Git SSH-agent environment; using the inherited environment.'}))};
      cache.set(key,entry);
    }
    const environment=await entry.promise;
    const result=await execute(environment.socket?'env':command,
      environment.socket?[`SSH_AUTH_SOCK=${environment.socket}`,command,...args]:args,target);
    if(result.code&&/Permission denied|authentication failed|agent.*(connect|refused)|sign_and_send_pubkey/i.test(result.stderr||'')){
      if(cache.get(key)===entry)cache.delete(key); // Next user retry resolves again; never replay writes.
      return {...result,stderr:`${result.stderr}\n${environment.warning||'SSH authentication failed. Check your agent/key access, or reload the Git environment and retry.'}`};
    }
    return result;
  };
}

export const gitExec=createGitExecutor({execute:exec,isChecking:checking,
  source:()=>readTextFile(`${appHome()}/mods/workbench-branches/git_environment.py`),
  revision:on=>(shared(REVISIONS)||{})[on]||0});
