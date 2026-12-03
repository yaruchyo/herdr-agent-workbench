// Local-image path resolution and header dimensions adapted from
// mbutcher/herdr-markdown-editor / jankeesvw/herdr-issues (MIT, see LICENSE-MIT.txt).
import * as fs from 'fs/promises';
import { appHome, exec, home } from 'herdr';

// Keep whole Markdown runs (including tables, lists and code fences) in TextView.
// Only standalone local images require a native image element in this Herdr build.
export function markdownParts(text, file) {
  const out = []; let plain = [], fence = null;
  const flush = () => { if (plain.length) { out.push({ text: plain.join('\n') }); plain = []; } };
  for (const line of text.split('\n')) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      plain.push(line); continue;
    }
    const match = !fence && /^\s{0,3}!\[([^\]]*)\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)\s*$/.exec(line);
    const raw = match && (match[2] || match[3]);
    if (!raw || /^https?:\/\//i.test(raw) || (/^[a-z][\w+.-]*:/i.test(raw) && !raw.startsWith('file://'))) { plain.push(line); continue; }
    let path; try { path = decodeURIComponent(raw.replace(/^file:\/\//, '').split(/[?#]/)[0]); } catch { plain.push(line); continue; }
    if (path.startsWith('~/')) path = home() + path.slice(1);
    else if (!path.startsWith('/')) path = file.slice(0, file.lastIndexOf('/') + 1) + path;
    const normalized = [];
    for (const part of path.split('/')) { if (part === '..') normalized.pop(); else if (part && part !== '.') normalized.push(part); }
    flush(); out.push({ image: '/' + normalized.join('/'), alt: match[1] });
  }
  flush(); return out;
}

function dimensions(b) {
  const u16 = i => (b[i] << 8) | b[i+1], u32 = i => ((b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3]) >>> 0;
  const ascii = (a,z) => String.fromCharCode(...b.slice(a,z));
  if (b[0] === 0x89 && ascii(1,4) === 'PNG') return {width:u32(16),height:u32(20)};
  if (ascii(0,4) === 'GIF8') return {width:b[6]|(b[7]<<8),height:b[8]|(b[9]<<8)};
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i=2;i+9<b.length;) {
      if(b[i]!==0xff||b[i+1]===0xff){i++;continue;}
      const marker=b[i+1]; if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return {width:u16(i+7),height:u16(i+5)};
      const n=u16(i+2);if(n<2)break;i+=2+n;
    }
  }
  const text=ascii(0,Math.min(b.length,2000));
  if(/<svg\b/.test(text)) {
    const w=/<svg[^>]*\bwidth="([\d.]+)/.exec(text)?.[1],h=/<svg[^>]*\bheight="([\d.]+)/.exec(text)?.[1];
    if(w&&h)return {width:+w,height:+h};
    const box=/<svg[^>]*\bviewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text);
    if(box)return {width:+box[1],height:+box[2]};
  }
  return null;
}
export async function localImage(path) {
  const ext=/\.(png|jpe?g|gif|svg)$/i.exec(path)?.[1];
  if(!ext)throw Error('Unsupported image format');
  const result=await exec('sh',['-c','test -f "$1" && cksum < "$1"','image',path]);
  if(result.code!==0)throw Error('Image not found');
  const [crc,bytes]=result.stdout.trim().split(/\s+/);
  if(Number(bytes)>20*1024*1024)throw Error('Image exceeds 20 MiB');
  const relative=`data/workbench-editor/images/${crc}-${bytes}.${ext.toLowerCase()}`,target=`${appHome()}/${relative}`;
  await fs.mkdir(`${appHome()}/data/workbench-editor/images`,{recursive:true});
  // Keyed by content checksum so replacing the original invalidates native caching.
  if(!await fs.exists(target))await fs.writeFile(target,await fs.readFile(path));
  const size=dimensions(await fs.readFile(target));
  if(!size?.width||!size?.height)throw Error('Cannot decode image dimensions');
  return {path:relative,...size};
}
