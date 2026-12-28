#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export HERDR_APP_HOME="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"

if [[ "$(uname -s)" != Darwin ]]; then
  echo "This workbench currently supports macOS."
  exit 1
fi
for tool in python3 swiftc git herdr-app hc; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing $tool. See the prerequisites in README.md."
    exit 1
  fi
done
if [[ ! -f "$HERDR_APP_HOME/mods/workspace-status/main.js" ]]; then
  echo "Open Herdr once to create its built-in mods in $HERDR_APP_HOME, then retry."
  exit 1
fi

python3 -B "$ROOT/scripts/sync-workbench-ui.py"

# Parse the key files before building or installing anything.
python3 -B - "$ROOT" <<'PY'
import json
import os
import sys
from pathlib import Path

source = Path(sys.argv[1]) / 'keys.json'
target = Path(os.environ['HERDR_APP_HOME']).expanduser() / 'keys.json'
for path in (source, target):
    if path.exists():
        data = json.loads(path.read_text())
        if not isinstance(data, dict) or any(not isinstance(v, dict) for v in data.values()):
            raise SystemExit(f'Expected shortcut sections in {path}')
PY

mkdir -p "$ROOT/.build"
HELPER="$ROOT/.build/file-actions-macos"
SOURCE="$ROOT/mods/workbench-files/file-actions.swift"
if [[ ! -x "$HELPER" || "$SOURCE" -nt "$HELPER" ]]; then
  echo "Building the macOS file helper…"
  swiftc -O "$SOURCE" -o "$HELPER"
fi

if [[ "${1:-}" == --with-opencode-history ]]; then
  python3 -B "$ROOT/scripts/install-opencode-history.py"
fi

python3 -B - "$ROOT" <<'PY'
import json
import os
import shutil
import sys
from pathlib import Path

root = Path(sys.argv[1])
home = Path(os.environ['HERDR_APP_HOME']).expanduser()
skip = {'__pycache__', '.DS_Store', 'jsconfig.json', 'file-actions-macos'}

def copy(source, target):
    if target.exists() and target.read_bytes() == source.read_bytes():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name('.' + target.name + '.installing')
    shutil.copy2(source, temporary)
    temporary.replace(target)

for name in ('mods', 'themes'):
    for source in sorted((root / name).rglob('*')):
        relative = source.relative_to(root)
        if not source.is_file() or any(part in skip for part in relative.parts):
            continue
        if source.name.endswith(('.pyc', '.d.ts')):
            continue
        copy(source, home / relative)

# Explicit retirement of the old command/environment registry and exec shim.
# Keep old copies outside the mod tree for local recovery.
for name in ('service.py', 'launch.py'):
    old = home / 'mods/workbench-agents/herdr_services' / name
    if old.exists():
        archive = home / 'backups/herdr-run-retired' / name
        if archive.exists():
            archive = archive.with_name(name + '.' + str(old.stat().st_mtime_ns))
        archive.parent.mkdir(parents=True, exist_ok=True)
        old.rename(archive)

helper = home / 'mods/workbench-files/file-actions-macos'
copy(root / '.build/file-actions-macos', helper)
helper.chmod(0o755)

# Install the layout after its mods and theme are available.
for source in sorted((root / 'layouts').iterdir()):
    if source.is_file() and source.suffix in ('.json', '.svg', '.png'):
        copy(source, home / 'layouts' / source.name)

path = home / 'keys.json'
before = path.read_text() if path.exists() else '{}'
keys = json.loads(before)
changed = False
for section, bindings in json.loads((root / 'keys.json').read_text()).items():
    current = keys.setdefault(section, {})
    for key, action in bindings.items():
        if key in current:
            if current[key] != action:
                print(f'Kept existing shortcut: {section} / {key}')
            continue
        current[key] = action
        changed = True
if changed:
    temporary = path.with_name('.keys.json.installing')
    temporary.write_text(json.dumps(keys, indent=2) + '\n')
    temporary.replace(path)
print(f'Installed Agent Workbench into {home}')
PY

for mod in "$ROOT"/mods/workbench-*; do
  herdr-app check "$HERDR_APP_HOME/mods/$(basename "$mod")"
done

# herdr-run starts dev servers as Herdr services; link it beside hc.
RUNNER="$HERDR_APP_HOME/mods/workbench-agents/herdr_run.py"
LINK="$HOME/.local/bin/herdr-run"
chmod +x "$RUNNER"
mkdir -p "$(dirname "$LINK")"
if [[ -L "$LINK" || -e "$LINK" ]]; then
  if [[ ! "$LINK" -ef "$RUNNER" ]]; then
    echo "Kept existing $LINK; use $RUNNER for this installation."
  fi
else
  ln -s "$RUNNER" "$LINK"
fi

echo 'Done. Choose agent-workbench in Herdr Settings, or run:'
echo '  herdr-app do layout.switch --name agent-workbench'
