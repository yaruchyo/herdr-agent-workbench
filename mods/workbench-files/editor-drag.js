export const contains = (box, point) => Boolean(box && point.x >= box.x && point.x <= box.x + box.width &&
  point.y >= box.y && point.y <= box.y + box.height);

export function dropEdge(box, point, zoom = 1) {
  if (!contains(box, point)) return null;
  const x = (point.x - box.x) / zoom, y = (point.y - box.y) / zoom;
  const width = box.width / zoom, height = box.height / zoom;
  const options = [];
  if (width >= 320) {
    const band = Math.min(60, width * .22);
    if (x < band) options.push(['left', x / band]);
    if (width - x < band) options.push(['right', (width - x) / band]);
  }
  if (height >= 240) {
    const band = Math.min(60, height * .22);
    if (y < band) options.push(['top', y / band]);
    if (height - y < band) options.push(['bottom', (height - y) / band]);
  }
  return options.sort((a,b) => a[1] - b[1])[0]?.[0] || null;
}

// Calculate using the visible placeholder as well as real tabs: simply removing
// the source before hit-testing would swap as soon as the pointer moved 1 px.
export function insertionIndex(files, widths, file, center, prior, previewWidth, gap = 2) {
  const others = files.filter(path => path !== file);
  const entries = others.map(path => ({ path, width: widths[path] || 120 }));
  if (prior != null) entries.splice(Math.max(0, Math.min(prior, entries.length)), 0, { path: null, width: previewWidth });
  let left = 0;
  const slots = entries.map(entry => { const slot = { ...entry, center: left + entry.width / 2 }; left += entry.width + gap; return slot; });
  if (prior == null) return slots.filter(slot => center > slot.center).length;
  let index = slots.findIndex(slot => slot.path === null);
  while (index + 1 < slots.length && center > slots[index + 1].center) index++;
  while (index > 0 && center < slots[index - 1].center) index--;
  return index;
}

export class FileDrag {
  constructor({file, group = null, context, signature, event, zoom, tree = false}) {
    Object.assign(this, {file, group, context, signature, zoom, tree});
    this.start = {...event.position}; this.pointer = {...event.position};
    this.sourceBounds = {...event.bounds};
    this.width = tree ? 180 : Math.min(260, event.bounds.width / zoom);
    this.grab = { x: tree ? 16 : (event.local_position?.x || 0) / zoom,
      y: tree ? 14 : (event.local_position?.y || 0) / zoom };
    this.active = false; this.target = null;
  }
  update(point) {
    this.pointer = {...point};
    this.active ||= Math.hypot(point.x-this.start.x, point.y-this.start.y) >= 7*this.zoom;
  }
  clicked() { return !this.active && contains(this.sourceBounds, this.pointer); }
}
