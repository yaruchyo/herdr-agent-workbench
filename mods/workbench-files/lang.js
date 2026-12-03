// From ReidenXerx/herdr-editor, Apache-2.0 (see NOTICE.md).
const CLOSEST = {
  ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  jsonc: 'json', json5: 'json', toml: 'yaml', svelte: 'html', vue: 'html', astro: 'html',
  scss: 'css', less: 'css', sass: 'css', mdx: 'md', markdown: 'md', zsh: 'sh', fish: 'sh',
  kt: 'java', kts: 'java', gradle: 'groovy',
};
export function language(file) {
  const name = file.split('/').pop(), lower = name.toLowerCase();
  if (lower === 'makefile' || lower === 'gnumakefile') return 'Makefile';
  if (lower === 'dockerfile') return 'sh';
  const ext = lower.includes('.') ? lower.split('.').pop() : '';
  return ext ? CLOSEST[ext] || ext : 'text';
}
