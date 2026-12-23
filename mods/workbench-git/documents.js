// GENERATED from workbench-files/documents.js; run scripts/sync-workbench-ui.py.
// Retained documents and compare-before-write saving, adapted from
// ReidenXerx/herdr-editor (Apache-2.0). See NOTICE.md.
// Host-independent so save races and recovery can be exercised with real files.
export const MAX_BYTES = 1024 * 1024;
export const isMarkdown = file => /\.(md|markdown)$/i.test(file);
export const documentKey = (file, on) => JSON.stringify([on || null, file]);
// Each selected feature worktree keeps its own open tabs; primary keeps the plain key.
export const sessionKey = context => JSON.stringify([context?.on || null, context?.space || null, context?.cwd || null,
  ...(context?.workspace ? [context.workspace] : [])]);
export const byteLength = text => {
  let bytes = 0;
  for (const ch of text) { const n = ch.codePointAt(0); bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4; }
  return bytes;
};

export class Documents {
  constructor({ read, write, storage, changed = () => {} }) {
    this.read = read; this.write = write; this.storage = storage; this.changed = changed;
    this.docs = new Map();
  }
  draftKey(doc) { return `editor.draft.v1:${doc.id}`; }
  dirty(doc) { return doc.loaded && doc.text !== doc.base; }
  checkpoint(doc) {
    if (!doc.loaded) return;
    try {
      if (this.dirty(doc)) this.storage.setItem(this.draftKey(doc), JSON.stringify({ file: doc.file, on: doc.on, base: doc.base, text: doc.text }));
      else this.storage.removeItem(this.draftKey(doc));
      doc.recoveryError = null;
    } catch (error) { doc.recoveryError = `Draft recovery: ${error.message || error}`; }
  }
  open(file, on = null) {
    const id = documentKey(file, on);
    if (this.docs.has(id)) return this.docs.get(id);
    const doc = { id, file, on: on || null, text: '', base: null, loaded: false, loading: true,
      readonly: Boolean(on), conflict: false, error: null, revision: 0, mode: isMarkdown(file) ? 'split' : 'source' };
    this.docs.set(id, doc);
    return doc;
  }
  async load(doc, snapshot = undefined) {
    if (doc.loaded || doc.loadPromise) return doc.loadPromise;
    doc.loadPromise = (async () => {
      try {
        const disk = snapshot === undefined ? await this.read(doc.file, doc.on) : snapshot;
        if (disk !== null && (disk.includes('\0') || byteLength(disk) > MAX_BYTES)) throw Error('Binary or oversized file — text editing is unavailable (limit: 1 MiB).');
        let draft;
        try { draft = JSON.parse(this.storage.getItem(this.draftKey(doc)) || 'null'); } catch {}
        const valid = draft?.file === doc.file && (draft.on || null) === doc.on && typeof draft.text === 'string' && (typeof draft.base === 'string' || draft.base === null);
        if (disk === null && !valid) throw Error('This file is no longer available.');
        doc.base = disk; doc.text = disk ?? ''; doc.disk = disk;
        if (valid && draft.text !== disk) {
          doc.text = draft.text; doc.base = draft.base;
          doc.conflict = disk !== draft.base;
        }
        doc.loaded = true; doc.error = null; this.checkpoint(doc);
      } catch (error) { doc.error = String(error.message || error); }
      finally { doc.loading = false; doc.loadPromise = null; this.changed(doc); }
    })();
    return doc.loadPromise;
  }
  edit(doc, text) {
    if (!doc.loaded || doc.readonly || doc.fileOperation || doc.disposed || text === doc.text) return;
    doc.text = text; doc.revision++; doc.error = null;
    this.checkpoint(doc); this.changed(doc);
  }
  async save(doc, operation = null) {
    if (doc.disposed || (doc.fileOperation && doc.fileOperation !== operation)) return false;
    if (doc.saving) return doc.saving;
    if (doc.readonly || !this.dirty(doc) || doc.conflict) return false;
    doc.saving = (async () => {
      try {
        // A second edit during a write is saved next, using the just-written base.
        // Captured doc.file/on never follow a changed project or review checkout.
        while (this.dirty(doc) && !doc.conflict) {
          const text = doc.text, expected = doc.base;
          if (byteLength(text) > MAX_BYTES) throw Error('File exceeds the 1 MiB text editor limit. Your draft is retained.');
          await this.write(doc.file, text, expected);
          doc.base = text; doc.disk = text; doc.error = null;
          this.checkpoint(doc);
        }
        return !this.dirty(doc);
      } catch (error) {
        doc.error = `Could not save: ${error.message || error}`;
        try {
          const disk = await this.read(doc.file, doc.on);
          doc.disk = disk;
          if (disk !== doc.base) doc.conflict = true;
        } catch {}
        this.checkpoint(doc);
        return false;
      } finally { doc.saving = null; this.changed(doc); }
    })();
    return doc.saving;
  }
  async follow(doc) {
    if (!doc.loaded || doc.saving || doc.following || doc.fileOperation || doc.disposed) return;
    doc.following = true;
    const base = doc.base, id = doc.id;
    try {
      const disk = await this.read(doc.file, doc.on);
      if (doc.saving || doc.base !== base || doc.id !== id || doc.fileOperation || doc.disposed) return;
      if (disk !== null && (disk.includes('\0') || byteLength(disk) > MAX_BYTES)) throw Error('The file on disk is no longer editable text.');
      doc.disk = disk;
      if (disk === doc.base) {
        if (doc.conflict) { doc.conflict = false; doc.error = null; this.changed(doc); }
        return;
      }
      if (disk === doc.text) {
        doc.base = disk; doc.conflict = false; doc.error = null; this.checkpoint(doc);
      } else if (this.dirty(doc) || disk === null) doc.conflict = true;
      else { doc.base = disk; doc.text = disk; doc.revision++; doc.error = null; }
      this.changed(doc);
    } catch (error) {
      if (doc.id === id && !doc.fileOperation && !doc.disposed) { doc.error = `Could not refresh: ${error.message || error}`; this.changed(doc); }
    }
    finally { doc.following = false; }
  }
  async resolve(doc, choice) {
    if (doc.fileOperation || doc.disposed) return false;
    if (doc.saving) await doc.saving;
    // Explicit choices still use a fresh expected snapshot on the eventual write.
    const disk = await this.read(doc.file, doc.on);
    if (disk !== null && (disk.includes('\0') || byteLength(disk) > MAX_BYTES)) throw Error('The file on disk is not editable text.');
    if (choice === 'reload' && disk === null) throw Error('File was deleted. Restore your version or keep the draft.');
    doc.base = disk; doc.disk = disk; doc.conflict = false; doc.error = null;
    if (choice === 'reload') { doc.text = disk; doc.revision++; }
    this.checkpoint(doc); this.changed(doc);
    return choice === 'reload' || this.save(doc);
  }
  async close(doc) {
    if (doc.loading) return false;
    if (doc.saving) await doc.saving;
    if (this.dirty(doc) && !await this.save(doc)) return false;
    if (doc.conflict && this.dirty(doc)) return false;
    this.docs.delete(doc.id); this.changed(doc);
    return true;
  }
}
