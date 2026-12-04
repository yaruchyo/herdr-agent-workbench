"""Everything herdr-run needs from the machine: hc terminals, ports, HTTP and subprocesses."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import urllib.error
import urllib.request

LABEL = "herdr.service"


class CoreError(RuntimeError):
    def __init__(self, message, kind=None):
        super().__init__(message)
        self.kind = kind


class System:
    def __init__(self, hc=None):
        self.hc = hc or shutil.which("hc") or os.path.expanduser("~/.local/bin/hc")

    def _hc(self, command, *args):
        # --json belongs to hc; anything after "--" belongs to the service.
        result = subprocess.run([self.hc, command, "--json", *args], capture_output=True, text=True)
        try:
            data = json.loads(result.stdout or result.stderr or "null")
        except json.JSONDecodeError:
            data = None
        error = data.get("error") if isinstance(data, dict) else None
        if result.returncode or error:
            message = error.get("message") if isinstance(error, dict) else (result.stderr or result.stdout)
            raise CoreError(str(message).strip(), error.get("kind") if isinstance(error, dict) else None)
        return data

    def find(self, name):
        """The newest terminal with this name, live or finished."""
        try:
            return self._hc("get", name)
        except CoreError as error:
            if error.kind == "not_found":
                return None
            raise

    def launch(self, name, cwd, argv, path, label, env=None):
        """A hidden terminal that outlives its caller; only the toolchain PATH is passed on."""
        return self._hc("run", "--bg", "--no-parent", "--name", name, "--cwd", cwd, "--label", f"{LABEL}={label}",
                        "--", "/usr/bin/env", f"PATH={path}",
                        *[f"{key}={value}" for key, value in (env or {}).items()], *argv)["address"]

    def stop(self, address):
        self._hc("kill", address)

    def clear(self, name):
        """Remove finished runs so the name shows only the current one."""
        for _ in range(20):
            terminal = self.find(name)
            if not terminal or terminal.get("state") == "live":
                return
            self._hc("rm", terminal["address"])

    def logs(self, address, lines):
        return subprocess.run([self.hc, "read", address, "--lines", str(lines)], capture_output=True, text=True).stdout

    def run(self, argv, cwd, path, timeout):
        """Preparation commands: non-interactive, toolchain PATH, output kept for errors."""
        env = {**os.environ, "PATH": path, "CI": "1", "npm_config_yes": "false"}
        for key in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH", "UV_PROJECT_ENVIRONMENT", "CONDA_PREFIX"):
            env.pop(key, None)
        try:
            result = subprocess.run(list(argv), cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                    capture_output=True, text=True, timeout=timeout)
        except FileNotFoundError as error:
            return 127, str(error)
        except subprocess.TimeoutExpired:
            return 124, f"timed out after {timeout}s"
        return result.returncode, (result.stdout + result.stderr)

    def http_ok(self, url, timeout=2):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                return 200 <= response.status < 400
        except (urllib.error.URLError, OSError, ValueError):
            return False

    def snapshot(self, names):
        """One process table and listener scan shared by all services this cycle."""
        terminals = {name: self.find(name) for name in names}
        parents = {}
        for line in subprocess.run(["/bin/ps", "-axo", "pid=,ppid="], capture_output=True, text=True).stdout.splitlines():
            parts = line.split()
            if len(parts) == 2:
                parents[int(parts[0])] = int(parts[1])
        result = subprocess.run(["/usr/sbin/lsof", "-nP", "-w", "-iTCP", "-sTCP:LISTEN", "-Fpn"],
                                capture_output=True, text=True)
        if result.returncode not in (0, 1):
            raise RuntimeError(result.stderr.strip() or "Could not inspect listeners")
        listeners, pid = {}, None
        for line in result.stdout.splitlines():
            if line.startswith("p"):
                pid = int(line[1:])
            elif line.startswith("n") and pid:
                port = line.rsplit(":", 1)[-1]
                if port.isdigit():
                    listeners.setdefault(int(port), set()).add(pid)
        return Snapshot(terminals, parents, listeners)


class Snapshot:
    def __init__(self, terminals, parents, listeners):
        self.terminals, self.parents, self.listeners = terminals, parents, listeners

    def owns(self, name, port):
        terminal = self.terminals.get(name)
        if not terminal or terminal.get("state") != "live":
            return False
        root = terminal["pid"]
        listeners = self.listeners.get(port, ())
        if not listeners:
            return False
        for pid in listeners:
            seen = set()
            while pid and pid not in seen:
                if pid == root:
                    break
                seen.add(pid)
                pid = self.parents.get(pid)
            if pid != root:
                return False
        return True
