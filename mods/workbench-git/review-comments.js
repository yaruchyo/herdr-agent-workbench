import { agents, knownAgents, shared, hc, run } from 'herdr';
import { reviewPrompt } from './review.js';

// Review persistence and native rendering remain on GitUi.
export const reviewComments = {
  // One comment box at a time. One with unsaved text stays, and so does the one
  // already on this line: the click brings it back into view.
  openDraft(target, cx) {
    const d = this.draft;
    const same = d && (target.id ? d.id === target.id : !d.id && d.path === target.path && d.side === target.side && d.line === target.line);
    if (d && (same || this.commentText.trim())) return this.showDraft(cx);
    this.draft = { ...target };
    this.commentText = target.text ?? "";
    this.commentInput.set_value(this.commentText);
    this.showDraft(cx);
  },

  // Its file unfolds, and the list scrolls just enough to show the whole box.
  showDraft(cx) {
    this.openFiles.set(this.draft.path, true);
    this.rebuild();
    const foot = this.keyIndex.get("d:foot");
    if (foot !== undefined) this.scroll.scroll_to_item(foot);
    this.commentInput.focus();
    cx.notify();
  },

  saveDraft(cx) {
    const text = this.commentText.trim(), d = this.draft;
    if (!d || !text || !this.reviewKey) return;
    const comment = { id: d.id ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, path: d.path, side: d.side, line: d.line, code: d.code, text };
    const list = this.comments;
    this.draft = null;
    this.saveComments(d.id ? list.map((c) => c.id === d.id ? comment : c) : [...list, comment]);
    cx.notify();
  },

  cancelDraft(cx) {
    this.draft = null;
    this.rebuild();
    cx.notify();
  },

  deleteComment(id, cx) {
    if (this.draft?.id === id) this.draft = null;
    this.saveComments(this.comments.filter((c) => c.id !== id));
    cx.notify();
  },

  openSubmit(cx) {
    this.submitting = true; this.sendError = null;
    const on = this.on;
    cx.spawn(async (cx) => {
      try { this.known = (await knownAgents({ on })).filter((a) => a.installed); }
      catch { this.known = []; }
      cx.notify();
    });
    this.noteInput.focus();
    cx.notify();
  },

  closeSubmit(cx) {
    this.submitting = false;
    cx.notify();
  },

  // Where a review can go: the agents running in this space (not one waiting on
  // a question: the review would land in its answer), or a new one in its own tab.
  targets() {
    const project = this.pinned ? (shared("agent-workbench.projects") || []).find(p => p.id === shared("agent-workbench.project")) : null;
    const running = agents().filter((a) => project ? project.tabs.some(t => t.tab === a.tab) : a.space === this.space).map((a) => {
      const tab = /^\d+$/.test(a.tab_name) ? `tab ${a.tab_name}` : a.tab_name, blocked = a.status === "blocked";
      return { key: a.address, address: a.address, label: `${a.program?.name ?? a.app ?? "Agent"} · ${tab}`, program: a.program, status: a.status, enabled: !blocked, hint: blocked ? "needs an answer first" : "" };
    });
    const fresh = this.known.map((a) => ({ key: `new:${a.key}`, run: a.run, label: `New ${a.name}`, program: a, enabled: true, hint: "new tab" }));
    return [...running, ...fresh];
  },

  // Sends the review as one message: pasted into a running agent (`hc send`), or as
  // a new agent tab's first message. Comments clear only once it went out.
  send(target, cx) {
    if (this.sending) return;
    const text = reviewPrompt({ root: this.root, branch: this.branch, note: this.noteInput.value(), comments: this.comments, order: this.order });
    this.sending = true; this.sendError = null;
    cx.spawn(async (cx) => {
      try {
        if (target.address) {
          const r = await hc(["send", target.address, text]);
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc send exited ${r.code}`);
          run("agent.focus", { terminal: target.address });
        } else {
          run("tab.new", { ...(this.space ? { space: this.space } : {}), folder: this.root, argv: target.run, task: text, name: "Review" });
        }
        if (this.comments.length) this.saveComments([]);
        this.submitting = false; this.noteInput.set_value("");
      } catch (e) { this.sendError = `Send failed: ${e?.message ?? e}`; }
      finally { this.sending = false; cx.notify(); }
    });
    cx.notify();
  },
};
