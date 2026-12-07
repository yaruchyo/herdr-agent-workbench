"""`herdr-run worktree`: branch-named feature worktrees that share local files.

Creation and removal reuse the Branches/Worktrees panel helpers, so the CLI and
the interface produce identical checkouts at PROJECT/.worktrees/BRANCH/REPO.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

MODS = Path(__file__).resolve().parents[2]
for _mod in ('workbench-branches', 'workbench-worktrees'):
    if str(MODS / _mod) not in sys.path:
        sys.path.insert(0, str(MODS / _mod))

def git(cwd, *args):
    result = subprocess.run(['git', '--no-optional-locks', *args], cwd=cwd, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise ValueError(result.stderr.strip() or result.stdout.strip() or 'git failed')
    return result.stdout.rstrip('\n')


def primary_of(folder):
    """Primary checkout + identity of the repository containing folder."""
    folder = Path(folder).expanduser().resolve(strict=True)
    top = Path(git(folder, 'rev-parse', '--show-toplevel')).resolve()
    common = Path(git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir')).resolve()
    primary = Path(git(folder, 'worktree', 'list', '--porcelain').split('\n', 1)[0].removeprefix('worktree ')).resolve()
    return {'id': str(common), 'root': str(primary), 'name': primary.name, 'top': top}


def project_of(folder):
    """A folder inside a linked checkout stands for the same folder in its primary."""
    folder = Path(folder).expanduser().resolve()
    try:
        repo = primary_of(folder)
    except (ValueError, OSError):
        return folder
    return Path(repo['root']) / folder.relative_to(repo['top'])


def repositories(args, project, cwd):
    repos = [primary_of(project / path) for path in args.repo] if args.repo else [primary_of(cwd)]
    for repo in repos:
        repo.pop('top')
    return repos


def registered_layout(common, registrations):
    """Folders (relative to the repository root) of registered services in the
    repository with this Git common dir, their declared install outputs, and
    their --share paths (local data such as SQLite databases)."""
    from . import recipe as recipes
    folders, paths, shared = [''], [], []
    for recipe in registrations:
        for service in recipe.services:
            folder = (recipe.root / service.repo).resolve()
            owner = recipes.git_identity(folder)
            if not owner or str(owner[1]) != str(common):
                continue
            relative = folder.relative_to(owner[0]).as_posix()
            relative = '' if relative == '.' else relative
            folders.append(relative)
            paths += [(Path(relative) / output).as_posix() for output in service.outputs if '{' not in output]
            shared += [(Path(relative) / path).as_posix() for path in service.shared]
    return list(dict.fromkeys(folders)), paths, list(dict.fromkeys(shared))


def feature_repositories(args, project):
    """--repo when given; else every repository with a checkout of this feature
    under PROJECT/.worktrees/BRANCH (linked worktrees have a `.git` file)."""
    if args.repo:
        return repositories(args, project, args.cwd)
    folder = project / '.worktrees' / args.name
    found = sorted(p.parent for p in folder.rglob('.git') if p.is_file()) if folder.is_dir() else []
    if not found:
        raise ValueError(f'No worktrees for {args.name} under {folder}; pass --repo PATH')
    repos = [primary_of(path) for path in found]
    for repo in repos:
        repo.pop('top')
    return repos


def ensure_links(folder, registrations=None, extra=()):
    """Link the primary's shared local files into the linked worktree containing
    folder. Returns (linked, blocked): blocked --share paths exist in the worktree
    as separate copies and are never replaced automatically. A no-op (empty) for
    the primary checkout and for links already present."""
    from create_workspace import link_shared, inventory, blocked_links
    from . import recipe as recipes
    top = Path(git(folder, 'rev-parse', '--show-toplevel')).resolve()
    common = Path(git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir')).resolve()
    primary = Path(inventory(top)[0]['path']).resolve()
    if primary == top:
        return [], []
    folders, paths, shared = registered_layout(common, list(recipes.registrations()) if registrations is None else registrations)
    linked = link_shared(primary, top, [*paths, *shared, *extra], folders)
    return linked, blocked_links(primary, top, shared)


def blocked_message(folder, blocked):
    return (f"{folder}: separate copies block the shared {', '.join(blocked)}; this worktree does not "
            f"use the primary's data. To share, move the copies away (e.g. `mv data/crm.db data/crm.db.backup`), "
            f"then run `herdr-run worktree link`.")


def link(args, cwd):
    for folder in args.paths or [cwd]:
        linked, blocked = ensure_links(Path(folder).expanduser().resolve(), extra=args.link)
        print(f"{folder}: " + (('linked ' + ', '.join(linked)) if linked else 'nothing new to link'))
        if blocked:
            print(blocked_message(folder, blocked), file=sys.stderr)
        if linked:
            from .previews import servers_using
            top = Path(git(Path(folder).expanduser().resolve(), 'rev-parse', '--show-toplevel'))
            for name in servers_using(top):
                print(f"  {name} runs here and still uses the files it opened: herdr-run restart {name}")
    notify_herdr()
    return 0


def notify_herdr():
    if shutil.which('herdr-app'):
        subprocess.run(['herdr-app', 'do', 'workbench-nav.refresh-repositories'], capture_output=True, timeout=10)


def create(args, project):
    from create_workspace import create as create_workspace
    repos = repositories(args, project, args.cwd)
    request = {'root': str(project), 'name': args.name, 'repositories': repos, 'links': args.link}
    if args.base:
        request['from'] = {r['id']: args.base for r in repos}
    result = create_workspace(request)
    for member in result['members']:
        extra, blocked = ensure_links(member['cwd'])
        linked = [*member.get('linked', []), *extra]
        print(f"{member['name']} [{member['branch']}] {member['cwd']}")
        if linked:
            print('  shared with the primary: ' + ', '.join(linked))
        if blocked:
            print('  ' + blocked_message(member['cwd'], blocked), file=sys.stderr)
    for error in result['errors']:
        print('error: ' + error, file=sys.stderr)
    notify_herdr()
    return 1 if result['errors'] else 0


def listing(args, project):
    """--repo when given; else the repositories of the project's registered
    servers (plus the current folder's repository)."""
    from create_workspace import inventory
    from . import recipe as recipes
    repos = repositories(args, project, args.cwd)
    if not args.repo:
        for recipe in recipes.registrations():
            if recipe.root == project or recipe.root.is_relative_to(project):
                for service in recipe.services:
                    try:
                        repo = primary_of(recipe.root / service.repo)
                    except (ValueError, OSError):
                        continue
                    repo.pop('top')
                    repos.append(repo)
    for repo in {r['id']: r for r in repos}.values():
        print(repo['name'])
        for tree in inventory(repo['root']):
            changes = '?' if tree.get('unavailable') else len([line for line in git(tree['path'], 'status', '--porcelain').splitlines() if line])
            print(f"  {tree['branch']:<32} {changes:>4} changes  {tree['path']}")
    return 0


def remove(args, project):
    import delete_worktree
    from create_workspace import inventory
    members = []
    for repo in feature_repositories(args, project):
        trees = [t for t in inventory(repo['root']) if t['branch'] == args.name]
        if len(trees) != 1 or Path(trees[0]['path']).resolve() == Path(repo['root']):
            raise ValueError(f"{repo['name']}: no single linked worktree on branch {args.name}")
        members.append({'repository': repo['id'], 'root': repo['root'], 'name': repo['name'], 'cwd': trees[0]['path']})
    for member in members:
        merged = git(member['root'], 'branch', '--merged', 'HEAD', '--format=%(refname:short)').splitlines()
        if args.name not in merged and not args.discard:
            raise ValueError(f"{member['name']}: {args.name} is not merged into {Path(member['root']).name}'s current branch; use --discard to delete it anyway")
    # Servers running from this feature move back to the primary checkouts first;
    # servers of other repositories and stopped servers are not touched.
    from .previews import Previews, publish_selection
    from .stack import Stacks, Store, default_root
    from .system import System
    previews = Previews(Stacks(Store(default_root()), System()))
    for result in previews.follow('main', [(m['repository'], m['root']) for m in members]):
        if result.get('restarted'):
            print(f"{Path(result['project']).name}: moved {', '.join(result['restarted'])} back to main")
        if result['outcome'] == 'failed':
            raise ValueError(f"Could not move servers back to main: {result.get('error')}")
    folder = project / '.worktrees' / args.name
    request = {'members': members, 'workspaceRoot': str(folder), 'discard': args.discard}
    try:
        planned = delete_worktree.plan(request)
    except ValueError as error:
        if 'processes using this worktree' in str(error):
            raise ValueError(f"{error}. These are terminals/agents working inside the worktree: close them or "
                             f"move them out (cd elsewhere), then retry.") from error
        raise
    dirty = [m['name'] for m in planned if m['dirty']]
    if dirty and not args.discard:
        raise ValueError('Uncommitted changes in ' + ', '.join(dirty) + '; commit them or use --discard')
    results = delete_worktree.remove({**request, 'members': planned})
    failed = False
    for result in results:
        if result['ok']:
            root = next(m['root'] for m in members if m['repository'] == result['repository'])
            git(root, 'branch', '-D' if args.discard else '-d', '--', args.name)
            print(f"removed {result['name']}: {result['cwd']} and branch {args.name}")
        else:
            failed = True
            print(f"{result['name']}: {result['error']}", file=sys.stderr)
    # Prune only empty folders between removed checkouts and .worktrees, e.g. the
    # repo's parent folders and a branch prefix such as .worktrees/feature/.
    container = project / '.worktrees'
    for result in results:
        if not result['ok']:
            continue
        for parent in Path(result['cwd']).parents:
            if parent == container or not parent.is_relative_to(container):
                break
            try:
                parent.rmdir()
            except OSError:
                break
    removed = [r['cwd'] for r in results if r['ok']]
    if removed:
        publish_selection(project, 'main', removed)
    notify_herdr()
    return 1 if failed else 0


def main(argv, cwd):
    if not argv or argv[0] in ('-h', '--help', 'help'):
        from . import help as manual
        print(manual.text('worktrees'), end='')
        return 0
    p = argparse.ArgumentParser(prog='herdr-run worktree')
    p.add_argument('action', choices=['create', 'list', 'remove', 'link'])
    p.add_argument('name', nargs='?')
    p.add_argument('paths', nargs='*', help=argparse.SUPPRESS)
    p.add_argument('--project')
    p.add_argument('--repo', action='append', default=[])
    p.add_argument('--from', dest='base')
    p.add_argument('--link', action='append', default=[])
    p.add_argument('--discard', action='store_true')
    args = p.parse_args(argv)
    if args.action == 'link':
        args.paths = [p for p in [args.name, *args.paths] if p]
        return link(args, cwd)
    if args.action != 'list' and not args.name:
        raise ValueError(f'worktree {args.action} needs a branch name')
    args.cwd = project_of(cwd)
    if args.project:
        project = project_of(args.project)
    else:
        from . import recipe as recipes
        try:
            project = recipes.find_root(args.cwd)
        except recipes.RecipeError:
            project = args.cwd
    return {'create': create, 'list': listing, 'remove': remove}[args.action](args, project)
