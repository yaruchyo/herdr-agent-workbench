"""Check populated native Commit views, including 9k-file pages, without executing helpers or changing app state.

python3 -B tests/native_check.py [--source /path/to/source] [--live /path/to/screenshots]
--live temporarily opens an isolated fixture overlay and captures each populated state.
"""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
MODES = ('split', 'unified', 'comments', 'draft', 'rollback', 'grouping', 'menu', 'resized', 'compact',
          'large-first', 'large-middle', 'large-last', 'branch-menu', 'push', 'push-remotes', 'push-error')


def prepare(target, source):
    target.mkdir(parents=True)
    shutil.copytree(source / 'mods/workbench-git', target / 'git')
    for path in (target / 'git').glob('*.js'):
        text = re.sub(r'from ([\'"])herdr\1', 'from "./fixture-herdr.js"', path.read_text())
        if path.name == 'main.js':
            # View construction can receive the overlay's native props; this fixture
            # exercises the panel, not Commit's overlay-to-tab launcher.
            text = text.replace('const p = _props || props() || {};', 'const p = {pinned:true};')
        path.write_text(text)
    shutil.copy2(ROOT / 'tests/native/host.js', target / 'git/fixture-herdr.js')
    shutil.copy2(ROOT / 'tests/native/main.js', target / 'main.js')
    (target / 'mod.json').write_text('{"place":"none","overlay":{"width":1000,"height":640}}\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT)
    parser.add_argument('--live', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='workbench-native-') as temporary:
        target = Path(temporary) / 'fixture'
        prepare(target, args.source)
        original = (target / 'main.js').read_text()
        for mode in MODES:
            (target / 'main.js').write_text(original.replace("||'split',cx)", f"||'{mode}',cx)"))
            subprocess.run(['herdr-app', 'check', str(target)], check=True)
        (target / 'main.js').write_text(original)
        if args.live:
            home = Path(os.environ.get('HERDR_APP_HOME', Path.home() / '.config/herdr-app'))
            live = home / 'mods' / ('kiss-check-' + Path(temporary).name)
            args.live.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copytree(target, live)
                # Herdr discovers a newly copied mod asynchronously.
                for attempt in range(10):
                    opened = subprocess.run(['herdr-app', 'do', 'mod.open', '--name', live.name], capture_output=True, text=True)
                    if opened.returncode == 0:
                        break
                    if 'no mod folder' not in opened.stdout:
                        raise RuntimeError(opened.stdout + opened.stderr)
                    time.sleep(0.2)
                else:
                    raise RuntimeError('Herdr did not discover the fixture mod')
                subprocess.run(['herdr-app', 'shot', str(args.live / 'opening.png')], check=True)
                time.sleep(0.3)
                for mode in MODES:
                    subprocess.run(['herdr-app', 'do', live.name + '.' + mode], check=True)
                    # A shot requests a native frame after the command; the second captures settled layout.
                    subprocess.run(['herdr-app', 'shot', str(args.live / (mode + '.png'))], check=True)
                    subprocess.run(['herdr-app', 'shot', str(args.live / (mode + '.png'))], check=True)
            finally:
                if live.exists():
                    subprocess.run(['herdr-app', 'do', 'overlay.close', '--id', live.name], check=True)
                    shutil.rmtree(live)


if __name__ == '__main__':
    main()
