import { Plugin } from "@opencode/plugin/tui";
import { createEffect, createRoot } from "solid-js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startBridge } from "./bridge.js";
import { navigateMessage, supportsNavigation } from "./navigation.js";

export default Plugin.define({
  id:"herdr.workbench.history",
  async setup(context) {
    const terminal = process.env.HC_TERMINAL_ID, core = process.env.HC_TERMINAL_SOCKET;
    if (!terminal || !core) return;
    let sessionID = null, title = "", generation = 0, revision = 0, resetRevision = 0, closed = false, navigating = false;
    const describe = () => ({sessionID, title, generation, revision, resetRevision,
      navigation:supportsNavigation(context),rename:typeof context.client.session?.update === 'function'});
    const selected = () => {
      const route = context.ui.router.current();
      return route.type === "session" ? route.sessionID : null;
    };
    const bridge = await startBridge({core, terminal, describe, async handle(request, signal) {
      const valid = () => !closed && !signal.aborted && request.sessionID === selected() && request.generation === generation;
      if (!valid()) throw Error("The selected chat changed. Refresh history.");
      if (request.method === 'rename') {
        const name = request.title?.trim();
        if (!sessionID || request.instance !== bridge.instance || request.sessionID !== sessionID || request.previous !== title)
          throw Error('The conversation changed. Review its title and try again.');
        if (!name || /[\r\n\0]/.test(name)) throw Error('Enter a single-line conversation name.');
        const result = await context.client.session.update({sessionID, title:name}, {signal});
        if (result?.error) throw Error('OpenCode could not rename the conversation.');
        if (valid() && title === request.previous) { title=name;publishTitle();publish(); }
        return {title:name};
      }
      if (request.method === "messages") {
        const page = await context.client.message.list({sessionID:request.sessionID, type:"user",
          limit:50, ...(request.cursor ? {cursor:request.cursor} : {order:"desc"})}, {signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
        if (!valid()) throw Error("The selected chat changed. Refresh history.");
        return {...describe(), rows:page.data.filter(m => m.type === "user").map(m => ({id:m.id,
          created:m.time.created, text:m.text, files:(m.files || []).map(f => f.filename || f.name || "Attachment")})),
          cursor:page.cursor.next || null};
      }
      if (request.method === "navigate") {
        if (navigating) throw Error("A message jump is already in progress.");
        navigating = true;
        try { return await navigateMessage(context, request, valid); }
        finally { navigating = false; }
      }
      throw Error("Unknown history operation.");
    }});
    // Publish the exact bridge identity through Herdr's live terminal model.
    try { await promisify(execFile)("hc", ["label", terminal, `workbench.history=${bridge.registration}`, 'workbench.history-title='], {timeout:3000}); }
    catch (error) { await bridge.close(); throw error; }
    let labelWrites = Promise.resolve();
    const publishTitle = () => {
      // Serialize title changes so a slow update cannot relabel a newly selected chat.
      labelWrites = labelWrites.then(() => !closed && promisify(execFile)('hc',
        ['label',terminal,`workbench.history-title=${title}`],{timeout:3000})).catch(()=>{});
    };
    const publish = () => { if (!closed) bridge.publish().catch(() => {}); };
    const dispose = createRoot(dispose => {
      createEffect(() => {
        const next = selected();
        const nextTitle = next ? context.data.session.get(next)?.title || "OpenCode" : "";
        if (next === sessionID && nextTitle === title) return;
        if (next !== sessionID) { generation++; revision++; }
        sessionID = next; title = nextTitle; publishTitle(); publish();
      });
      return dispose;
    });
    const stop = context.data.listen(({details}) => {
      if (details.data?.sessionID !== sessionID) return;
      if (["session.inbox.delivered", "session.revert.committed", "session.message.content.updated", "session.deleted"].includes(details.type)) {
        if (details.type !== "session.inbox.delivered") resetRevision++;
        revision++; publish();
      }
    });
    // Event subscriptions are live-only; a reconnect needs an authoritative read.
    const reconnect = context.data.on("server.connected", () => { resetRevision++; revision++; publish(); });
    return async () => { closed = true; stop(); reconnect(); dispose(); await bridge.close(); };
  },
});
