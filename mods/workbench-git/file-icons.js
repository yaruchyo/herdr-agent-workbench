// GENERATED from ui/file-icons.js; run scripts/sync-workbench-ui.py.
import {image} from 'gpui-kit';

const types = {
  python:'py pyi pyw pyx pxd', jupyter:'ipynb', markdown:'md markdown mdx', rst:'rst',
  javaScript:'js mjs cjs', typeScript:'ts mts cts', jsx:'jsx', tsx:'tsx', vue:'vue',
  html:'html htm xhtml', css:'css scss sass less', json:'json jsonc json5 jsonl',
  yaml:'yaml yml', toml:'toml', xml:'xml xsd plist', csv:'csv tsv', sql:'sql',
  shell:'sh bash zsh fish ksh', config:'ini conf cfg env', properties:'properties',
  text:'txt text log', image:'png jpg jpeg gif svg webp bmp ico tif tiff avif heic',
  archive:'zip gz tgz tar bz2 xz rar 7z jar whl', font:'ttf otf woff woff2',
  binaryData:'bin dat pyc so dll dylib exe', patch:'patch diff', sourceMap:'map',
  java:'java', gradle:'gradle', graphql:'gql graphql', terraform:'tf tfvars',
  c:'c', cpp:'cc cpp cxx', h:'h hpp hh hxx', Csharp:'cs', swiftLang:'swift',
  docker:'dockerfile', http:'http rest',
};
const extensions = new Map(Object.entries(types).flatMap(([icon,list]) =>
  list.split(' ').map(ext => [ext,icon])));
const names = new Map([
  ['.gitignore','gitignore'],['.editorconfig','editorConfig'],['.bashrc','shell'],
  ['.zshrc','shell'],['.profile','shell'],['pipfile','toml'],['.npmrc','config'],
]);
const sharedColors = new Set(['gitignore','http','vue','pdf']);

export function fileType(path) {
  const name=path.split(/[\\/]/).pop().toLowerCase();
  // A PDF suffix wins over special basenames such as Dockerfile and .env.
  // Ignore invisible trailing characters for display, never for filesystem paths.
  if(/\.pdf[\s\u200b\u200e\u200f]*$/.test(name))return 'pdf';
  if(names.has(name))return names.get(name);
  if(/^\.env(?:\.|$)/.test(name))return 'config';
  if(/^dockerfile(?:\.|$)/.test(name))return 'docker';
  if(/^(docker-)?compose(?:\..+)?\.ya?ml$/.test(name))return 'dockerCompose';
  if(/^requirements(?:[-.].+)?\.txt$/.test(name))return 'requirements';
  if(name.endsWith('.schema.json'))return 'jsonSchema';
  const dot=name.lastIndexOf('.');
  return dot<0 ? 'unknown' : extensions.get(name.slice(dot+1)) || 'unknown';
}

// Herdr exposes color tokens, not the system appearance. A custom theme can
// be dark even when macOS is light.
function isDark(color) {
  const rgb=parseInt(color?.slice(1,7),16);
  return 0.299*(rgb>>16)+0.587*((rgb>>8)&255)+0.114*(rgb&255)<128;
}

// Native image preserves the SVG palette; svg() would tint it as a mask.
export function fileIcon(path,t,size=16) {
  const type=fileType(path), dark=isDark(t.background) && !sharedColors.has(type);
  return image(`mods/workbench-files/file-types/${type}${dark?'_dark':''}.svg`).w(size).h(size).flex_none();
}
