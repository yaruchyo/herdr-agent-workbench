"""Render first, middle and last pages of a 35k-branch tree with native GPUI."""
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]

with tempfile.TemporaryDirectory(prefix='workbench-branch-pages-') as temporary:
    target = Path(temporary)
    shutil.copytree(ROOT/'mods/workbench-branches', target/'branches')
    (target/'mod.json').write_text('{"place":"none"}\n')
    source = (ROOT/'tests/native/branches.js').read_text()
    for page, mode in ((0, 'page'), (100, 'page'), (233, 'page'), (0, 'push'), (0, 'error'), (0, 'delete-remote')):
        (target/'main.js').write_text(source.replace('PAGE', str(page)).replace('MODE', repr(mode)))
        subprocess.run(['herdr-app', 'check', str(target)], check=True)
