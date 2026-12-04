// OpenCode 2.2.5's Timeline orders all cached user messages newest first.
// Drive its public commands so the host owns history loading and scroll anchors.
// Keep this adapter isolated: later OpenCode versions must be verified explicitly.
export const NAVIGATION_VERSION = "2.2.5";

export async function navigateMessage(context, target, valid) {
  if (context.app.version.replace(/^v/, "") !== NAVIGATION_VERSION)
    throw Error(`Message navigation requires OpenCode ${NAVIGATION_VERSION}; history remains available.`);
  if (context.keymap.mode.current() === "modal") throw Error("Close the OpenCode dialog, then try again.");
  const deadline = Date.now() + 18000;
  const check = () => {
    if (Date.now() > deadline) throw Error("Message navigation timed out. Try again.");
    const route = context.ui.router.current();
    if (!valid() || route.type !== "session" || route.sessionID !== target.sessionID)
      throw Error("The selected chat changed. Select the message again.");
  };
  const pause = () => new Promise(resolve => setTimeout(resolve, 35));
  const settle = async () => {
    await pause(); check();
    let timeout;
    try {
      await Promise.race([context.renderer.idle(), new Promise((_,reject) => {
        timeout = setTimeout(() => reject(Error("OpenCode is busy drawing. Try again.")), Math.max(1,deadline-Date.now()));
      })]);
    } finally { clearTimeout(timeout); }
    check();
  };
  const dispatch = id => {
    check();
    if (!context.keymap.commands().some(c => c.id === id)) throw Error(`OpenCode command unavailable: ${id}`);
    context.keymap.dispatch(id);
  };
  check();
  // Let the host finish the terminal's focus/resize frame before setting its
  // message scroll anchor. A resize after the jump clears that anchor.
  await settle();
  // Loading is owned by OpenCode; API history and the rendered cache are distinct.
  if (!context.data.session.message.get(target.sessionID, target.messageID)) {
    dispatch("session.first");
    const until = Date.now() + 15000;
    while (!context.data.session.message.get(target.sessionID, target.messageID)) {
      if (Date.now() > until) throw Error("OpenCode could not load this message. Try again.");
      await settle();
    }
    await settle();
  }
  const users = context.data.session.message.list(target.sessionID).filter(m => m.type === "user").reverse();
  const index = users.findIndex(m => m.id === target.messageID);
  if (index < 0) throw Error("This message is no longer in the conversation.");
  let timeline = false;
  try {
    dispatch("session.timeline");
    timeline = true;
    await settle();
    const current = context.data.session.message.list(target.sessionID).filter(m => m.type === "user").reverse();
    if (current.map(m => m.id).join() !== users.map(m => m.id).join())
      throw Error("The conversation changed during navigation. Try again.");
    // Choose the nearest end, then use ten-item page commands for long histories.
    // Every move invokes the host's exact message-ID jump (also for attachments).
    const fromEnd = index > users.length / 2;
    dispatch(fromEnd ? "dialog.select.end" : "dialog.select.home");
    let distance = fromEnd ? users.length - 1 - index : index;
    while (distance >= 10) {
      dispatch(fromEnd ? "dialog.select.page_up" : "dialog.select.page_down");
      distance -= 10;
    }
    while (distance-- > 0) dispatch(fromEnd ? "dialog.select.prev" : "dialog.select.next");
    await settle();
  } finally {
    if (timeline && context.ui.router.current().sessionID === target.sessionID) context.ui.dialog.clear();
  }
  return {messageID:target.messageID};
}
