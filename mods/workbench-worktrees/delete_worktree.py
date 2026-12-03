"""Inspect/confirm exact linked checkouts, then remove with git worktree remove.

Never remove branches, recursively clean workspace containers, or stop processes.
Every member is preflighted before any deletion; nested members go first.
"""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys


def git(root, *args, ok=(0,)):
    result = subprocess.run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', *args],
                            cwd=root, capture_output=True, timeout=60)
    if result.returncode not in ok:
        raise ValueError(result.stderr.decode(errors='replace').strip() or 'Git operation failed')
    return result.stdout


def inside(path, root):
    return path == root or root in path.parents


def trees(root):
    result = []
    for field in git(root, 'worktree', 'list', '--porcelain', '-z').decode().split('\0'):
        if field.startswith('worktree '):
            result.append({'path': field[9:]})
        elif result:
            key, _, value = field.partition(' ')
            if key:
                result[-1][key] = value or True
    return result


def processes(paths):
    """Processes with a cwd inside a target, including servers outside Herdr."""
    found = []
    if sys.platform == 'darwin':
        result = subprocess.run(['/usr/sbin/lsof', '-w', '-a', '-u', str(os.getuid()), '-d', 'cwd', '-Fpcn'],
                                capture_output=True, text=True, timeout=20)
        if result.returncode not in (0, 1) or result.returncode == 1 and not result.stdout:
            raise ValueError('Could not inspect running processes; try again after closing worktree terminals.')
        pid, name = None, ''
        entries = []
        for line in result.stdout.splitlines():
            if line.startswith('p'): pid = int(line[1:])
            elif line.startswith('c'): name = line[1:]
            elif line.startswith('n') and pid: entries.append((pid, name, line[1:]))
    elif sys.platform.startswith('linux'):
        entries = []
        for process in Path('/proc').iterdir():
            if not process.name.isdigit(): continue
            try:
                if process.stat().st_uid != os.getuid(): continue
                entries.append((int(process.name), (process/'comm').read_text().strip(), os.readlink(process/'cwd')))
            except FileNotFoundError: continue
            except PermissionError: raise ValueError('Cannot inspect process '+process.name+'; stop worktree processes first.')
    else:
        raise ValueError('Worktree deletion process checks require macOS or Linux.')
    for pid, name, cwd in entries:
        if pid != os.getpid() and any(inside(Path(cwd).resolve(), path) for path in paths):
            found.append({'pid': pid, 'name': name, 'cwd': cwd})
    return found


def inspect_member(member, paths):
    path = Path(member['cwd']).resolve(strict=True)
    root = Path(member['root']).resolve(strict=True)
    common = Path(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').decode().removesuffix('\n')).resolve()
    if str(common) != member['repository']:
        raise ValueError(member['name']+': repository identity changed')
    checkouts = trees(root)
    checkout = next((t for t in checkouts if Path(t['path']).resolve() == path), None)
    if not checkout or checkout.get('bare') or checkout.get('prunable'):
        raise ValueError(member['name']+': checkout is unavailable')
    if path == root or path == Path(checkouts[0]['path']).resolve():
        raise ValueError('Project/primary checkouts cannot be deleted')
    if checkout.get('locked'):
        raise ValueError(member['name']+': worktree is locked; unlock it explicitly first')
    own_common = Path(git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir').decode().removesuffix('\n')).resolve()
    top = Path(git(path, 'rev-parse', '--show-toplevel').decode().removesuffix('\n')).resolve()
    if own_common != common or top != path or not (path/'.git').is_file():
        raise ValueError(member['name']+': linked checkout identity changed')
    # Force removal must never erase another repository's only object database.
    # Registered child checkouts are preflighted and removed separately first.
    digest = hashlib.sha256()
    count = 0
    def inaccessible(error): raise error
    for directory, dirs, files in os.walk(path, followlinks=False, onerror=inaccessible):
        directory = Path(directory)
        if directory != path and ((directory/'.git').exists() or (directory/'.git').is_symlink() or
                                  (directory/'HEAD').is_file() and (directory/'objects').is_dir() and (directory/'refs').is_dir()):
            raise ValueError('Nested repository/submodule must be removed separately: '+str(directory))
        dirs[:] = sorted(d for d in dirs if d != '.git' and directory/d not in paths)
        for name in sorted(dirs + files):
            item = directory/name
            if item in paths: continue
            count += 1
            if count > 250000: raise ValueError('Checkout is too large to verify; remove generated files first')
            info = item.lstat()
            # Directory mtimes change when an included child checkout is removed.
            value = [str(item.relative_to(path)), info.st_mode]
            if not stat.S_ISDIR(info.st_mode):
                value += [info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]
            digest.update(json.dumps(value).encode())
    def own(data, offset=0):
        return b'\0'.join(value for value in data.split(b'\0') if value and
            not any(child != path and inside(path/os.fsdecode(value[offset:]).rstrip('/'), child) for child in paths))
    status = own(git(path, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'), 3)
    ignored = own(git(path, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z'))
    index = Path(git(path, 'rev-parse', '--path-format=absolute', '--git-path', 'index').decode().removesuffix('\n'))
    branch = git(path, 'symbolic-ref', '-q', 'HEAD', ok=(0, 1)).decode().strip()
    head = git(path, 'rev-parse', '--verify', 'HEAD').decode().strip()
    if not branch and not git(path, 'for-each-ref', '--contains', head, '--format=%(refname)'):
        raise ValueError(member['name']+': create a branch for the detached commit before deleting its checkout')
    for value in [status, ignored, index.read_bytes() if index.exists() else b'', branch.encode(), head.encode(), str(common).encode()]:
        digest.update(value)
    return {**member, 'cwd': str(path), 'root': str(root), 'branch': branch.removeprefix('refs/heads/') or 'detached',
            'head': head, 'dirty': len([f for f in status.split(b'\0') if f]),
            'ignored': len([f for f in ignored.split(b'\0') if f]), 'token': digest.hexdigest()}


def process_paths(request, members):
    paths = {Path(m['cwd']).resolve() for m in members}
    if request.get('workspaceRoot'):
        root = Path(request['workspaceRoot']).resolve()
        if all(inside(path, root) for path in paths) and not any(inside(Path(m['root']).resolve(), root) for m in members):
            paths.add(root)
    return paths


def plan(request):
    members = request['members']
    if not members: raise ValueError('No worktrees selected')
    paths = {Path(m['cwd']).resolve() for m in members}
    if len(paths) != len(members): raise ValueError('Duplicate checkout paths')
    inspected = [inspect_member(m, paths) for m in members]
    running = processes(process_paths(request, inspected))
    if running:
        raise ValueError('Stop or move processes using this worktree first: '+', '.join(f"{p['name']} (PID {p['pid']})" for p in running))
    return inspected


def remove(request):
    expected = {m['cwd']: m for m in request['members']}
    planned = plan(request)  # all repositories before the first mutation
    for member in planned:
        if member['token'] != expected[member['cwd']].get('token'):
            raise ValueError(member['name']+': files or checkout changed; reopen Delete Worktree to review them')
        if member['dirty'] and not request.get('discard'):
            raise ValueError('Confirm discarding uncommitted changes first')
    results = []
    paths = {Path(m['cwd']) for m in planned}
    for member in sorted(planned, key=lambda m: len(Path(m['cwd']).parts), reverse=True):
        try:
            current = inspect_member(member, paths)
            if current['token'] != member['token']:
                raise ValueError('Files changed during deletion; reopen Delete Worktree')
            if processes(process_paths(request, planned)): raise ValueError('A process started using this checkout; stop it first')
            git(member['root'], 'worktree', 'remove', *(['--force'] if member['dirty'] else []), '--', member['cwd'])
            results.append({'repository': member['repository'], 'cwd': member['cwd'], 'name': member['name'], 'ok': True})
        except Exception as error:
            results.append({'repository': member['repository'], 'cwd': member['cwd'], 'name': member['name'], 'ok': False, 'error': str(error)})
            break
    # Only remove an empty grouping folder, never other files beside the checkouts.
    if results and all(r['ok'] for r in results) and request.get('workspaceRoot'):
        folder = Path(request['workspaceRoot']).resolve()
        if all(inside(Path(m['cwd']), folder) for m in planned) and folder not in [Path(m['root']) for m in planned]:
            try: folder.rmdir()
            except OSError: pass
    return results


if __name__ == '__main__':
    try:
        request = json.loads(sys.argv[1])
        if request['action'] == 'plan': result = {'members': plan(request)}
        elif request['action'] == 'remove': result = {'results': remove(request)}
        else: raise ValueError('Unknown worktree deletion action')
        print(json.dumps({'ok': True, **result}))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
