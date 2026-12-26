import { historyIdentity, mergeHistory } from "./history-model.js";

// Controller owns async admission and stale-result rejection, not host rendering.
export function createHistory({request}) {
  const state = {target:null, connection:null, rows:[], cursor:null, loading:false,
    error:null, selected:null, navigating:false, epoch:0, loaded:false, stale:false};
  let ticket = 0;
  const reset = target => {
    ticket++; state.epoch++; state.target = target; state.connection = null;
    state.rows = []; state.cursor = null; state.error = null; state.selected = null;
    state.loading = false; state.loaded = false; state.navigating = false; state.stale = false;
  };
  const select = target => {
    if (state.target?.address === target?.address && state.target?.registration === target?.registration) {
      state.target = target; return false;
    }
    reset(target); return true;
  };
  const refresh = async (older = false) => {
    if (!state.target?.registration || state.target.machine || state.loading) return false;
    const token = ++ticket, target = state.target;
    const current = () => token === ticket;
    state.loading = true; state.error = null;
    try {
      const connection = await request(target, {method:"describe"});
      if (!current()) return false;
      const changed = historyIdentity(connection) !== historyIdentity(state.connection);
      if (changed) {
        state.epoch++; state.rows = []; state.cursor = null; state.selected = null; state.loaded = false;
      }
      const unchanged = !changed && !older && state.loaded && !state.stale && state.connection.revision === connection.revision;
      const revised = !changed && state.connection?.resetRevision !== connection.resetRevision;
      state.connection = connection;
      if (unchanged) return false;
      if (!connection.sessionID) { state.rows = []; state.cursor = null; state.loaded = true; return true; }
      const cursor = older && !changed && !revised ? state.cursor : null;
      const page = await request(target, {method:"messages", instance:connection.instance,
        sessionID:connection.sessionID, generation:connection.generation, ...(cursor ? {cursor} : {})});
      if (!current()) return false;
      if (historyIdentity({...connection,...page}) !== historyIdentity(connection)) return false;
      // A revised transcript can remove messages (undo/revert); reload its page.
      const known = new Set(state.rows.map(row => row.id));
      const overlap = page.rows.some(row => known.has(row.id));
      const gap = !older && state.loaded && state.rows.length && page.rows.length && !overlap;
      const retain = !changed && !revised && !gap && state.loaded && !older;
      state.rows = mergeHistory(revised || gap ? [] : state.rows, page.rows);
      if (!retain) state.cursor = page.cursor;
      state.loaded = true; state.stale = false;
      return true;
    } catch (error) {
      if (current()) { state.error = String(error.message || error); state.stale = true; }
      return false;
    } finally { if (current()) state.loading = false; }
  };
  const navigate = async (id, activate) => {
    if (!state.connection?.navigation || state.navigating || !state.rows.some(row => row.id === id)) return;
    const epoch = state.epoch, target = state.target, connection = state.connection;
    state.navigating = true; state.error = null;
    try {
      const described = await request(target, {method:"describe"});
      if (state.epoch !== epoch || historyIdentity(described) !== historyIdentity(connection))
        throw Error("The selected chat changed. Updating history…");
      if (described.resetRevision !== connection.resetRevision)
        throw Error("The conversation changed. Updating history…");
      if (await activate(target) === false) return;
      // Activation can reveal/resize a terminal asynchronously. A click on another
      // chat while that is happening must cancel this request before dispatch.
      if (state.epoch !== epoch || historyIdentity(state.connection) !== historyIdentity(connection)) return;
      await request(target, {method:"navigate", instance:connection.instance, sessionID:connection.sessionID,
        generation:connection.generation, messageID:id});
      if (state.epoch === epoch) state.selected = id;
    } catch (error) { if (state.epoch === epoch) { state.error = String(error.message || error); state.stale = true; } }
    finally { if (state.epoch === epoch) state.navigating = false; }
  };
  // A context-menu rename needs the clicked terminal's identity, not its transcript.
  const prepareRename = async target => {
    reset(target);
    const token=ticket;
    const connection=await request(target,{method:'describe'});
    if(token!==ticket)return false;
    if(!connection.sessionID || !connection.rename)throw Error('This chat does not support renaming.');
    state.connection=connection;
    return true;
  };
  const rename = async (epoch, previous, value) => {
    const title=value.trim(), connection=state.connection;
    if (state.epoch!==epoch || !connection?.sessionID || !connection.rename) return;
    if (!title || /[\r\n\0]/.test(title)) throw Error('Enter a single-line conversation name.');
    if (connection.title!==previous) throw Error('The conversation title changed. Cancel and try again.');
    if (title===previous) return;
    const result=await request(state.target,{method:'rename',instance:connection.instance,
      sessionID:connection.sessionID,generation:connection.generation,previous,title});
    if (state.epoch===epoch && state.connection.title===previous) state.connection.title=result.title;
  };
  return {state, select, refresh, navigate, prepareRename, rename, close:() => reset(null)};
}
