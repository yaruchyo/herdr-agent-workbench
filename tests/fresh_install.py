"""Opt-in macOS smoke test. Opens a temporary Herdr window and a separate core."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request


ROOT = Path(__file__).resolve().parents[1]


def check_install(home):
    app = home / '.config/herdr-app'
    bin_dir = home / '.local/bin'
    bin_dir.mkdir(parents=True)
    for tool in ('herdr-app', 'hc'):
        (bin_dir / tool).symlink_to(shutil.which(tool))
    runtime = home / 'run'
    runtime.mkdir(mode=0o700)
    env = dict(HOME=str(home), USER=os.environ['USER'], SHELL='/bin/sh', TMPDIR=str(home),
               PATH=f'{bin_dir}:/usr/bin:/bin:/usr/sbin:/sbin', HERDR_APP_HOME=str(app),
               HC_SESSION=home.name, XDG_RUNTIME_DIR=str(runtime), XDG_CONFIG_HOME=str(home/'.config'),
               XDG_CACHE_HOME=str(home/'.cache'), XDG_STATE_HOME=str(home/'.local/state'),
               XDG_DATA_HOME=str(home/'.local/share'), GIT_CONFIG_NOSYSTEM='1')
    source = home / 'Agent Workbench'
    # Copy distributable files only. Never rely on a previous build or a developer's ignored files.
    for name in subprocess.check_output(['git','ls-files','-z'], cwd=ROOT, text=True).split('\0'):
        if name:
            (source/name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT/name, source/name)

    def run(*args, cwd=source, check=True):
        result = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True, timeout=120)
        if check and result.returncode:
            raise RuntimeError(f'{args}: {result.stdout[-800:]} {result.stderr[-800:]}')
        return result.stdout

    def wait_for(predicate, label):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(.2)
        raise RuntimeError(f'Timeout: {label}; {status()}; {shared("git-context")}')

    def status():
        info = json.loads(run('herdr-app','status'))
        assert not info['errors'], info['errors']
        return info

    def shared(key):
        path = app/'shared.json'
        return json.loads(path.read_text()).get('agent-workbench.'+key) if path.exists() else None

    def switch(name):
        run('herdr-app','do','layout.switch','--name',name)
        wait_for(lambda: status()['layout']==name, name)

    cli = home/'.config/opencode/cli.json'
    core_socket = runtime/'herdr-core'/(home.name+'.sock')
    window = subprocess.Popen(['herdr-app'], env=env, cwd=home, stdout=subprocess.DEVNULL)
    try:
        wait_for(lambda: (app/'herdr-app.sock').exists() and core_socket.exists(), 'isolated app and core')
        assert status()['layout']=='main'
        if 'frame-welcome' in status()['overlays']:
            run('herdr-app','do','overlay.close','--id','frame-welcome')
        assert not (app/'mods/workbench-nav').exists()
        keys = app/'keys.json'
        original = json.loads(keys.read_text()) if keys.exists() else {}
        original.setdefault('layout:agent-workbench',{})['cmd-t']='workbench-nav.files'
        keys.write_text(json.dumps(original))
        settings = app/'settings.json'
        before = settings.read_bytes() if settings.exists() else None
        for tool in (['herdr-app','--version'],['hc','--version'],['python3','--version'],['git','--version']):
            print(run(*tool).strip())
        run('./install.sh')
        assert not cli.exists()
        assert (bin_dir/'herdr-run').resolve()==app/'mods/workbench-agents/herdr_run.py'
        assert json.loads(keys.read_text())['layout:agent-workbench']['cmd-t']=='workbench-nav.files'
        assert (settings.read_bytes() if settings.exists() else None)==before
        assert len(list((app/'mods').glob('workbench-*')))==7
        print('Default installation and settings preservation passed')

        repo = home/'sample project'
        repo.mkdir()
        def git(*args):
            return run('git','-c','user.name=Test','-c','user.email=test@example.invalid',*args,cwd=repo)
        git('init','-b','main')
        (repo/'index.html').write_text('primary')
        git('add','index.html')
        git('commit','-m','Initial')
        run('herdr-app','do','space.new','--folder',str(repo),'--name','Sample')
        switch('agent-workbench')
        wait_for(lambda: shared('projects'), 'discover project')
        run('herdr-app','do','workbench-nav.refresh-repositories')
        run('herdr-app','do','workbench-nav.git')
        (repo/'index.html').write_text('edited')
        def detected(count, checkout=repo):
            context = shared('git-context') or {}
            return str(checkout) in context.get('checkouts',[]) and context.get('files')==count and not context.get('errors')
        wait_for(lambda: detected(1),'Commit detects edit')
        git('add','index.html')
        git('commit','-m','External change')
        wait_for(lambda: detected(0),'Commit detects external commit')
        second = home/'other'
        second.mkdir()
        run('git','init','-b','main',cwd=second)
        run('herdr-app','do','space.new','--folder',str(second),'--name','Other')
        # Trigger a discovery pass even if the smoke-test window is behind another app.
        switch('main')
        switch('agent-workbench')
        def active_root():
            return next((p['root'] for p in shared('projects') or [] if p['id']==shared('project')),None)
        wait_for(lambda: {str(repo),str(second)}.issubset({p['root'] for p in shared('projects') or []}), 'both projects')
        for path in [second,repo]:
            index=next(i for i,p in enumerate(shared('projects')) if p['root']==str(path))
            run('herdr-app','do',f'workbench-nav.project-{index+1}')
            wait_for(lambda: active_root()==str(path),'select '+path.name)
        for view in ['files','branches','worktrees','terminals','git']:
            run('herdr-app','do','workbench-nav.'+view)
            key = 'mode' if view in ('files','git') else 'dock'
            wait_for(lambda: shared(key)==view, view)
            status()
        helper = app/'mods/workbench-files/file-actions-macos'
        run(str(helper),json.dumps({'action':'new-file','path':str(repo),'name':'notes.md'}))
        assert (repo/'notes.md').read_bytes()==b''
        (repo/'notes.md').unlink()
        print('Project, Git status refresh and panel commands passed')

        def runner(*args):
            return run('herdr-run',*args,cwd=repo)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0))
            port = str(probe.getsockname()[1])
        address = 'http://127.0.0.1:'+port+'/'
        runner('register','site','--project',str(repo),'--repo','.','--port',port,'--health',address,
               '--','python3','-m','http.server',port,'--bind','127.0.0.1')
        runner('worktree','create','feature/demo','--repo','.')
        checkout = repo/'.worktrees/feature/demo'
        (checkout/'index.html').write_text('feature')

        def serves(expected):
            try:
                with urllib.request.urlopen(address,timeout=2) as response:
                    return response.read()==expected
            except OSError:
                return False

        try:
            runner('up','site')
            wait_for(lambda: serves(b'edited'),'initial HTTP response')
            for branch, expected, path, count in [('feature/demo',b'feature',checkout,1),('main',b'edited',repo,0)]:
                runner('switch',branch)
                wait_for(lambda: detected(count,path),'Commit follows '+branch)
                wait_for(lambda: serves(expected),'HTTP response on '+branch)
        finally:
            runner('down','--project',str(repo))
        assert json.loads(runner('status','--json'))[0]['services'][0]['state']=='stopped'
        runner('worktree','remove','feature/demo','--repo','.','--discard')
        print('Local service and feature checkout switching passed')

        cli.parent.mkdir(parents=True,exist_ok=True)
        cli.write_text(json.dumps({'plugins':[]}))
        run('./install.sh','--with-opencode-history')
        installed = json.loads(cli.read_text())
        assert installed['plugins']==[str(app/'integrations/opencode-history')]
        assert (app/'integrations/opencode-history/tui.js').is_file()
        snapshot = (keys.read_bytes(),cli.read_bytes())
        run('./install.sh','--with-opencode-history')
        assert snapshot==(keys.read_bytes(),cli.read_bytes())
        status()
        print('Optional companion installation and repeat update passed')
        if shutil.which('opencode'):
            # Run only a blank CLI in the isolated core. No provider or prompt is needed.
            terminal=json.loads(run('hc','run','--json','--bg','--no-parent','--cwd',str(repo),'--',
                                    '/usr/bin/env',*[f'{k}={v}' for k,v in env.items()],
                                    shutil.which('opencode'),'--standalone'))['address']
            try:
                registrations=home/'.cache/herdr-history'
                wait_for(lambda: any(registrations.glob('*.json')),'OpenCode companion registration')
                registration=next(registrations.glob('*.json'))
                result=json.loads(run('python3',str(app/'mods/workbench-agents/history_bridge.py'),
                                      json.dumps(dict(method='describe',terminal=terminal,registration=registration.name))))
                assert result['ok'] and result['result']['terminal']==terminal
                print('OpenCode companion connection passed')
            finally:
                run('hc','kill',terminal,check=False)
        switch('main')
        link=bin_dir/'herdr-run'
        link.unlink()
        link.symlink_to('/usr/bin/false')
        run('./install.sh')
        assert os.readlink(link)=='/usr/bin/false'
        print('Existing runner symlink preserved')
        cli.write_bytes(cli.with_name('cli.json.before-workbench-history').read_bytes())
        keys.write_text(json.dumps(original))
        shutil.rmtree(app/'integrations/opencode-history')
        for folder in (source/'mods').glob('workbench-*'):
            shutil.rmtree(app/'mods'/folder.name)
        for folder in ('themes','layouts'):
            for file in (source/folder).iterdir():
                (app/folder/file.name).unlink()
        assert (app/'mods/workspace-status/main.js').exists() and json.loads(keys.read_text())==original
        assert status()['layout']=='main'
        print('Returned to stock layout and removed package files')
    finally:
        if (app/'herdr-app.sock').exists():
            run('herdr-app','do','app.quit',check=False)
        try:
            window.wait(timeout=6)
        except subprocess.TimeoutExpired:
            window.terminate()
            window.wait(timeout=5)
        if core_socket.exists():
            run('hc','server','stop')


if __name__=='__main__':
    # macOS Unix socket paths must fit in 103 bytes, including Herdr's suffix.
    with tempfile.TemporaryDirectory(prefix='wb-',dir='/tmp') as folder:
        check_install(Path(folder).resolve())
