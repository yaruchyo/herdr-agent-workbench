"""Install the workbench-owned TUI companion, preserving unrelated CLI settings."""
import argparse
import json
import os
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def install(config_home, app_home):
    config = config_home / 'opencode/cli.json'
    before = config.read_text() if config.exists() else None
    settings = json.loads(before or '{}')
    if not isinstance(settings, dict) or not isinstance(settings.get('plugins', []), list):
        raise ValueError('Expected an object with a plugins array in cli.json')
    destination = app_home / 'integrations/opencode-history'
    destination.mkdir(parents=True, exist_ok=True)
    for source in (ROOT / 'integrations/opencode-history').iterdir():
        if source.suffix not in ('.js', '.json'):
            continue
        target = destination / source.name
        if not target.exists() or target.read_bytes() != source.read_bytes():
            temporary = target.with_suffix(target.suffix + '.installing')
            shutil.copy2(source, temporary)
            temporary.replace(target)
    plugins = settings.setdefault('plugins', [])
    entry = str(destination)
    if not any((p.get('package') if isinstance(p, dict) else p) == entry for p in plugins):
        plugins.append(entry)
    settings.setdefault('$schema', 'https://opencode.ai/v2/cli.json')
    after = json.dumps(settings, indent=2) + '\n'
    config.parent.mkdir(parents=True, exist_ok=True)
    if before != after:
        if before is not None:
            backup = config.with_name('cli.json.before-workbench-history')
            if not backup.exists():
                backup.write_text(before)
        if (config.read_text() if config.exists() else None) != before:
            raise RuntimeError('cli.json changed during installation; retry')
        temporary = config.with_suffix('.json.installing')
        temporary.write_text(after)
        temporary.replace(config)
    (Path.home() / '.cache/herdr-history').mkdir(parents=True, exist_ok=True, mode=0o700)
    return destination


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config-home', type=Path, default=Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')))
    parser.add_argument('--app-home', type=Path, default=Path(os.environ.get('HERDR_APP_HOME', Path.home() / '.config/herdr-app')))
    args = parser.parse_args()
    print('Installed OpenCode history companion:', install(args.config_home, args.app_home))
