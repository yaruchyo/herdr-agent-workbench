// Context-menu helpers for the existing nested drag layout. Pure session data.
// JetBrains action naming/order: see NOTICE.md.
export const groupsIn = node => !node ? [] : node.files ? [node] : node.children.flatMap(groupsIn);
export const findGroup = (session, id) => groupsIn(session.layout).find(group => group.id === id);
export function closeTargets(group, file, action) {
  if (!group) return [];
  const index = group.files.indexOf(file);
  if (index < 0 && !['all','unpinned'].includes(action)) return [];
  return group.files.filter((name,i) => action === 'one' ? name === file : action === 'all' ? true :
    !(group.pinned || []).includes(name) && (action === 'others' ? name !== file : action === 'left' ? i < index : action === 'right' ? i > index : action === 'unpinned'));
}
export function rememberClosed(session, group, file) {
  const entry = { file, group: group.id, index: group.files.indexOf(file), pinned: (group.pinned || []).includes(file), mode: group.modes?.[file] || session.modes?.[file] };
  session.recent = [...(session.recent || []),entry].slice(-30);
}
export function parentSplit(node, id) {
  if (!node || node.files) return null;
  if (node.children.some(child => child.id === id)) return node;
  return node.children.map(child => parentSplit(child,id)).find(Boolean) || null;
}
export function oppositeGroups(session, id) {
  const parent = parentSplit(session.layout,id);
  return parent ? parent.children.filter(child => child.id !== id).flatMap(groupsIn) : [];
}
const replace = (node,id,value) => node.id === id ? value : node.files ? node : {...node,children:node.children.map(child=>replace(child,id,value))};
export function mergeGroups(session, id, all = false) {
  const target = findGroup(session,id), parent = all ? session.layout : parentSplit(session.layout,id);
  if (!target || !parent || parent.files) return false;
  for (const group of groupsIn(parent)) if (group !== target) {
    for (const file of group.files) {
      if (!target.files.includes(file)) target.files.push(file);
      if ((group.pinned || []).includes(file)) target.pinned = [...new Set([...(target.pinned || []),file])];
      if (!target.modes?.[file] && group.modes?.[file]) (target.modes ||= {})[file] = group.modes[file];
    }
  }
  session.layout = replace(session.layout,parent.id,target); session.activeGroup = id;
  return true;
}
// One undo history per document, including when multiple native views display it.
// Native states retain their own selection/scroll; mirrored changes cannot create
// independent stale undo branches. Text runs within 750ms are one undo step.
export class EditHistory {
  constructor(text) { this.text=text;this.undo=[];this.redo=[];this.last=null; }
  record(text,view,selection,now=Date.now()) {
    if(text===this.text)return;
    if(!this.last||this.last.view!==view||now-this.last.at>750)this.undo.push({text:this.text,selection});
    this.text=text;this.redo=[];this.last={view,at:now};
    let bytes=this.undo.reduce((n,item)=>n+item.text.length*2,0);
    while(this.undo.length>1&&(bytes>8*1024*1024||this.undo.length>100))bytes-=this.undo.shift().text.length*2;
  }
  step(direction,selection) {
    const source=direction==='undo'?this.undo:this.redo,target=direction==='undo'?this.redo:this.undo;
    const item=source.pop();if(!item)return null;
    target.push({text:this.text,selection});this.text=item.text;this.last=null;return item;
  }
  reset(text){this.text=text;this.undo=[];this.redo=[];this.last=null;}
}
