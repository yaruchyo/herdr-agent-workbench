"""Distribute shared UI builders into Herdr's isolated mod module roots."""
import argparse
import json
import re
from pathlib import Path

home = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--check', action='store_true', help='Check generated copies without writing')
args = parser.parse_args()
mods = ['workbench-files', 'workbench-git', 'workbench-nav', 'workbench-branches', 'workbench-pane', 'workbench-agents', 'workbench-worktrees']
geometry = json.loads((home / 'ui/geometry.json').read_text())
radii = geometry['radius']
if not radii or any(not isinstance(value, (int, float)) or value < 0 for value in radii.values()):
    raise SystemExit('Corner radii must be nonnegative numbers')
geometry_js = ('// GENERATED from ui/geometry.json; run scripts/sync-workbench-ui.py after changes.\n'
               + 'export const RADIUS = Object.freeze(' + json.dumps(radii, indent=2) + ');\n')
for key, export in [('tabs', 'TABS'), ('chrome', 'CHROME'), ('workspace', 'WORKSPACE')]:
    values = geometry[key]
    numeric = {name: value for name, value in values.items() if name != 'fontFamily'}
    if any(not isinstance(value, (int, float)) or value < 0 for value in numeric.values()):
        raise SystemExit(f'{key} values must be nonnegative numbers')
    if key == 'tabs' and not isinstance(values.get('fontFamily'), str):
        raise SystemExit('tabs.fontFamily must be a string (empty follows the UI font)')
    geometry_js += f'export const {export} = Object.freeze(' + json.dumps(values, indent=2) + ');\n'
# Compatibility alias for existing fixtures; there is only one tab configuration.
geometry_js += 'export const FILE_TABS = TABS;\n'
if not geometry['workspace']['minLeft'] <= geometry['workspace']['initialLeft'] <= geometry['workspace']['maxLeft']:
    raise SystemExit('workspace initialLeft must be inside minLeft/maxLeft')
outputs = {home / 'ui/geometry.js': geometry_js}
outputs[home/'mods/workbench-git/documents.js'] = '// GENERATED from workbench-files/documents.js; run scripts/sync-workbench-ui.py.\n' + (home/'mods/workbench-files/documents.js').read_text()
outputs[home/'mods/workbench-git/LICENSE-APACHE.txt'] = (home/'mods/workbench-files/LICENSE-APACHE.txt').read_text()
for mod in mods:
    outputs[home / 'mods' / mod / 'geometry.js'] = geometry_js
for mod in ['workbench-files', 'workbench-nav', 'workbench-agents', 'workbench-git', 'workbench-branches']:
    outputs[home / 'mods' / mod / 'selection.js'] = '// GENERATED from ui/selection.js; run scripts/sync-workbench-ui.py after changes.\n' + (home / 'ui/selection.js').read_text()
source = home / 'ui/panel.js'
header = '// GENERATED from ui/panel.js; edit the canonical source and run scripts/sync-workbench-ui.py.\n'
for mod in ['workbench-files', 'workbench-git', 'workbench-worktrees']:
    outputs[home / 'mods' / mod / 'panel.js'] = header + source.read_text()
for mod in ['workbench-files', 'workbench-nav']:
    outputs[home / 'mods' / mod / 'tabs.js'] = '// GENERATED from ui/tabs.js; run scripts/sync-workbench-ui.py after changes.\n' + (home / 'ui/tabs.js').read_text()
for mod in ['workbench-git', 'workbench-branches', 'workbench-worktrees']:
    for name in ['repositories.js', 'repository-model.js']:
        outputs[home / 'mods' / mod / name] = '// GENERATED from ui/' + name + '; run scripts/sync-workbench-ui.py after changes.\n' + (home / 'ui' / name).read_text()
for mod in ['workbench-git', 'workbench-branches', 'workbench-nav', 'workbench-files', 'workbench-worktrees']:
    for name in ['workspace-model.js', 'workspaces.js']:
        outputs[home / 'mods' / mod / name] = '// GENERATED from ui/' + name + '; run scripts/sync-workbench-ui.py after changes.\n' + (home / 'ui' / name).read_text()
# Services maps managed services onto the selected checkout set.
outputs[home / 'mods/workbench-agents/workspace-model.js'] = '// GENERATED from ui/workspace-model.js; run scripts/sync-workbench-ui.py after changes.\n' + (home / 'ui/workspace-model.js').read_text()
outputs[home/'mods/workbench-branches/history-diff.js'] = '// GENERATED from workbench-git/diff.js; run scripts/sync-workbench-ui.py.\n' + (home/'mods/workbench-git/diff.js').read_text()
outputs[home/'mods/workbench-agents/tab-drag.js'] = '// GENERATED from workbench-nav/tab-drag.js; run scripts/sync-workbench-ui.py.\n' + (home/'mods/workbench-nav/tab-drag.js').read_text()
outputs[home/'mods/workbench-worktrees/repository-filter.js'] = '// GENERATED from workbench-branches/repository-filter.js; run scripts/sync-workbench-ui.py.\n' + (home/'mods/workbench-branches/repository-filter.js').read_text()
outputs[home/'mods/workbench-worktrees/git-client.js'] = '// GENERATED from workbench-branches/git-client.js; run scripts/sync-workbench-ui.py.\n' + (home/'mods/workbench-branches/git-client.js').read_text()
for mod in ['workbench-files','workbench-worktrees']:
    outputs[home/'mods'/mod/'worktree-editors.js'] = '// GENERATED from ui/worktree-editors.js; run scripts/sync-workbench-ui.py.\n' + (home/'ui/worktree-editors.js').read_text()
for name, consumers in {
    'file-icons.js': ['workbench-files', 'workbench-git'],
    'git-operation.js': ['workbench-git', 'workbench-branches', 'workbench-worktrees'],
    'git-exec.js': ['workbench-git', 'workbench-branches', 'workbench-worktrees'],
    'python-helper.js': ['workbench-git', 'workbench-branches', 'workbench-worktrees'],
    'tasks.js': ['workbench-nav', 'workbench-git', 'workbench-branches', 'workbench-worktrees'],
    'context-menu.js': ['workbench-git', 'workbench-branches', 'workbench-worktrees', 'workbench-files', 'workbench-agents'],
    'tab-motion.js': ['workbench-nav', 'workbench-agents'],
}.items():
    for mod in consumers:
        outputs[home/'mods'/mod/name] = '// GENERATED from ui/' + name + '; run scripts/sync-workbench-ui.py.\n' + (home/'ui'/name).read_text()

# Layout JSON accepts numbers rather than token references. Update only existing
# radius fields in this personal layout, retaining its formatting and other edits.
layout = home / 'layouts/agent-workbench.json'
layout_text = layout.read_text()
layout_data = json.loads(layout_text)  # Refuse to modify invalid JSON.
layout_text = re.sub(r'("radius"\s*:\s*)\d+(?:\.\d+)?',
                     lambda match: match[1] + str(radii['panel']), layout_text)
chrome, tabs, workspace = geometry['chrome'], geometry['tabs'], geometry['workspace']
header_height = tabs['height'] + 2 * tabs['inset']
project_height = chrome['projectTabHeight'] + 2 * chrome['projectRowInset']
windowed_header_height = chrome['windowedTitlebarHeight'] + chrome['headerRowGap'] + project_height
if chrome['titlebarHeight'] < chrome['projectTabHeight'] + 2 * chrome['projectRowInset']:
    raise SystemExit('titlebarHeight must fit the project tabs and their vertical insets')
if chrome['terminalHeaderHeight'] < header_height:
    raise SystemExit('chrome.terminalHeaderHeight must fit the shared tab bar')
# Herdr currently resolves terminal appearance only at the layout root.
# terminal_padding is [horizontal, vertical], unlike node padding's [v,h].
terminal_padding = json.dumps([chrome['terminalPaddingX'], chrome['terminalPaddingY']], separators=(',', ':'))
root_prefix, root_children = layout_text.split('"children"', 1)
root_field = r'"terminal_padding"\s*:\s*\[[^\]]*\]'
if re.search(root_field, root_prefix):
    root_prefix = re.sub(root_field, lambda _: '"terminal_padding": ' + terminal_padding, root_prefix)
else:
    root_prefix = root_prefix.replace('"titlebar": "none",', '"titlebar": "none",\n  "terminal_padding": ' + terminal_padding + ',')
layout_text = root_prefix + '"children"' + root_children
root_padding = layout_data.get('padding', 0)
root_top = root_padding[0] if isinstance(root_padding, list) else root_padding
# macOS traffic lights are 14 px high; keep their center on the title row's center.
lights = layout_data.get('traffic_lights')
if lights:
    lights_y = root_top + (chrome['windowedTitlebarHeight'] - 14) / 2
    if lights_y.is_integer():
        lights_y = int(lights_y)
    layout_text = re.sub(r'("traffic_lights"\s*:\s*)\[[^\]]*\]',
                         lambda match: match[1] + json.dumps([lights[0], lights_y]), layout_text, count=1)
layout_fields = {
    'projects': {'padding': 0, 'size': {'px': windowed_header_height}},
    'terminals': {'padding': workspace['outerInset'], 'gap': chrome['dockGap']},
    # Center tabs in the entire region ending at the terminal viewport.
    'terminal-surface': {'gap': 0},
    'terminal-tabs': {'size': {'px': chrome['terminalHeaderHeight']}},
    'terminal-content': {'padding': [0, workspace['gutter']], 'terminal_padding': [chrome['terminalPaddingX'], chrome['terminalPaddingY']]},
    **{name: {'size': {'px': chrome['railWidth']}} for name in ['review-rail','dock-rail','right-rail']},
    **{name: {'gap': chrome['railGap']} for name in ['review-area','bottom-dock','workspace-shell']},
    'review-area': {'gap': chrome['railGap'], 'min': 2 * workspace['outerInset'] + 2 * chrome['panelInset'] + header_height + chrome['dockGap']},
    **{name: {'divider': {'width': chrome['regionDivider'], 'color': 'canvas', 'hover': 'muted', 'active': 'muted'}}
       for name in ['vertical-split','work-and-agents','agents-view']},
    'agents-list-view': {'min': chrome['agentsMinHeight']},
    'agent-history-view': {'min': chrome['historyMinHeight']},
    **{name: {'min': chrome['servicesMinHeight']} for name in ['services-top','services-middle','services-bottom']},
}
# These node declarations are inline JSON; touch only geometry-owned properties.
for name, fields in layout_fields.items():
    pattern = r'^.*"id"\s*:\s*"' + re.escape(name) + r'".*$'
    def update(match, fields=fields):
        line = match[0]
        for key, value in fields.items():
            encoded = json.dumps(value, separators=(',', ':'))
            prop = r'"' + key + r'"\s*:\s*(?:\{[^{}]*\}|\[[^\[\]]*\]|\d+(?:\.\d+)?)'
            if re.search(prop, line):
                line = re.sub(prop, lambda _: '"' + key + '":' + encoded, line, count=1)
            else:
                line = re.sub(r'("type"\s*:\s*"[^"]+",)', lambda m: m[0] + '"' + key + '":' + encoded + ',', line, count=1)
        return line
    layout_text, count = re.subn(pattern, update, layout_text, flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f'Expected one inline layout node for {name}; found {count}')
json.loads(layout_text)
outputs[layout] = layout_text
stale = []
for target, expected in outputs.items():
    if not target.exists() or target.read_text() != expected:
        stale.append(str(target.relative_to(home)))
        if not args.check:
            target.write_text(expected)
if stale and args.check:
    raise SystemExit('Out-of-date shared UI outputs: ' + ', '.join(stale))
print('Shared geometry, panel copies and layout radii match' if not stale else 'Updated: ' + ', '.join(stale))
