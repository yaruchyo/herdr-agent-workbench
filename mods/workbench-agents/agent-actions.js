export const FOLLOW_UP_ICON = "mods/workbench-agents/clock.svg";

// Action definitions and terminal bookmarks; the view owns popup rendering.
export function createAgentActions({readMarkers, writeMarkers, findAgent, closeTerminal}) {
  const markers = () => {
    const value = readMarkers();
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };
  // Boolean entries are bookmarks from the first version; adopt a baseline on
  // their first known status. Persist the phase so reloading cannot lose it.
  const knownStatus = status => ["working", "idle", "done", "blocked", "error"].includes(status);
  const isMarker = value => value === true || typeof value?.waitingForIdle === "boolean";
  const isMarked = address => isMarker(markers()[address]);
  const setMarked = (address, marked) => {
    const agent = findAgent(address);
    if (!agent) return;
    const current = markers();
    if (isMarker(current[address]) === marked) return;
    const next = {...current};
    if (marked) next[address] = knownStatus(agent.status) ? {waitingForIdle:agent.status === "working"} : true;
    else delete next[address];
    writeMarkers(next);
  };

  const close = address => {
    const current = findAgent(address);
    if (current) closeTerminal(current);
  };
  return {
    close,
    isMarked,
    // The always-visible rail supplies live terminal statuses, even when the
    // list is collapsed. Unknown/missing statuses never count as a transition.
    syncStatus(agents) {
      const current = markers();
      let next;
      for (const {address, status} of agents) {
        const marker = current[address];
        if (!isMarker(marker) || !knownStatus(status)) continue;
        if (marker !== true && !marker.waitingForIdle && status === "working") {
          next ||= {...current};
          delete next[address];
        } else if (marker === true || (marker.waitingForIdle && status !== "working")) {
          next ||= {...current};
          next[address] = {waitingForIdle:status === "working"};
        }
      }
      if (next) writeMarkers(next);
    },
    itemsFor({address}, rename) {
      const marked = isMarked(address);
      return [
        {id:"follow-up", label:marked ? "Clear “Continue later”" : "Continue later", icon:FOLLOW_UP_ICON,
          // Capture the intended value; repeated/stale clicks must not invert it.
          run:() => setMarked(address, !marked)},
        ...(rename ? [{id:'rename',label:'Rename',icon:'mods/workbench-git/pencil.svg',run:rename}] : []),
        {id:"delete", label:"Close", run:() => close(address)},
      ];
    },
  };
}
