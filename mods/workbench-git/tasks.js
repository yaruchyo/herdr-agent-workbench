// GENERATED from ui/tasks.js; run scripts/sync-workbench-ui.py.
// Bounded reads. Callers retain their own errors, result order and stale guards.
export async function mapConcurrent(items, limit, worker) {
  let cursor = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (cursor < items.length) await worker(items[cursor++]);
  }));
}
