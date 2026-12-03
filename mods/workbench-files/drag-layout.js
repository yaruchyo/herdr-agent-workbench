// Persistent drag layout. Moving a tab keeps its document and native editor.
export const editorGroups = node => !node ? [] : node.files ? [node] : node.children.flatMap(editorGroups);
const nextId = session => `g${++session.groupSequence}`;
const leaf = (session, files = []) => ({ id: nextId(session), files, active: files[0] || null });
export function syncGroups(session) {
  const groups = editorGroups(session.layout);
  const active = groups.find(group => group.id === session.activeGroup) || groups[0];
  session.files = [...new Set(groups.flatMap(group => group.files))];
  session.activeGroup = active?.id || null; session.active = active?.active || null;
  return session;
}
export function prepareSession(session = {}) {
  if (session.layout && session.groupsVersion === 1) return session;
  const files = [...new Set((session.files || []).filter(file => typeof file === 'string'))];
  session.groupSequence = 0; session.layout = leaf(session, files);
  session.layout.active = files.includes(session.active) ? session.active : files[0] || null;
  session.activeGroup = session.layout.id; session.modes ||= {}; session.groupsVersion = 1;
  return syncGroups(session);
}
export function groupFor(session, file, id = session.activeGroup) {
  const groups = editorGroups(session.layout);
  return groups.find(group => group.id === id && group.files.includes(file)) || groups.find(group => group.files.includes(file));
}
export function activeGroup(session) {
  return editorGroups(session.layout).find(group => group.id === session.activeGroup) || editorGroups(session.layout)[0];
}
export function openInGroup(session, file, id = session.activeGroup) {
  let group = groupFor(session, file);
  if (!group) {
    group = editorGroups(session.layout).find(group => group.id === id) || activeGroup(session);
    group.files.push(file); group.active ||= file;
  }
  syncGroups(session); return group;
}
const replace = (node, id, value) => node.id === id ? value : node.files ? node :
  { ...node, children: node.children.map(child => replace(child, id, value)) };
function prune(node) {
  if (node.files) return node.files.length ? node : null;
  const children = node.children.map(prune).filter(Boolean);
  return children.length === 2 ? { ...node, children } : children[0] || null;
}
function remove(group, file) {
  const index = group.files.indexOf(file); if (index < 0) return;
  group.files.splice(index, 1);
  if (group.active === file) group.active = group.files[Math.min(index, group.files.length - 1)] || null;
}
export function closeInGroups(session, file, groupId = session.activeGroup) {
  const source = groupFor(session, file, groupId); if (!source) return;
  remove(source, file); session.layout = prune(session.layout) || leaf(session); syncGroups(session);
}
export function placeFile(session, file, target) {
  const destination = editorGroups(session.layout).find(group => group.id === target.group);
  if (!destination) return false;
  const source = groupFor(session, file, target.source), edge = target.edge;
  if (edge && !['left','right','top','bottom'].includes(edge)) return false;
  if (edge && source === destination && source.files.length === 1 && !target.copy) return false;
  if (!edge && source === destination && target.index === undefined) {
    destination.active = file; session.activeGroup = destination.id; syncGroups(session); return true;
  }
  const pinned = source?.pinned?.includes(file), mode = source?.modes?.[file];
  if (source && !target.copy) { remove(source, file); source.pinned = (source.pinned || []).filter(f => f !== file); }
  let selected = destination;
  if (edge) {
    selected = leaf(session, [file]); const before = edge === 'left' || edge === 'top';
    const split = { id: nextId(session), axis: edge === 'left' || edge === 'right' ? 'row' : 'column',
      children: before ? [selected, destination] : [destination, selected] };
    session.layout = replace(session.layout, destination.id, split);
  } else {
    const index = Math.max(0, Math.min(target.index ?? destination.files.length, destination.files.length));
    if (!destination.files.includes(file)) destination.files.splice(index, 0, file);
    destination.active = file;
  }
  if (pinned) selected.pinned = [...new Set([...(selected.pinned || []), file])];
  if (mode) (selected.modes ||= {})[file] = mode;
  session.layout = prune(session.layout) || selected; session.activeGroup = selected.id; syncGroups(session); return true;
}
export function resizeGroups(node, id, sizes) {
  if (!node || node.files) return;
  if (node.id === id && sizes.length === 2 && sizes.every(size => Number.isFinite(size) && size > 0)) node.sizes = sizes;
  else for (const child of node.children) resizeGroups(child, id, sizes);
}
