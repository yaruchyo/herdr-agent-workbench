import test from 'node:test';
import assert from 'node:assert/strict';
import { Documents, sessionKey } from '../mods/workbench-files/documents.js';

function fixture() {
  const disk = new Map([['/main/a','base'], ['/feature/a','feature']]);
  const drafts = new Map(), writes = [];
  const dependencies = {
    storage: {getItem:k=>drafts.get(k), setItem:(k,v)=>drafts.set(k,v), removeItem:k=>drafts.delete(k)},
    read:async file=>disk.get(file) ?? null,
    write:async (file,text,expected)=>{
      if (disk.get(file) !== expected) throw Error('changed on disk');
      writes.push({file,text,expected}); disk.set(file,text);
    },
  };
  return {disk,drafts,writes,dependencies,documents:new Documents(dependencies)};
}
async function open(f, file='/main/a', on=null) {
  const doc=f.documents.open(file,on); await f.documents.load(doc); return doc;
}

test('edits during a save are serialized without retargeting another checkout', async () => {
  const f=fixture(), doc=await open(f), other=await open(f,'/feature/a');
  let release, started;
  const gate=new Promise(resolve=>{release=resolve;}), ready=new Promise(resolve=>{started=resolve;});
  let count=0;
  f.documents.write=async (...args)=>{if(++count===1){started();await gate;}return f.dependencies.write(...args);};
  f.documents.edit(doc,'first'); const pending=f.documents.save(doc); await ready;
  f.documents.edit(doc,'latest'); const concurrent=f.documents.save(doc); release();
  await Promise.all([pending,concurrent]);
  assert.deepEqual(f.writes.map(w=>[w.text,w.expected]),[['first','base'],['latest','first']]);
  assert.equal(f.disk.get(other.file),'feature'); assert.equal(f.drafts.size,0);
  assert.notEqual(sessionKey({cwd:'/main'}),sessionKey({cwd:'/feature'}));
});

test('external edits preserve dirty buffers and recovery until explicitly resolved', async () => {
  const f=fixture(), doc=await open(f);
  f.documents.edit(doc,'mine'); f.disk.set(doc.file,'external');
  assert.equal(await f.documents.save(doc),false);
  assert.equal(await f.documents.close(doc),false);
  assert.equal(doc.conflict,true); assert.equal(doc.text,'mine');
  const restarted=new Documents(f.dependencies), recovered=restarted.open(doc.file);
  await restarted.load(recovered);
  assert.equal(recovered.text,'mine'); assert.equal(recovered.conflict,true);
  await restarted.resolve(recovered,'keep');
  assert.equal(f.disk.get(doc.file),'mine'); assert.equal(f.drafts.size,0);
});

test('clean external edits reload; failed saves keep the document open', async () => {
  const f=fixture(), doc=await open(f);
  f.disk.set(doc.file,'external'); await f.documents.follow(doc);
  assert.equal(doc.text,'external');
  f.documents.edit(doc,'mine'); f.documents.write=async()=>{throw Error('disk full');};
  assert.equal(await f.documents.close(doc),false);
  assert.ok(f.documents.docs.has(doc.id)); assert.ok(f.drafts.size);
  f.documents.write=f.dependencies.write;
  assert.equal(await f.documents.close(doc),true); assert.equal(f.disk.get(doc.file),'mine');
});

test('remote documents and binary files never become writable', async () => {
  const f=fixture(), remote=await open(f,'/main/a','server');
  f.documents.edit(remote,'changed'); assert.equal(remote.text,'base');
  assert.equal(await f.documents.save(remote),false);
  f.disk.set('/binary','a\0b'); const binary=await open(f,'/binary');
  assert.equal(binary.loaded,false); assert.equal(f.writes.length,0);
});
