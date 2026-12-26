"""Exercise the real helper protocol using only disposable repositories and HOME."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import importlib.util
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class GitHelpers(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='workbench-test-')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name).resolve()
        self.home = self.folder / 'home'
        self.home.mkdir()
        self.env = {**os.environ, 'HOME': str(self.home), 'GIT_CONFIG_NOSYSTEM': '1',
                    'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_TERMINAL_PROMPT': '0'}
        self.repo = self.folder / 'project'
        self.repo.mkdir()
        self.git('init', '-b', 'main')
        self.git('config', 'user.name', 'Workbench Test')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'commit.gpgsign', 'false')
        (self.repo / 'file.txt').write_text('base\n')
        self.git('add', '.')
        self.git('commit', '-m', 'baseline')
        self.identity = {'id': str(self.repo / '.git'), 'root': str(self.repo), 'name': 'project'}

    def git(self, *args, cwd=None):
        return subprocess.check_output(['git', *args], cwd=cwd or self.repo,
                                       env=self.env, stderr=subprocess.PIPE, text=True).strip()

    def helper(self, mod, name, request):
        result = subprocess.run(['python3', '-B', str(ROOT / 'mods' / mod / name), json.dumps(request)],
                                cwd=self.repo, env=self.env, text=True, capture_output=True, check=True)
        return json.loads(result.stdout)

    def branch(self, action, name, **options):
        return self.helper('workbench-branches', 'create_workspace.py',
                           {'action': action, 'name': name, 'repositories': [self.identity], **options})

    def test_checked_rollback_protects_unstaged_edits(self):
        file = self.repo / 'file.txt'
        file.write_text('staged\n')
        self.git('add', 'file.txt')
        request = {'action': 'prepare', 'checked': True, 'paths': ['file.txt']}
        prepared = self.helper('workbench-git', 'change_ops.py', request)
        self.assertTrue(prepared['ok'], prepared)
        file.write_text('unstaged\n')
        self.assertFalse(self.helper('workbench-git', 'change_ops.py', request)['ok'])
        rollback = {'action': 'rollback', 'files': prepared['files']}
        self.assertFalse(self.helper('workbench-git', 'change_ops.py', rollback)['ok'])
        self.assertEqual(file.read_text(), 'unstaged\n')
        self.git('add', 'file.txt')
        rollback['files'] = self.helper('workbench-git', 'change_ops.py', request)['files']
        self.assertTrue(self.helper('workbench-git', 'change_ops.py', rollback)['ok'])
        self.assertEqual(file.read_text(), 'base\n')
        self.assertEqual(self.git('status', '--porcelain'), '')

    def test_scan_and_create_keep_existing_working_files(self):
        (self.repo / 'file.txt').write_text('unfinished\n')
        scan = self.helper('workbench-branches', 'git_data.py', {'action': 'scan', 'repository': self.identity})
        self.assertTrue(scan['ok'])
        self.assertEqual(scan['result']['worktrees'][0]['dirty'], 1)
        created = self.branch('create', 'feature/new', root=str(self.repo))
        self.assertTrue(created['ok'])
        self.assertFalse(created['workspace']['errors'])
        checkout = Path(created['workspace']['members'][0]['cwd'])
        self.assertEqual((checkout / 'file.txt').read_text(), 'base\n')
        self.assertEqual((self.repo / 'file.txt').read_text(), 'unfinished\n')
        self.assertEqual(self.git('branch', '--show-current'), 'main')

    def test_history_revision_set_uses_stdin_without_changing_results(self):
        spec = importlib.util.spec_from_file_location('git_data', ROOT/'mods/workbench-branches/git_data.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        head = self.git('rev-parse', 'HEAD')
        self.git('branch', 'alias')
        original = module.git
        calls = []
        def observe(root, *args, **kwargs):
            if args[0] == 'log':
                calls.append((args, kwargs))
            return original(root, *args, **kwargs)
        with patch.object(module, 'git', observe):
            result = module.scan(self.identity)
        self.assertEqual([c['hash'] for c in result['commits']], [head])
        args, options = calls[0]
        self.assertIn('--stdin', args)
        self.assertNotIn(head, args)
        self.assertEqual(options['data'], (head+'\n').encode())

    def test_rename_preserves_exact_checkout_and_dirty_contents(self):
        tree = self.folder / 'linked'
        self.git('worktree', 'add', '-b', 'feature', str(tree))
        (tree / 'file.txt').write_text('staged\n'); self.git('add', '.', cwd=tree)
        (tree / 'file.txt').write_text('working\n')
        result = self.branch('rename', 'feature', newName='renamed')
        self.assertTrue(result['results'][0]['ok'])
        self.assertEqual(self.git('show', ':file.txt', cwd=tree), 'staged')
        self.assertEqual((tree / 'file.txt').read_text(), 'working\n')
        self.assertEqual(self.git('branch', '--show-current', cwd=tree), 'renamed')

    def test_delete_refuses_checked_out_unmerged_and_stale_branches(self):
        self.assertIn('checked out', self.branch('delete', 'main')['error'])
        self.git('switch', '-c', 'unmerged')
        (self.repo / 'unique').write_text('unique')
        self.git('add', '.'); self.git('commit', '-m', 'unique'); self.git('switch', 'main')
        self.assertIn('not fully merged', self.branch('delete', 'unmerged')['error'])
        result = self.helper('workbench-branches', 'create_workspace.py', {'action': 'delete', 'name': 'unmerged',
                             'repositories': [{**self.identity, 'expected': '0' * 40}]})
        self.assertIn('changed', result['error'])
        self.assertTrue(self.git('rev-parse', 'unmerged'))

    def remote_fixture(self, remote='origin'):
        server = self.folder / remote.replace('/', '-')
        server.mkdir()
        self.git('init', '--bare', cwd=server)
        self.git('remote', 'add', remote, str(server))
        self.git('push', remote, 'HEAD:refs/heads/feature/topic')
        return server

    def remote_delete_request(self, name='origin/feature/topic'):
        plan = self.branch('delete-remote-plan', name, kind='remote')
        self.assertTrue(plan['ok'], plan)
        targets = {t['repository']: {k: t[k] for k in ('remote', 'branch', 'urls')} for t in plan['destinations']}
        return {'kind': 'remote', 'targets': targets}

    def test_remote_delete_removes_only_confirmed_branch_preserving_local_work(self):
        server = self.remote_fixture('team/origin')
        other = self.remote_fixture('mirror')
        self.git('tag', 'feature/topic')
        self.git('push', 'team/origin', 'refs/tags/feature/topic')
        tree = self.folder / 'feature-checkout'
        self.git('worktree', 'add', '-b', 'feature/topic', str(tree))
        (tree/'file.txt').write_text('staged')
        self.git('add', '.', cwd=tree)
        (tree/'file.txt').write_text('unstaged')
        head = self.git('rev-parse', 'HEAD')
        result = self.branch('delete-remote', 'team/origin/feature/topic', **self.remote_delete_request('team/origin/feature/topic'))
        self.assertTrue(result['results'][0]['ok'], result)
        self.assertEqual(self.git('for-each-ref', 'refs/heads/feature/topic', cwd=server), '')
        self.assertTrue(self.git('rev-parse', 'refs/tags/feature/topic', cwd=server))
        self.assertTrue(self.git('rev-parse', 'refs/heads/feature/topic', cwd=other))
        self.assertEqual(self.git('rev-parse', 'refs/heads/feature/topic'), head)
        self.assertEqual(self.git('rev-parse', 'HEAD'), head)
        self.assertEqual(self.git('show', ':file.txt', cwd=tree), 'staged')
        self.assertEqual((tree/'file.txt').read_text(), 'unstaged')

    def test_remote_delete_refuses_changed_server_tip_or_destination(self):
        server = self.remote_fixture()
        request = self.remote_delete_request()
        old = self.git('rev-parse', 'refs/remotes/origin/feature/topic')
        (self.repo/'new.txt').write_text('new commit')
        self.git('add', '.'); self.git('commit', '-m', 'server advanced')
        new = self.git('rev-parse', 'HEAD')
        # Publishing objects directly avoids refreshing this checkout's tracking ref.
        self.git('push', str(server), 'HEAD:refs/heads/feature/topic')
        self.assertEqual(self.git('rev-parse', 'refs/remotes/origin/feature/topic'), old)
        refused = self.branch('delete-remote', 'origin/feature/topic', **request)
        self.assertFalse(refused['results'][0]['ok'], refused)
        self.assertEqual(self.git('rev-parse', 'refs/heads/feature/topic', cwd=server), new)
        other = self.remote_fixture('mirror')
        self.git('remote', 'set-url', '--push', 'origin', str(other))
        refused = self.branch('delete-remote', 'origin/feature/topic', **request)
        self.assertIn('destination changed', refused['error'])
        self.assertTrue(self.git('rev-parse', 'refs/heads/feature/topic', cwd=other))

    def test_remote_delete_requires_remote_kind_confirmation_and_current_snapshot(self):
        server = self.remote_fixture()
        self.assertIn('Select a remote branch', self.branch('delete-remote', 'main')['error'])
        self.assertIn('destination changed', self.branch('delete-remote', 'origin/feature/topic', kind='remote')['error'])
        request = self.remote_delete_request()
        result = self.helper('workbench-branches', 'create_workspace.py', {
            'action': 'delete-remote', 'name': 'origin/feature/topic', **request,
            'repositories': [{**self.identity, 'expected': '0'*40}]})
        self.assertIn('changed', result['error'])
        self.assertTrue(self.git('rev-parse', 'refs/heads/feature/topic', cwd=server))
        self.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature/topic')
        self.assertIn('HEAD alias', self.branch('delete-remote-plan', 'origin/HEAD', kind='remote')['error'])

    def test_worktree_removal_refuses_primary_and_changed_confirmation(self):
        member = {'repository': self.identity['id'], 'root': str(self.repo), 'cwd': str(self.repo), 'name': 'project'}
        result = self.helper('workbench-worktrees', 'delete_worktree.py', {'action': 'plan', 'members': [member]})
        self.assertIn('primary', result['error'])
        tree = self.folder / 'linked'; self.git('worktree', 'add', '-b', 'feature', str(tree))
        member['cwd'] = str(tree)
        plan = self.helper('workbench-worktrees', 'delete_worktree.py', {'action': 'plan', 'members': [member]})
        self.assertTrue(plan['ok'], plan)
        (tree / 'file.txt').write_text('new edit\n')
        result = self.helper('workbench-worktrees', 'delete_worktree.py', {'action': 'remove', 'members': plan['members']})
        self.assertIn('changed', result['error'])
        self.assertEqual((tree / 'file.txt').read_text(), 'new edit\n')

    def test_diff_rollback_and_undo_preserve_staging_and_reject_stale_edits(self):
        file = self.repo / 'file.txt'
        file.write_text('staged\n'); self.git('add', 'file.txt'); file.write_text('working\n')
        prepared = self.helper('workbench-git', 'change_ops.py', {'action': 'prepare', 'paths': ['file.txt']})
        self.assertTrue(prepared['ok'])
        restored = self.helper('workbench-git', 'change_ops.py', {'action': 'rollback', 'files': prepared['files']})
        self.assertTrue(restored['ok'], restored)
        self.assertEqual(file.read_text(), 'base\n')
        undone = self.helper('workbench-git', 'change_ops.py', {'action': 'undo', 'record': restored['record']})
        self.assertTrue(undone['ok'], undone)
        self.assertEqual(file.read_text(), 'working\n')
        self.assertEqual(self.git('show', ':file.txt'), 'staged')
        stale = self.helper('workbench-git', 'change_ops.py', {'action': 'prepare', 'paths': ['file.txt']})
        file.write_text('newer external edit\n')
        rejected = self.helper('workbench-git', 'change_ops.py', {'action': 'rollback', 'files': stale['files']})
        self.assertFalse(rejected['ok'])
        self.assertEqual(file.read_text(), 'newer external edit\n')

    def test_confirmed_disposable_worktree_removal_preserves_branch(self):
        tree = self.folder / 'linked'; self.git('worktree', 'add', '-b', 'feature', str(tree))
        member = {'repository': self.identity['id'], 'root': str(self.repo), 'cwd': str(tree), 'name': 'feature'}
        plan = self.helper('workbench-worktrees', 'delete_worktree.py', {'action': 'plan', 'members': [member]})
        self.assertTrue(plan['ok'], plan)
        result = self.helper('workbench-worktrees', 'delete_worktree.py', {'action': 'remove', 'members': plan['members']})
        self.assertTrue(result['results'][0]['ok'], result)
        self.assertFalse(tree.exists())
        self.assertTrue(self.git('rev-parse', 'feature'))


if __name__ == '__main__':
    unittest.main()
