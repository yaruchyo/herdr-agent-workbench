"""Agent-facing commands. Registration: recipe.py; per-service lifecycle and
checkout selection: previews.py; process transitions: stack.py; worktrees:
worktree.py."""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import help as manual
from . import recipe as recipes
from .previews import Previews, branch_members, publish_selection, read_selection
from .stack import Stacks, StackError, Store, Superseded, default_root
from .system import System

def registration(argv, cwd):
    command = []
    if '--' in argv:
        i = argv.index('--')
        argv, command = argv[:i], argv[i+1:]
    p = argparse.ArgumentParser(prog='herdr-run register')
    p.add_argument('name', nargs='?')
    p.add_argument('--project')
    p.add_argument('--repo')
    p.add_argument('--port', '-p', type=int)
    p.add_argument('--health')
    p.add_argument('--label')
    p.add_argument('--group')
    p.add_argument('--timeout', type=int)
    p.add_argument('--env-file')
    for flag in ['env', 'input', 'output', 'require', 'login-env', 'secret-env', 'share']:
        p.add_argument('--'+flag, action='append')
    p.add_argument('--check')
    p.add_argument('--prepare')
    p.add_argument('--file')
    p.add_argument('--replace', action='store_true')
    p.add_argument('--update', action='store_true')
    args = p.parse_args(argv)
    details = []
    for values, secret in [(args.login_env or [], False), (args.secret_env or [], True)]:
        for pair in values:
            label, sep, key = pair.partition('=')
            if not sep or not key:
                raise recipes.RecipeError('Login metadata uses Label=ENV_KEY')
            details.append(dict(label=label, env=key, secret=secret))
    given = {k: v for k, v in dict(repo=args.repo, port=args.port, health=args.health, label=args.label,
        group=args.group, timeout=args.timeout, env_file=args.env_file,
        check=['sh', '-c', args.check] if args.check else None,
        prepare=['sh', '-c', args.prepare] if args.prepare else None, start=command or None).items() if v is not None}
    lists = {k: v for k, v in dict(inputs=args.input, outputs=args.output, requires=args.require,
        shared=args.share, details=details or None,
        env=dict(pair.split('=', 1) for pair in args.env) if args.env else None).items() if v}
    if args.update:
        if not args.name:
            raise recipes.RecipeError('Usage: herdr-run register NAME --update [options] [-- COMMAND ...]')
        project, current = registered_service(args, cwd)
        from dataclasses import asdict
        service = {**asdict(current), **given}
        for key, value in lists.items():
            if key == 'env':
                service[key] = {**service[key], **value}
            else:
                service[key] = list(dict.fromkeys([*map(_freeze, service[key]), *map(_freeze, value)]))
                service[key] = [dict(v) if isinstance(v, tuple) else v for v in service[key]]
        recipe = recipes.register(project, [service])
        print(f"Updated {args.name} for {recipe.root}.")
        if 'shared' in lists or 'outputs' in lists:
            link_worktrees(recipe.service(args.name), recipe)
        if (set(given) | set(lists)) - {'group'}:
            print(f"Running? Apply with: herdr-run restart {args.name}")
        return
    if args.file:
        data = json.loads(sys.stdin.read() if args.file == '-' else Path(args.file).read_text())
        services = data.get('services', [])
    else:
        if not args.name or not command:
            raise recipes.RecipeError('Give a service name and command after --. See: herdr-run help register')
        services = [{**dict(name=args.name, repo='.', health='', label='', timeout=120, env_file='',
            check=[], prepare=[], inputs=[], outputs=[], requires=[], shared=[], details=[], env={}),
            **given, **lists}]
    recipe = recipes.register(Path(args.project or cwd).expanduser(), services, replace=args.replace)
    print(f"Registered {', '.join(s['name'] for s in services)} for {recipe.root}. Start with: herdr-run up NAME")


def _freeze(value):
    return tuple(sorted(value.items())) if isinstance(value, dict) else value


def registered_service(args, cwd):
    """(project root, Service) for args.name: the current project's first."""
    lookup = argparse.Namespace(names=[args.name], project=args.project, group=None)
    (recipe, names), = resolve(lookup, cwd).values()
    return recipe.root, recipe.service(names[0])


def link_worktrees(service, recipe):
    """Apply changed shared paths to every existing worktree of the service's repository."""
    from . import worktree
    from create_workspace import inventory
    identity = recipes.git_identity(recipe.root / service.repo)
    if not identity:
        return
    for tree in inventory(identity[0])[1:]:
        if tree.get('unavailable') or not Path(tree['path']).is_dir():
            continue
        linked, blocked = worktree.ensure_links(tree['path'])
        if linked:
            print(f"  {tree['path']}: linked {', '.join(linked)}")
        if blocked:
            print('  ' + worktree.blocked_message(tree['path'], blocked), file=sys.stderr)


def parse(argv):
    p = argparse.ArgumentParser(prog='herdr-run', add_help=False)
    p.add_argument('command', choices=['up', 'down', 'restart', 'status', 'logs', 'show', 'switch',
                                       'unregister', 'follow', 'selection'])
    p.add_argument('names', nargs='*')
    p.add_argument('--project', help='registered project root')
    p.add_argument('--group', help='every server of this group')
    p.add_argument('--checkout', action='append', default=[])
    p.add_argument('--workspace', default='')
    p.add_argument('--from-herdr', action='store_true', help=argparse.SUPPRESS)
    p.add_argument('--generation', type=int, help=argparse.SUPPRESS)
    p.add_argument('--lines', type=int, default=80)
    p.add_argument('--json', action='store_true')
    return p.parse_args(argv)


def project_recipe(args, cwd):
    from .worktree import project_of
    return recipes.load(Path(args.project).expanduser() if args.project else recipes.find_root(project_of(cwd)))


def resolve(args, cwd):
    """{recipe: [service names]}: named services anywhere (the current project's
    first), a group of the current project, or every service of the current project."""
    if getattr(args, 'group', None) is not None:
        if args.names:
            raise recipes.RecipeError('Give server names or --group, not both')
        recipe = project_recipe(args, cwd)
        return {recipe.root: (recipe, recipe.members(args.group))}
    if not args.names:
        recipe = project_recipe(args, cwd)
        return {recipe.root: (recipe, [])}
    try:
        current = [project_recipe(args, cwd)]
    except recipes.RecipeError:
        current = []
    candidates = current + [r for r in recipes.registrations() if not current or r.root != current[0].root]
    plans = {}
    for name in args.names:
        owner = next((r for r in candidates if any(s.name == name for s in r.services)), None)
        if not owner:
            raise recipes.RecipeError(f"No registered server named {name!r}. See: herdr-run status")
        plans.setdefault(owner.root, (owner, []))[1].append(name)
    return plans


def describe(entry):
    transition = entry.get('transition') or {}
    from .previews import branch_of
    lines = [f'{Path(entry["project"]).name}']
    services = entry['services']
    named = list(dict.fromkeys(s.get('group') for s in services if s.get('group')))
    for group in [*named, '']:
        members = [s for s in services if (s.get('group') or '') == group]
        if not members:
            continue
        indent = '  '
        if named:
            lines.append(f'  [{group}]' if group else '  [other servers]')
            indent = '    '
        for service in members:
            cwd = service.get('cwd') or ''
            branch = branch_of(cwd) if cwd and Path(cwd).is_dir() else '?'
            lines.append(f'{indent}{service["name"]:<20} {service["state"]:<9} {service["url"]:<24} {branch:<28} {cwd}')
            if service.get('error'):
                lines.append(f'{indent}  last error: ' + service['error'].splitlines()[0])
    if transition.get('phase') == 'failed' and transition.get('error') and not transition.get('service'):
        lines.append('  last error: ' + transition['error'].splitlines()[0])
    return '\n'.join(lines)


def main(argv=None, environ=None, cwd=None, system=None, store=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    if not argv or argv[0] in ('-h', '--help'):
        print(manual.text(), end='')
        return 0
    if argv[0] == 'help':
        try:
            print(manual.text(argv[1] if len(argv) > 1 else None), end='')
        except ValueError as error:
            print(f'herdr-run: {error}', file=sys.stderr)
            return 1
        return 0
    options = argv[:argv.index('--')] if '--' in argv else argv
    if '--help' in options or '-h' in options:
        print(manual.text(manual.COMMAND_TOPICS.get(argv[0])), end='')
        return 0
    environ = os.environ if environ is None else environ
    cwd = Path(cwd or os.getcwd())
    stacks = Stacks(store or Store(default_root()), system or System())
    previews = Previews(stacks)
    code = 0
    try:
        if argv[0] == 'register':
            registration(argv[1:], cwd)
            return 0
        if argv[0] == 'worktree':
            from . import worktree
            return worktree.main(argv[1:], cwd)
        args = parse(argv)
        tool_path = None if args.from_herdr else recipes.tool_path(environ.get('PATH', ''))
        if args.group is not None and args.command not in ('up', 'down', 'restart', 'status'):
            raise recipes.RecipeError('--group works with up, down, restart and status')
        # Project close also runs for folders with no registered servers.
        if args.command == 'down' and args.from_herdr and args.project and not args.names and args.group is None:
            root = Path(args.project).expanduser().resolve()
            if recipes.registration_path(root).exists():
                previews.stop(recipes.load(root))
            return 0
        if args.command == 'status':
            entries = stacks.status(list(recipes.registrations()))
            if args.group is not None:
                (recipe, names), = resolve(args, cwd).values()
                entries = [{**e, 'services': [s for s in e['services'] if s['name'] in names]}
                           for e in entries if e['project'] == str(recipe.root)]
            print(json.dumps(entries) if args.json else '\n'.join(map(describe, entries)) or
                  'No registered servers. See: herdr-run register --help')
        elif args.command == 'selection':
            print(json.dumps(read_selection()))
        elif args.command == 'follow':
            # Herdr's Worktrees selection: exact [git common dir=checkout] pairs.
            members = [item.split('=', 1) for item in args.checkout]
            results = previews.follow(args.workspace, members, args.generation, tool_path)
            print(json.dumps({'results': results, 'warnings': list(dict.fromkeys(previews.warnings))}))
        elif args.command == 'switch':
            if len(args.names) != 1:
                raise recipes.RecipeError('Usage: herdr-run switch BRANCH|main')
            branch, recipe = args.names[0], project_recipe(args, cwd)
            nested = [r for r in recipes.registrations() if r.root == recipe.root or r.root.is_relative_to(recipe.root)]
            members = branch_members(nested, branch)
            if not members:
                raise recipes.RecipeError(f'No repository of {recipe.root.name} has a worktree on {branch}. '
                                          f'Create one: herdr-run worktree create {branch} --repo REPO_PATH')
            results = previews.follow(branch, members, None, tool_path)
            publish_selection(recipe.root, branch)
            messages = {'ready': 'restarted {restarted}', 'unchanged': 'already serving this checkout',
                        'idle': 'not running; the selection is used at the next up',
                        'superseded': 'superseded by a newer switch', 'failed': 'failed to restart {restarted}'}
            for result in results:
                text = messages.get(result['outcome'], result['outcome']).format(restarted=', '.join(result['restarted']) or '-')
                print(f"{Path(result['project']).name}: {text}" + (f"\n  {result['error']}" if result.get('error') else ''))
            if not results:
                print(f'Selected {branch}; no registered servers use those repositories.')
            code = 1 if any(r['outcome'] == 'failed' for r in results) else 0
        elif args.command == 'unregister':
            recipe = project_recipe(args, cwd)
            previews.stop(recipe, args.names)
            recipes.unregister(recipe.root, args.names)
            print(f"Removed {', '.join(args.names)} from {recipe.root}.")
        elif args.command == 'show':
            print(project_recipe(args, cwd).path.read_text())
        elif args.command == 'logs':
            (recipe, names), = resolve(args, cwd).values()
            print(stacks.logs(recipe, names[0] if names else '', args.lines), end='')
        else:
            plans = resolve(args, cwd).values()
            for recipe, names in plans:
                if args.command == 'up':
                    previews.start(recipe, names, tool_path)
                elif args.command == 'down':
                    previews.stop(recipe, names)
                elif args.command == 'restart':
                    if args.group is not None:
                        previews.restart_group(recipe, names, tool_path)
                    elif len(names) != 1:
                        raise recipes.RecipeError('Usage: herdr-run restart NAME | --group NAME')
                    else:
                        previews.restart(recipe, names[0], tool_path)
            entries = {e['project']: e for e in stacks.status(list(recipes.registrations()))}
            print('\n'.join(describe(entries[str(r.root)]) for r, _ in plans if str(r.root) in entries))
        for warning in dict.fromkeys(previews.warnings):
            if args.command != 'follow':
                print('warning: ' + warning, file=sys.stderr)
    except Superseded:
        print('Superseded by a newer request.')
    except (recipes.RecipeError, StackError, RuntimeError, OSError, ValueError) as error:
        print(f'herdr-run: {error}', file=sys.stderr)
        return 1
    return code
