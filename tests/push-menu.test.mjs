import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {BranchMenu}=await import('../mods/workbench-git/branch-menu.js');
import {pushTarget} from '../mods/workbench-git/branches.js';

function context(){const tasks=[];const cx={notify(){},spawn(fn){const p=fn(cx);tasks.push(p);return p;}};return {cx,finish:async()=>{for(let i=0;i<tasks.length;i++)await tasks[i];}};}
function menu(){
  const location={root:'/repo',on:null,workspace:'w'};
  return Object.assign(Object.create(BranchMenu.prototype),{host:{root:'/repo',on:null,busy:false},validTarget:t=>t===location,
    field:{value:()=>''},dialog:{kind:'push',location,ref:{name:'feature'},target:{remote:'origin',branch:'feature'},
      remotes:['origin','mirror'],remoteRefs:[{name:'origin/feature'},{name:'mirror/feature'}],info:{},collapsed:new Set()},pickCommit(){}});
}

test('remote selection accepts configured names only and does not prefer a shorter remote prefix',()=>{
  assert.deepEqual(pushTarget({name:'x',upstream:'team/work/x'},['team','team/work']),{remote:'team/work',branch:'x'});
  assert.deepEqual(pushTarget({name:'x'},['origin','mirror'],'mirror'),{remote:'mirror',branch:'x'});
  assert.equal(pushTarget({name:'x'},['origin'],'https://unconfigured'),null);
});

test('changing remote recalculates preview and ignores the prior async preview',async()=>{
  const m=menu(),{cx,finish}=context(),pending=[];
  m.read=(args,target)=>new Promise(resolve=>pending.push({args,target,resolve}));
  m.loadPush(cx);const first=pending.splice(0);
  m.selectPushRemote('mirror',cx);const second=pending.splice(0);
  const answer=(calls,n)=>calls.forEach(({args,resolve})=>resolve({code:0,stdout:args[0]==='log'?`${n}\0commit-${n}`:args[0]==='rev-list'?String(n):'head'}));
  answer(second,2);await new Promise(setImmediate);answer(first,1);await finish();
  assert.equal(m.dialog.total,2);assert.equal(m.dialog.target.remote,'mirror');assert.equal(m.dialog.commits[0].subject,'commit-2');
  m.selectPushRemote('https://evil.invalid',cx);assert.equal(m.dialog.target.remote,'mirror');
});

test('Push uses the confirmed remote and refuses a changed source branch',async()=>{
  for(const changed of [false,true]){
    const m=menu(),{cx,finish}=context(),d=m.dialog,calls=[];
    Object.assign(d,{target:{remote:'mirror',branch:'feature'},commits:[],total:1,tracked:true,head:'expected'});
    m.read=async args=>({code:0,stdout:args[0]==='remote'?'origin\nmirror\n':changed?'changed':'expected'});
    m.git=async args=>calls.push(args);
    let failure;
    m.perform=(_label,work,_cx,_after,target)=>{assert.equal(target,d.location);cx.spawn(async()=>{try{await work();}catch(e){failure=e;}});};
    m.confirm(cx);await finish();
    if(changed){assert.match(failure.message,/Branch changed/);assert.equal(calls.length,0);}
    else assert.deepEqual(calls,[['push','-u','--','mirror','refs/heads/feature:refs/heads/feature']]);
  }
});
