"""Lifecycle regressions: real state files/locks, fake processes and HTTP."""
import contextlib
import io
import json
import multiprocessing
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/workbench-agents'))
from herdr_services import cli, recipe as recipes
from herdr_services.previews import Previews
from herdr_services.stack import Stacks, StackError, Store, Superseded, stack_key, terminal_name
from herdr_services.system import System, Snapshot, CoreError


def increment(root):
    store = Store(root)
    for _ in range(20):
        store.change('counter', lambda state: state.update(value=state.get('value', 0) + 1))


class FakeSystem:
    def __init__(self):
        self.terminals, self.ports, self.calls = [], {}, []
        self.broken, self.unhealthy, self.prepare_fails = set(), set(), set()
        self.on_prepare = self.on_observe = None

    def find(self, name):
        return next((t for t in reversed(self.terminals) if t['name'] == name), None)

    def launch(self, name, cwd, argv, path, label, env=None):
        pid = 100 + len(self.calls)
        t = dict(name=name, address=f't{pid}', pid=pid, cwd=cwd, state='live')
        self.calls.append(('launch', name, cwd, path, argv))
        self.terminals.append(t)
        if any(cwd.endswith(p) for p in self.broken):
            t.update(state='finished', exit_code=1)
        else:
            self.ports[int(argv[-1])] = pid
        return t['address']

    def stop(self, address):
        t = next(t for t in self.terminals if t['address'] == address)
        t.update(state='finished')
        self.ports = {p: pid for p, pid in self.ports.items() if pid != t['pid']}
        self.calls.append(('stop', address))

    def clear(self, name):
        pass

    def logs(self, address, lines):
        return 'booting\nError: missing dependency'

    def run(self, argv, cwd, path, timeout):
        if argv[0]=='check':
            self.calls.append(('check',cwd))
            return (0,'valid') if (Path(cwd)/'deps').is_dir() else (1,'missing packages')
        self.calls.append(('prepare', cwd))
        if self.on_prepare:
            self.on_prepare()
        if cwd in self.prepare_fails:
            return 1, 'missing lockfile'
        (Path(cwd) / 'deps').mkdir(exist_ok=True)
        return 0, 'installed'

    def snapshot(self, names):
        if self.on_observe:
            self.on_observe()
        self.calls.append(('snapshot', tuple(names)))
        return Snapshot({n:self.find(n) for n in names}, {}, {p:{pid} for p,pid in self.ports.items()})

    def http_ok(self, url):
        port = int(url.rsplit(':', 1)[1].split('/')[0])
        return port in self.ports and port not in self.unhealthy


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve() / 'shop'
        self.environment = patch.dict(os.environ, HERDR_RUN_STATE=str(Path(self.temp.name)/'runner'))
        self.environment.start()
        self.feature = self.root / '.worktrees/feature'
        for base in [self.root, self.feature]:
            for name in ['api', 'web']:
                (base/name).mkdir(parents=True)
                (base/name/'lock').write_text('1')
        (self.root/'api/.env').write_text('DEV_EMAIL=local@example.test\nDEV_PASSWORD=dev\n')
        data = {'services':[dict(name=n, repo=n, label=n.upper(), port=p, start=['serve', str(p)],
            health=f'http://localhost:{p}/health', timeout=2, prepare=['install'], inputs=['lock'], outputs=['deps'])
            for n,p in [('api',8000),('web',5173)]]}
        data['services'][0].update(env_file='{project}/api/.env', details=[{'label':'Login','env':'DEV_EMAIL'}])
        self.recipe = recipes.register(self.root,data['services'])
        self.system, self.store = FakeSystem(), Store(Path(self.temp.name)/'state')
        self.now = 0
        self.stacks = Stacks(self.store,self.system,lambda:self.now,self.tick)
        self.key = stack_key(self.root)

    def tearDown(self):
        self.environment.stop()
        self.temp.cleanup()

    def tick(self, seconds):
        self.now += seconds

    def target(self, feature=False):
        base = self.feature if feature else self.root
        return {'workspace':'feature' if feature else 'main','checkouts':recipes.checkouts(self.recipe,base)}

    def up(self, feature=False, **kwargs):
        return self.stacks.up(self.recipe,self.target(feature),tool_path='/tools',**kwargs)

    def state(self):
        return self.store.read(self.key)

    def actions(self, name):
        return [c for c in self.system.calls if c[0] == name]


class PreparationTests(Fixture):
    def test_existing_environment_is_adopted_after_explicit_check_without_repo_files(self):
        data=json.loads(self.recipe.path.read_text())
        for service in data['services']:service['check']=['check']
        self.recipe=recipes.register(self.root,data['services'])
        for name in ['api','web']:(self.root/name/'deps').mkdir()
        self.up()
        self.assertEqual(self.actions('prepare'),[])
        self.assertEqual(len(self.actions('check')),2)
        self.assertFalse((self.root/'herdr-services.json').exists())
        self.assertFalse(list(self.root.rglob('.herdr-prepared')))
        self.up()
        self.assertEqual(len(self.actions('check')),2)
        self.stacks.down(self.recipe)
        (self.root/'api/lock').write_text('new dependency')
        self.up()
        self.assertEqual(len(self.actions('prepare')),1)

    def test_install_once_revalidate_inputs_and_shared_configuration(self):
        self.up()
        self.up(True)
        count=len(self.actions('prepare'))
        self.up()
        self.up(True)
        self.assertEqual(len(self.actions('prepare')),count)
        self.assertFalse((self.feature/'api/.env').exists())
        self.assertEqual(self.stacks.status()[0]['services'][0]['details'][0]['value'],'local@example.test')
        # The service being (re)started may update its own environment.
        (self.feature/'api/lock').write_text('2')
        self.up(True)
        self.assertEqual(len(self.actions('prepare')),count+1)
        # A service that keeps running protects the environment it uses.
        with self.assertRaisesRegex(StackError,'overlaps the running preview'):
            self.stacks.prepare(self.recipe,{'workspace':'x','checkouts':{'web':str(self.feature/'api')}},'/tools')

    def test_unverified_install_is_not_silently_adopted(self):
        for n in ['api','web']:(self.root/n/'deps').mkdir()
        self.up()
        self.assertEqual(len(self.actions('prepare')),2)

    def test_changed_input_during_install_is_not_stamped(self):
        self.system.on_prepare=lambda:(self.root/'api/lock').write_text('2')
        with self.assertRaisesRegex(StackError,'inputs changed'):
            self.up()
        self.assertFalse(list((self.store.root.parent/'prepared').glob('*.json')))

    def test_prepare_failure_keeps_old_stack(self):
        self.up()
        self.system.prepare_fails.add(str(self.feature/'web'))
        with self.assertRaisesRegex(StackError,'missing lockfile'):self.up(True)
        self.assertEqual(self.actions('stop'),[])
        self.assertEqual(self.state()['active']['workspace'],'main')


class LifecycleTests(Fixture):
    def test_all_services_launch_before_health_wait_and_unchanged_are_reused(self):
        self.up()
        calls=self.system.calls
        first=next(i for i,c in enumerate(calls) if c[0]=='launch')
        second=next(i for i,c in enumerate(calls[first+1:],first+1) if c[0]=='launch')
        self.assertFalse(any(c[0]=='snapshot' for c in calls[first+1:second]))
        self.assertEqual(self.up(),'unchanged')
        self.assertEqual(len(self.actions('launch')),2)
        target=self.target();target['checkouts']['web']=str(self.feature/'web')
        self.stacks.up(self.recipe,target)
        self.assertEqual(len(self.actions('stop')),1)
        self.assertEqual(len(self.actions('launch')),3)

    def test_failure_restores_saved_command_and_retry_recovers_failed_service(self):
        self.up()
        self.system.broken.add('feature/api')
        with self.assertRaisesRegex(StackError,'main was restored'):self.up(True)
        self.assertEqual(self.state()['active']['workspace'],'main')
        self.assertTrue(all(s['state']=='ready' for s in self.stacks.status()[0]['services']))
        self.system.broken.clear()
        self.up(True)
        self.assertEqual(self.state()['active']['workspace'],'feature')

    def test_failed_restore_is_reported_without_false_active_state(self):
        self.up()
        self.system.broken.update(['feature/api','shop/api'])
        with self.assertRaisesRegex(StackError,'Restoring main failed'):self.up(True)
        self.assertIsNone(self.state()['active'])

    def test_open_port_with_failed_http_is_never_ready(self):
        self.system.unhealthy.add(8000)
        with self.assertRaisesRegex(StackError,'did not become healthy'):self.up()
        self.assertFalse(self.system.ports)
        self.assertEqual(len(self.stacks.status()[0]['services']),2)

    def test_new_request_during_prepare_supersedes_without_stopping_old_preview(self):
        self.up()
        def newer():
            self.system.on_prepare=None
            self.stacks._request(self.recipe,self.target(),generation=2)
        self.system.on_prepare=newer
        with self.assertRaises(Superseded):self.up(True,generation=1)
        self.assertFalse(self.actions('stop'))
        with self.assertRaises(Superseded):self.up(True,generation=1)

    def test_stop_invalidates_pending_start_and_does_not_restart_during_cleanup(self):
        self.up()
        def stop_request():
            self.system.on_observe=None
            self.stacks._request(self.recipe,{},stop=True)
        self.system.on_prepare=lambda:setattr(self.system,'on_observe',stop_request)
        with self.assertRaises(Superseded):self.up(True)
        self.stacks.down(self.recipe)
        self.assertFalse(self.system.ports)
        self.assertEqual(self.up(True,if_running=True),'idle')

    def test_stop_during_readiness_kills_candidates_without_rollback_restart(self):
        self.up()
        def stop_when_candidates_exist():
            if any(t['state']=='live' and '/feature/' in t['cwd'] for t in self.system.terminals):
                self.system.on_observe=None
                self.stacks._request(self.recipe,{},stop=True)
        self.system.on_observe=stop_when_candidates_exist
        with self.assertRaises(Superseded):self.up(True)
        self.assertEqual(len(self.actions('launch')),4)
        self.assertFalse(self.system.ports)
        self.stacks.down(self.recipe)
        self.assertEqual(self.state()['transition']['phase'],'stopped')

    def test_changed_launch_command_rolls_back_to_actual_previous_command(self):
        self.up()
        data=json.loads(self.recipe.path.read_text())
        data['services'][1]['start']=['new-command','5173']
        self.recipe=recipes.register(self.root,data['services'])
        self.system.broken.add('feature/web')
        with self.assertRaises(StackError):self.up(True)
        last_web=next(c for c in reversed(self.actions('launch')) if c[1].endswith('-web'))
        self.assertEqual(last_web[4],['serve','5173'])

    def test_restart_uses_same_path_and_stop_remains_stopped(self):
        self.up()
        self.stacks.restart(self.recipe,'web')
        self.assertEqual(len(self.actions('stop')),1)
        self.stacks.down(self.recipe)
        self.assertEqual(self.up(True,if_running=True),'idle')
        self.assertEqual(self.state()['transition']['phase'],'stopped')

    def test_status_uses_one_snapshot_and_detects_late_health_failure(self):
        self.up()
        self.system.calls.clear()
        self.system.unhealthy.add(8000)
        status=self.stacks.status()[0]
        self.assertEqual(len(self.actions('snapshot')),1)
        self.assertEqual(status['services'][0]['state'],'unhealthy')

    def test_noop_cannot_publish_after_a_concurrent_stop(self):
        self.up()
        original=self.store.change
        def change(key, edit):
            if edit.__name__=='publish':
                original(key,lambda s:s.update(sequence=s['sequence']+1,desired='stopped'))
            return original(key,edit)
        with patch.object(self.store,'change',side_effect=change):
            with self.assertRaises(Superseded):self.up()
        self.assertEqual(self.state()['desired'],'stopped')

    def test_foreign_listener_does_not_stop_running_services(self):
        self.up()
        self.system.ports[8000]=999
        with self.assertRaisesRegex(StackError,'another process'):self.up(True)
        self.assertFalse(self.actions('stop'))


class StorageAndBoundaryTests(Fixture):
    def test_servers_start_and_stop_individually_and_follow_their_selection(self):
        previews=Previews(self.stacks)
        previews.start(self.recipe,['api'],'/tools')
        self.assertEqual([t['cwd'] for t in self.system.terminals if t['state']=='live'],[str(self.root/'api')])
        # Selecting a stopped service's checkout records it without starting it.
        self.assertEqual(previews.select(self.recipe,{'web':str(self.feature/'web')},'feature'),'unchanged')
        self.assertEqual(len(self.actions('launch')),1)
        previews.start(self.recipe,['web'])
        self.assertEqual(self.actions('launch')[-1][2],str(self.feature/'web'))
        api=self.stacks.status([self.recipe])[0]['services'][0]['terminal']
        # Moving one running service restarts only that service.
        previews.select(self.recipe,{'web':str(self.root/'web')},'main')
        self.assertEqual(self.stacks.status([self.recipe])[0]['services'][0]['terminal'],api)
        self.assertEqual(previews.select(self.recipe,{'web':str(self.root/'web')},'main'),'unchanged')
        previews.stop(self.recipe,['web'])
        states={s['name']:s['state'] for s in self.stacks.status([self.recipe])[0]['services']}
        self.assertEqual(states,{'api':'ready','web':'stopped'})
        previews.stop(self.recipe)
        self.assertEqual(previews.select(self.recipe,{'api':str(self.feature/'api')},'feature'),'idle')
        self.assertFalse(self.system.ports)

    def test_stale_selection_falls_back_to_primary_and_status_lists_stopped_servers(self):
        previews=Previews(self.stacks)
        previews.select(self.recipe,{'api':str(self.feature/'api')},'feature')
        shutil.rmtree(self.feature/'api')
        previews.start(self.recipe,['api'],'/tools')
        self.assertEqual(self.actions('launch')[-1][2],str(self.root/'api'))
        services=self.stacks.status([self.recipe])[0]['services']
        self.assertEqual([(s['name'],s['state']) for s in services],[('api','ready'),('web','stopped')])

    def test_json_registration_import_requires_no_source_file_in_project(self):
        data={'services':[dict(name='api',repo='api',port=8000,start=['serve','8000'])]}
        with patch('sys.stdin',io.StringIO(json.dumps(data))), contextlib.redirect_stdout(io.StringIO()):
            code=cli.main(['register','--project',str(self.root),'--file','-','--replace'])
        self.assertEqual(code,0)
        self.assertEqual([s.name for s in recipes.load(self.root).services],['api'])
        self.assertFalse((self.root/'herdr-services.json').exists())
        self.assertEqual(recipes.find_root(self.feature/'api'),self.root)

    def test_registration_commands_preserve_other_services_and_write_only_local_state(self):
        before=set(self.root.rglob('*'))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(['register','jobs','--project',str(self.root),'--repo','api',
                '--port','9990','--health','http://localhost:9990/', '--','worker','9990']),0)
        current=recipes.load(self.root)
        self.assertEqual([s.name for s in current.services],['api','web','jobs'])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(['register','jobs','--update','--project',str(self.root),'--share','data/jobs.db',
                '--timeout','30']),0)
        jobs=recipes.load(self.root).service('jobs')
        self.assertEqual((jobs.shared,jobs.timeout,jobs.start,jobs.health),(('data/jobs.db',),30,('worker','9990'),'http://localhost:9990/'))
        self.assertEqual(set(self.root.rglob('*')),before)
        self.assertEqual(current.path.stat().st_mode & 0o777,0o600)
        with self.assertRaises(recipes.RecipeError):
            recipes.register(self.root,[{'name':'bad','repo':'api','port':8000,'start':['x']}])
        self.assertEqual([s.name for s in recipes.load(self.root).services],['api','web','jobs'])

    def cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        split = argv.index('--') if '--' in argv else len(argv)
        argv = [*argv[:split], '--project', str(self.root), *argv[split:]]
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(argv, environ={'PATH': '/tools'}, cwd=self.root,
                            system=self.system, store=self.store)
        return code, out.getvalue(), err.getvalue()

    def live(self):
        return {s['name']: (s['state'], s['terminal']) for s in self.stacks.status([recipes.load(self.root)])[0]['services']}

    def test_groups_are_registered_without_restart_and_act_together(self):
        code, out, _ = self.cli('register', 'api', '--update', '--group', 'Shop')
        self.assertEqual(code, 0)
        self.assertNotIn('restart', out)
        self.cli('register', 'web', '--update', '--group', 'Shop')
        self.cli('register', 'docs', '--repo', 'web', '--port', '7000', '--group', 'Docs', '--', 'serve', '7000')
        recipe = recipes.load(self.root)
        self.assertEqual((recipe.groups(), recipe.members('shop')), (['Shop', 'Docs'], ['api', 'web']))
        self.assertEqual(self.cli('up', '--group', 'shop')[0], 0)
        self.assertEqual(self.cli('up', 'docs')[0], 0)
        before = self.live()
        self.assertEqual({n: s for n, (s, _) in before.items()}, {'api': 'ready', 'web': 'ready', 'docs': 'ready'})
        # Restarting the group replaces its members only.
        self.assertEqual(self.cli('restart', '--group', 'Shop')[0], 0)
        after = self.live()
        self.assertEqual(after['docs'], before['docs'])
        self.assertNotEqual(after['api'][1], before['api'][1])
        self.assertNotEqual(after['web'][1], before['web'][1])
        # Stopping the group leaves the other group running.
        self.assertEqual(self.cli('down', '--group', 'Shop')[0], 0)
        self.assertEqual({n: s for n, (s, _) in self.live().items()}, {'api': 'stopped', 'web': 'stopped', 'docs': 'ready'})
        # One running and one stopped member: restart does both in one activation.
        self.cli('up', 'api')
        launches = len(self.actions('launch'))
        self.assertEqual(self.cli('restart', '--group', 'Shop')[0], 0)
        self.assertEqual(sorted(c[1].split('-')[-1] for c in self.actions('launch')[launches:]), ['api', 'web'])
        self.assertEqual(self.live()['docs'], before['docs'])
        code, out, _ = self.cli('status', '--group', 'Shop', '--json')
        services = json.loads(out)[0]['services']
        self.assertEqual([(s['name'], s['group']) for s in services], [('api', 'Shop'), ('web', 'Shop')])
        code, out, _ = self.cli('status')
        self.assertLess(out.index('[Shop]'), out.index('[Docs]'))
        # Removing the group keeps the server registered.
        self.cli('register', 'docs', '--update', '--group', '')
        self.assertEqual(recipes.load(self.root).service('docs').group, '')

    def test_help_teaches_coupling_and_decoupling(self):
        overview, register = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(overview): cli.main(['--help'])
        with contextlib.redirect_stdout(register): cli.main(['help', 'register'])
        for text in (overview.getvalue(), register.getvalue()):
            self.assertIn('--update --group APP', text)
            self.assertIn('--update --group ""', text)
        self.assertIn('COUPLE AND DECOUPLE', register.getvalue())
        self.assertIn('a single-server app needs no', register.getvalue())

    def test_group_errors_name_the_known_groups(self):
        self.cli('register', 'api', '--update', '--group', 'Shop')
        code, _, err = self.cli('up', '--group', 'nope')
        self.assertEqual(code, 1)
        self.assertIn('Groups: Shop', err)
        self.assertIn('not both', self.cli('up', 'api', '--group', 'Shop')[2])
        self.assertIn('--group works with', self.cli('logs', '--group', 'Shop')[2])
        with self.assertRaises(recipes.RecipeError):
            recipes.register(self.root, [{'name': 'x', 'repo': 'api', 'port': 1234, 'start': ['x'], 'group': 'a\nb'}])
        self.assertFalse(self.actions('launch'))

    def test_state_updates_are_process_safe_and_files_private(self):
        workers=[multiprocessing.Process(target=increment,args=(str(self.store.root),)) for _ in range(3)]
        for w in workers:w.start()
        for w in workers:w.join(10);self.assertEqual(w.exitcode,0)
        self.assertEqual(self.store.read('counter')['value'],60)
        self.assertEqual((self.store.root/'counter.json').stat().st_mode & 0o777,0o600)

    def test_only_not_found_is_treated_as_missing_terminal(self):
        system=System('hc')
        with patch.object(system,'_hc',side_effect=CoreError('missing','not_found')):
            self.assertIsNone(system.find('x'))
        with patch.object(system,'_hc',side_effect=CoreError('offline','unavailable')):
            with self.assertRaises(CoreError):system.find('x')

    def test_ports_are_attributed_to_process_ancestry(self):
        snap=Snapshot({'api':{'state':'live','pid':10}}, {12:11,11:10}, {8000:{12},5173:{90}})
        self.assertTrue(snap.owns('api',8000))
        self.assertFalse(snap.owns('api',5173))
        snap.listeners[8000].add(90)
        self.assertFalse(snap.owns('api',8000))

    def test_cli_help_and_unknown_server(self):
        out=io.StringIO()
        with contextlib.redirect_stdout(out):self.assertEqual(cli.main(['--help']),0)
        self.assertIn('herdr-run switch BRANCH',out.getvalue())
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(cli.main(['up','nope','--project',str(self.root)],system=self.system,store=self.store),1)
        self.assertIn('No registered server',err.getvalue())


if __name__=='__main__':
    unittest.main()
