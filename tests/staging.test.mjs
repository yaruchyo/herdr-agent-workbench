import test from 'node:test';
import assert from 'node:assert/strict';
import { StagingQueue } from '../mods/workbench-git/staging.js';

test('a later click wins over an in-flight staging batch and verification', () => {
  const queue = new StagingQueue('/checkout', 'remote', [{path:'a', staged:'none'}]);
  queue.request(['a'], true);
  const first = queue.nextBatch();
  queue.request(['a'], false);
  queue.complete(first);
  assert.equal(queue.state('a'), 'none');
  const version = queue.version;
  queue.request(['a'], true);
  queue.verify([{path:'a', staged:'none'}], version);
  assert.equal(queue.state('a'), 'all');
  assert.equal(queue.targets.size, 1);
  const latest = queue.nextBatch();
  queue.complete(latest);
  queue.verify([{path:'a', staged:'all'}], queue.version);
  assert.equal(queue.targets.size, 0);
  assert.equal(queue.root, '/checkout');
  assert.equal(queue.on, 'remote');
});

test('partial staging, mixed intents and large batches retain every requested file', () => {
  const files = Array.from({length:450}, (_, i) => ({path:`file-${i}`, staged:'none'}));
  files.push({path:'partial', staged:'some'});
  const queue = new StagingQueue('/checkout', null, files);
  queue.request(files.map(f => f.path), true);
  queue.request(['partial'], false);
  const batches = [];
  for (;;) {
    const batch = queue.nextBatch();
    if (!batch.length) break;
    assert.ok(batch.length <= 200);
    assert.ok(batch.every(item => item.add === batch[0].add));
    batches.push(batch);
    queue.complete(batch);
  }
  assert.equal(batches.flat().length, 451);
  queue.paint(files);
  assert.equal(files.at(-1).staged, 'none');
  assert.ok(files.slice(0, -1).every(f => f.staged === 'all'));
});
