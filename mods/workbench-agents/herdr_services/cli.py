"""Agent-facing commands; lifecycle stays in stack.py, registration in recipe.py."""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import recipe as recipes
from .stack import Stacks, StackError, Store, Superseded, default_root, stack_key
from .system import System

HELP = """\
herdr-run: persistent dev servers and automatic Herdr worktree previews.

  herdr-run status                    check actual preview and health first
  herdr-run register --help           remember existing commands locally
  herdr-run map-workspace --help      remember a mixed-checkout preview
  herdr-run up [FOLDER]                prepare if needed, activate this workspace
  herdr-run prepare [FOLDER]           prepare without taking over the preview
  herdr-run restart [SERVICE]          restart current preview (or one service)
  herdr-run logs SERVICE               inspect recent output
  herdr-run down                      stop; selections then stay stopped
  herdr-run show [--project ROOT]      inspect registration (configuration only)

Agent setup workflow:
  1. Inspect project instructions, manifests/locks, existing environments,
     start commands, config and running ports. Reuse what already works.
  2. Register one stable name per service. No project file is required.
     Record its repo folder, command, port, HTTP health, environment source,
     and optional login keys. Use --project for multi-repository workspaces.
  3. Register a quick --check, dependency --input files and expected --output
     paths. An existing environment that passes is adopted without reinstall.
     --prepare runs only when that check fails or preparation is unverified;
     successful receipts stay outside the repository. Warm switches reuse them.
  4. Use the project's package manager to resolve missing dependencies. Keep
     incompatible feature dependencies separate; never update a shared live
     environment. Verify imports/served files come from the selected checkout,
     especially with editable Python installs. Reuse download caches.
  5. Prefer native file notifications and fixed ports. Avoid npx install prompts.
     Reference existing .env files using the framework's supported loader;
     --env-file supplies metadata, not automatic environment injection.
  6. Run up and verify health. Services start together; failures attempt recovery.
     Switching worktrees in Herdr reuses this setup without another agent turn.

Minimal project changes only when genuinely necessary: declare an application
dependency in its existing manifest, use its normal lockfile, or add one small
repeatable setup script. Do not add a Herdr recipe, edit application startup,
monkey-patch its code, or create a custom cache just for this runner. If the app
itself rebuilds on startup, inspect documented dev/cache options and report that
cost; fast runner orchestration cannot remove mandatory application work.

Use prepare when another workspace owns the preview; up explicitly switches it.
Other launch methods are fine for isolated tasks on separate ports. Keep secrets
in local configuration, referenced by name. Global AGENTS.md only needs this
help pointer. Read `herdr-run register --help` for setup examples and options.
"""

REGISTER_HELP = """\
Register existing services; writes only ~/.local/state/herdr-run/registrations/.
Repeated registration replaces that name, preserving other services. It does
not start/stop a process. Run up when ready. --project is the canonical root;
--repo is a service folder relative to that root ('.' for a single repository).
Commands run in the corresponding folder of the selected workspace.

  herdr-run register api --project /work/app --repo backend --port 8000 \\
    --health http://localhost:8000/health --env-file '{project}/backend/.env' \\
    --login-env Email=DEV_EMAIL --secret-env Password=DEV_PASSWORD \\
    -- .venv/bin/python -m uvicorn main:app --port 8000 --reload \\
       --env-file '{project}/backend/.env'

Optional setup: --check 'COMMAND' --prepare 'COMMAND' --input FILE --output PATH
Repeat --input/--output for all dependency manifests, locks and expected outputs.
Use project-native commands (e.g. uv sync --locked, npm ci), only if appropriate
for that project. Checks must validate the required dependencies, not just folder
existence. No setup command means a failed check reports what needs attention.
Keep --prepare bounded and noninteractive; shell syntax is supported explicitly.

Existing shared Python environment: use its absolute interpreter; first verify
imports do not resolve to an editable installation in the wrong checkout.
Per-checkout .venv is also fine; installed environments persist between switches.
Vite: use the project's script or its supported JS API to supply envDir/native
watch settings without editing application files. Verify frontend/backend URLs.

--env KEY=VALUE is for non-secret launch overrides. {project} and {checkout}
expand to canonical project and selected service paths. --env-file locates login
metadata and detects configuration changes; explicitly pass it to the app loader.

For multiple services: register --project ROOT --file FILE (or --file - for stdin).
JSON: {"services":[{"name":"api","repo":"backend","port":8000,
 "start":[".venv/bin/python","-m","uvicorn","main:app","--port","8000"],
 "health":"http://localhost:8000/health","check":["sh","-c","..."],
 "prepare":["sh","-c","..."],"inputs":["pyproject.toml","uv.lock"],
 "outputs":[".venv"],"env_file":"{project}/backend/.env",
 "details":[{"label":"Email","env":"DEV_EMAIL"}]}]}
Import validates and copies configuration locally; the input file is not needed
afterward and need not be in the project. --replace replaces the complete list.
"""


def target_for(recipe, folder, overrides, name):
    mapping = recipe.workspaces.get(name, {})
    if overrides:
        # A single repo is named '.' locally, but Herdr may publish its basename.
        if len(recipe.services) == 1 and recipe.services[0].repo == '.' and '.' not in overrides:
            if recipe.root.name in overrides:
                overrides = {'.': overrides[recipe.root.name]}
        # A saved mapping fills only explicitly recorded components. A same-named
        # workspace elsewhere must not silently inherit another checkout set.
        required = {s.repo for s in recipe.services}
        if mapping:
            for repo, path in overrides.items():
                if repo in required and (repo not in mapping or str(Path(path).resolve()) != mapping[repo]):
                    raise recipes.RecipeError(f'{name}: {repo} differs from its saved preview mapping; update map-workspace')
        overrides = {**mapping, **overrides}
        missing = [s.repo for s in recipe.services if s.repo not in overrides]
        if missing:
            raise recipes.RecipeError(f"{name or 'This worktree'} has no checkout for {', '.join(missing)}")
        root = recipe.root
    elif mapping:
        overrides = mapping
        missing = [s.repo for s in recipe.services if s.repo not in overrides]
        if missing:
            raise recipes.RecipeError(f'{name}: update map-workspace for {", ".join(missing)}')
        root = recipe.root
    else:
        root = recipes.workspace_root(recipe, folder)
    return {"workspace": name or ("Project checkout" if root == recipe.root else root.name),
            "checkouts": recipes.checkouts(recipe, root, overrides)}


def workspace_mapping(argv, cwd):
    p = argparse.ArgumentParser(prog='herdr-run map-workspace', description=
        'Remember exact service checkouts locally for a workspace name shown in Herdr. '
        'Provide every registered repository; this does not launch services or change Git checkouts. '
        'Example: map-workspace feature-a --project /work/app '
        '--checkout api=/work/app/api --checkout web=/work/app/.worktrees/feature-a/web')
    p.add_argument('name')
    p.add_argument('--project', default=str(cwd))
    p.add_argument('--checkout', action='append', required=True, metavar='REPO=ABSOLUTE_PATH')
    args = p.parse_args(argv)
    mapping = {}
    for value in args.checkout:
        repo, sep, path = value.partition('=')
        if not sep or not repo or not path or repo in mapping:
            raise recipes.RecipeError('Use one --checkout REPO=ABSOLUTE_PATH per repository')
        mapping[repo] = path
    result = recipes.map_workspace(args.project, args.name, mapping)
    print(f'Mapped {args.name}:')
    for repo, path in result.items():
        print(f'  {repo}: {path}')


def registration(argv, cwd):
    command = []
    if '--' in argv:
        i = argv.index('--')
        argv, command = argv[:i], argv[i+1:]
    if '--help' in argv or '-h' in argv:
        print(REGISTER_HELP, end='')
        return
    p = argparse.ArgumentParser(prog='herdr-run register')
    p.add_argument('name', nargs='?')
    p.add_argument('--project', default=str(cwd))
    p.add_argument('--repo', default='.')
    p.add_argument('--port', '-p', type=int)
    p.add_argument('--health', default='')
    p.add_argument('--label', default='')
    p.add_argument('--timeout', type=int, default=120)
    p.add_argument('--env-file', default='')
    for flag in ['env', 'input', 'output', 'require', 'login-env', 'secret-env']:
        p.add_argument('--'+flag, action='append', default=[])
    p.add_argument('--check')
    p.add_argument('--prepare')
    p.add_argument('--file')
    p.add_argument('--replace', action='store_true')
    args = p.parse_args(argv)
    if args.file:
        data = json.loads(sys.stdin.read() if args.file == '-' else Path(args.file).read_text())
        services = data.get('services', [])
    else:
        if not args.name or not command:
            raise recipes.RecipeError('Give a service name and command after --. See register --help.')
        details = []
        for values, secret in [(args.login_env, False), (args.secret_env, True)]:
            for pair in values:
                label, sep, key = pair.partition('=')
                if not sep or not key:
                    raise recipes.RecipeError('Login metadata uses Label=ENV_KEY')
                details.append(dict(label=label, env=key, secret=secret))
        services = [dict(name=args.name, repo=args.repo, port=args.port, start=command,
            health=args.health, label=args.label, timeout=args.timeout, env_file=args.env_file,
            env=dict(pair.split('=', 1) for pair in args.env), details=details,
            check=['sh', '-c', args.check] if args.check else [],
            prepare=['sh', '-c', args.prepare] if args.prepare else [],
            inputs=args.input, outputs=args.output, requires=args.require)]
    recipe = recipes.register(args.project, services, replace=args.replace)
    print(f"Registered {', '.join(s['name'] for s in services)} locally for {recipe.root}.")


def parse(argv):
    p = argparse.ArgumentParser(prog='herdr-run', add_help=False)
    p.add_argument('command', choices=['up','prepare','down','restart','status','logs','show'])
    p.add_argument('subject', nargs='?')
    p.add_argument('--project', help='canonical registered project root')
    p.add_argument('--checkout', action='append', default=[])
    p.add_argument('--workspace')
    p.add_argument('--from-herdr', action='store_true', help=argparse.SUPPRESS)
    p.add_argument('--if-running', action='store_true', help=argparse.SUPPRESS)
    p.add_argument('--generation', type=int, help=argparse.SUPPRESS)
    p.add_argument('--lines', type=int, default=80)
    p.add_argument('--json', action='store_true')
    return p.parse_args(argv)


def describe(entry):
    transition = entry.get('transition') or {}
    phase, target, running = transition.get('phase', 'ready'), transition.get('target'), entry.get('workspace')
    if running and phase == 'failed' and target != running:
        state = f'{running} · switch to {target} failed, {running} kept'
    elif running:
        state = f'{running} · {phase}'
    else:
        state = f'not running ({phase if transition else entry.get("desired")})'
    lines = [f'{Path(entry["project"]).name}: {state}']
    for service in entry['services']:
        lines.append(f'  {service["label"]:<16} {service["state"]:<9} {service["url"]}')
    if phase == 'failed' and transition.get('error'):
        lines.append('  last error: ' + transition['error'].splitlines()[0])
    return '\n'.join(lines)


def main(argv=None, environ=None, cwd=None, system=None, store=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    if not argv or argv[0] in ('-h','--help','help'):
        print(HELP, end='')
        return 0
    environ = os.environ if environ is None else environ
    cwd = Path(cwd or os.getcwd())
    stacks = Stacks(store or Store(default_root()), system or System())
    try:
        if argv[0] == 'register':
            registration(argv[1:], cwd)
            return 0
        if argv[0] == 'map-workspace':
            workspace_mapping(argv[1:], cwd)
            return 0
        args = parse(argv)
        if args.command == 'status':
            entries = stacks.status()
            print(json.dumps(entries) if args.json else '\n'.join(map(describe, entries)) or
                  'No preview stacks. See: herdr-run register --help')
            return 0
        folder = Path(args.subject) if args.subject and args.command in ('up','prepare','down') else cwd
        recipe = recipes.load(args.project or recipes.find_root(folder))
        if args.command == 'show':
            print(recipe.path.read_text())
            return 0
        overrides = dict(item.split('=',1) for item in args.checkout)
        if args.command == 'logs':
            print(stacks.logs(recipe, args.subject or '', args.lines), end='')
        elif args.command == 'down':
            stacks.down(recipe)
            print('Stopped.')
        elif args.command == 'restart':
            stacks.restart(recipe,args.subject)
            print(describe(next(e for e in stacks.status() if e['project'] == str(recipe.root))))
        else:
            target = target_for(recipe,folder.resolve(),overrides,args.workspace)
            path = None if args.from_herdr else recipes.tool_path(environ.get('PATH',''),[recipe.root])
            if args.command == 'prepare':
                path = path or stacks.store.read(stack_key(recipe.root)).get('tool_path')
                if not path:
                    raise StackError('Run herdr-run prepare from your terminal so it can locate your tools.')
                stacks.prepare(recipe,target,path)
                print(f'{target["workspace"]} is prepared.')
                return 0
            outcome = stacks.up(recipe,target,tool_path=path,if_running=args.if_running,generation=args.generation)
            print('The preview is not running; nothing to switch.' if outcome == 'idle' else
                  describe(next(e for e in stacks.status() if e['project'] == str(recipe.root))))
    except Superseded:
        print('Superseded by a newer request.')
    except (recipes.RecipeError,StackError,RuntimeError,OSError,ValueError) as error:
        print(f'herdr-run: {error}',file=sys.stderr)
        return 1
    return 0
