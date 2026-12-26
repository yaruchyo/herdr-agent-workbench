// Timeline orders cached user messages newest first in OpenCode 2.2.5 and 2.6.7.
// Commands are scoped to the active view, so check them at dispatch time.
export function supportsNavigation(context) {
  const {keymap, ui, renderer, data} = context;
  const messages = data?.session?.message;
  return [keymap?.commands, keymap?.dispatch, keymap?.mode?.current, ui?.router?.current,
    ui?.dialog?.clear, renderer?.idle, messages?.list, messages?.get].every(fn => typeof fn === 'function');
}

export async function navigateMessage(context, target, valid) {
  if (!supportsNavigation(context)) throw Error('Message jumping is unavailable in this terminal.');
  const checkDialog = () => {
    if (context.keymap.mode.current() === "modal") throw Error("Close the OpenCode dialog, then try again.");
  };
  checkDialog();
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
    if (id.startsWith('session.')) checkDialog();
    if (!context.keymap.commands().some(c => c.id === id)) throw Error(`OpenCode command unavailable: ${id}`);
    if (context.keymap.dispatch(id) === false) throw Error(`OpenCode command unavailable: ${id}`);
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
