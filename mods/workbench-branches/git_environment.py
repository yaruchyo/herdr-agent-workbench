"""Resolve an SSH agent for GUI Git commands; never return the shell's other variables."""
import json
import os
from pathlib import Path
import shlex
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import uuid


def valid_socket(path):
    if not path or not os.path.isabs(path):
        return False
    try:
        info = os.stat(path)
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
            return False
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(0.5)
            client.connect(path)
        return True
    except (OSError, ValueError):
        return False


def agent_has_keys(path):
    if not valid_socket(path):
        return False
    try:
        return subprocess.run(['ssh-add', '-l'], env={**os.environ, 'SSH_AUTH_SOCK': path},
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=2).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def shell_socket(shell, timeout=15):
    # Resolve from the user's home, never from a checkout or repository-supplied script.
    name = Path(shell).name
    if name not in ('sh', 'bash', 'zsh', 'dash', 'ksh', 'fish') or not os.path.isabs(shell):
        raise ValueError('Unsupported login shell for Git environment discovery')
    marker = 'HERDR_GIT_ENV_' + uuid.uuid4().hex + ':'
    reader = 'import os,json; print(' + repr(marker) + '+json.dumps(os.environ.get("SSH_AUTH_SOCK","")))'
    command = shlex.quote(sys.executable) + ' -B -c ' + shlex.quote(reader)
    # A file bounds memory even if an rc script prints large amounts of output.
    with tempfile.TemporaryFile() as output:
        process = subprocess.Popen([shell, '-ilc', command], cwd=Path.home(),
                                   env={**os.environ, 'HERDR_ENVIRONMENT_READER': '1'},
                                   stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL,
                                   start_new_session=True)
        try:
            process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
            raise ValueError('Shell environment discovery timed out') from None
        output.seek(max(0, output.tell() - 65536))
        text = output.read().decode('utf-8', errors='replace')
    if process.returncode:
        raise ValueError('Shell environment discovery failed')
    for line in reversed(text.splitlines()):
        if line.startswith(marker):
            value = json.loads(line[len(marker):])
            return value if isinstance(value, str) else ''
    raise ValueError('Shell did not return an SSH-agent environment')


def resolve():
    if os.name != 'posix':
        return {'socket': None, 'warning': None}
    inherited = os.environ.get('SSH_AUTH_SOCK', '')
    # Preserve working/forwarded agents without starting another interactive shell.
    if agent_has_keys(inherited):
        return {'socket': inherited, 'warning': None}
    try:
        import pwd
        shell = os.environ.get('SHELL') or pwd.getpwuid(os.getuid()).pw_shell
        discovered = shell_socket(shell)
        if valid_socket(discovered):
            return {'socket': discovered, 'warning': None}
        return {'socket': None, 'warning': 'Shell has no available SSH agent; using the inherited Git environment.'}
    except (OSError, ValueError) as error:
        return {'socket': None, 'warning': str(error) + '; using the inherited Git environment.'}


if __name__ == '__main__':
    print(json.dumps(resolve()))
