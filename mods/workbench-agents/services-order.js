// Presentation order only. Keys use registration/service identities, never PIDs
// or checkout paths. Hidden stopped services keep their slots when others move.
export const SERVICES_ORDER = 'agent-workbench.services-order';
export const serviceScope = (project, group = null) => JSON.stringify([project, group]);

export function orderedServices(items, saved = []) {
  const byId = new Map(items.map(item => [item.id, item]));
  return [...new Set([...(Array.isArray(saved) ? saved : []), ...byId.keys()])]
    .filter(id => byId.has(id)).map(id => byId.get(id));
}

export function mergeServiceOrder(saved, visible, reordered) {
  const moving = new Set(visible);
  if (moving.size !== reordered.length || new Set(reordered).size !== moving.size ||
      reordered.some(id => !moving.has(id))) return null;
  const full = [...new Set([...(Array.isArray(saved) ? saved : []), ...visible])];
  let index = 0;
  return full.map(id => moving.has(id) ? reordered[index++] : id);
}

export function orderedServiceProjects(projects, saved = {}) {
  return projects.map(project => {
    const blocks = project.blocks.map(block => ({...block, members: block.group
      ? orderedServices(block.members.map(row => ({id:row.key, row})), saved[serviceScope(project.id, block.id)]).map(item => item.row)
      : block.members}));
    return {...project, blocks:[...orderedServices(blocks.filter(b => b.id !== 'detected'), saved[serviceScope(project.id)]),
      ...blocks.filter(b => b.id === 'detected')]};
  });
}
