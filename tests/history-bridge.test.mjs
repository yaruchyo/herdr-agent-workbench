import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startBridge } from '../integrations/opencode-history/bridge.js';
import { navigateMessage } from '../integrations/opencode-history/navigation.js';

function request(socket, value) {
  return new Promise((resolve,reject)=>{
    let data='';const client=net.createConnection(socket,()=>client.write(JSON.stringify(value)+'\n'));
    client.on('error',reject);client.on('data',chunk=>data+=chunk);client.on('end',()=>resolve(JSON.parse(data)));
  });
}

test('socket routes requests, rejects stale instances and cleans its registration', async () => {
  // Unix socket paths have a short OS limit.
  const directory=await fs.mkdtemp(path.join(os.homedir(),'.hh-test-'));
  const bridge=await startBridge({core:'core',terminal:'t1',directory,describe:()=>({sessionID:'a'}),handle:async r=>({messageID:r.messageID})});
  const registration=path.join(directory,bridge.registration);
  try {
    const meta=JSON.parse(await fs.readFile(registration,'utf8'));
    assert.equal((await request(meta.socket,{method:'describe'})).result.sessionID,'a');
    assert.equal((await request(meta.socket,{method:'navigate',instance:bridge.instance,messageID:'m1'})).result.messageID,'m1');
    assert.equal((await request(meta.socket,{method:'navigate',instance:'old'})).ok,false);
  } finally {await bridge.close();}
  assert.deepEqual(await fs.readdir(directory),[]);
  await fs.rmdir(directory);
});

test('navigation rejects unverified versions and active user dialogs', async () => {
  await assert.rejects(navigateMessage({app:{version:'2.3.0'}},{},()=>true),/requires OpenCode/);
  await assert.rejects(navigateMessage({app:{version:'2.2.5'},keymap:{mode:{current:()=> 'modal'}}},{},()=>true),/Close the OpenCode dialog/);
});

test('Timeline navigation selects duplicate prompts by ID from the nearer end', async () => {
  const rows=Array.from({length:125},(_,i)=>({id:'m'+i,type:'user',text:'duplicate'}));
  for (const id of ['m0','m5','m70','m95','m124']) {
    let selection=0, shown=null, opened=false;
    const commands=['session.timeline','dialog.select.home','dialog.select.end','dialog.select.next','dialog.select.prev','dialog.select.page_up','dialog.select.page_down'];
    const context={app:{version:'2.2.5'},renderer:{idle:async()=>{}},
      data:{session:{message:{get:()=>({}),list:()=>[...rows]}}},
      ui:{router:{current:()=>({type:'session',sessionID:'s'})},dialog:{clear:()=>opened=false}},
      keymap:{mode:{current:()=> 'base'},commands:()=>commands.map(id=>({id})),dispatch:id=>{
        if(id==='session.timeline'){opened=true;return;}
        if(id==='dialog.select.home')selection=0;
        if(id==='dialog.select.end')selection=rows.length-1;
        if(id==='dialog.select.next')selection++;
        if(id==='dialog.select.prev')selection--;
        if(id==='dialog.select.page_up')selection-=10;
        if(id==='dialog.select.page_down')selection+=10;
        shown=[...rows].reverse()[selection].id;
      }},
    };
    await navigateMessage(context,{sessionID:'s',messageID:id},()=>true);
    assert.equal(shown,id);assert.equal(opened,false);
  }
});
