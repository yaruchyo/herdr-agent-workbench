import './herdr-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const { searchProject, searchTree } = await import('../mods/workbench-files/main.js');

globalThis.testHerdr = { exec: async (command, args, { cwd }) => {
  try { const { stdout, stderr } = await run(command, args, { cwd }); return { code: 0, stdout, stderr }; }
  catch (error) { return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
} };

async function write(root, file, text = '') {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
}

test('search finds names and contents in collapsed folders of every repository, without ignored files', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'project-search-')));
  try {
    await run('git', ['init', '-q', root]);
    await write(root, '.gitignore', 'dist/\n');
    await write(root, 'src/auth/login.ts', 'export const needle = 1;');
    await write(root, 'dist/login.js', 'needle');
    await run('git', ['init', '-q', path.join(root, 'api')]);
    await write(root, 'api/auth/session.py', 'NEEDLE');
    const context = { cwd: root, on: null, mounts: [] };
    const repositories = [{ root }, { root: path.join(root, 'api') }];
    const search = (query, kinds) => searchProject(context, repositories, query, kinds).then(m => Object.fromEntries(m));

    assert.deepEqual(await search('login', { files: true }), { 'src/auth/login.ts': false });
    assert.deepEqual(await search('auth', { folders: true }), { 'src/auth': true, 'api/auth': true });
    assert.deepEqual(await search('needle', { contents: true }), { 'src/auth/login.ts': false, 'api/auth/session.py': false });
    // Several kinds together combine their matches.
    assert.deepEqual(await search('auth', { files: true, folders: true }), { 'src/auth': true, 'api/auth': true });

    const tree = searchTree(new Map([['src/auth/login.ts', false], ['api/auth', true]]));
    assert.deepEqual(tree.entries.get(''), [{ name: 'api', dir: true }, { name: 'src', dir: true }]);
    assert.deepEqual([...tree.folders].sort(), ['api', 'src', 'src/auth']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('search reads the selected checkout but reports project paths', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'project-search-')));
  try {
    const project = path.join(root, 'project'), checkout = path.join(root, 'feature');
    await run('git', ['init', '-q', project]);
    await run('git', ['init', '-q', checkout]);
    await write(project, 'main-only.txt');
    await write(checkout, 'feature-only.txt');
    const context = { cwd: project, on: null, mounts: [{ logical: project, physical: checkout }] };
    const matches = await searchProject(context, [{ root: project }], 'only', { files: true });
    assert.deepEqual(Object.fromEntries(matches), { 'feature-only.txt': false });
  } finally { await rm(root, { recursive: true, force: true }); }
});
