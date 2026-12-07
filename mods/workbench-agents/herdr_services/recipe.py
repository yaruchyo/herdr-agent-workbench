"""Local service registrations, checkout resolution and preparation inputs.

Agents register existing commands and setup instructions; project files are not
required. Optional JSON import uses exactly the same schema, not a second loader.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
import fcntl
from dataclasses import asdict, dataclass, field
from pathlib import Path

def state_root():
    return Path(os.environ.get("HERDR_RUN_STATE") or os.path.expanduser("~/.local/state/herdr-run"))


def project_key(root):
    root = str(Path(root).resolve())
    slug = re.sub(r"[^a-z0-9]+", "-", os.path.basename(root).lower()).strip("-")[:20] or "project"
    return f"{slug}-{hashlib.sha1(root.encode()).hexdigest()[:8]}"


class RecipeError(Exception):
    pass


@dataclass(frozen=True)
class Service:
    name: str
    repo: str
    start: tuple
    port: int
    label: str = ""
    health: str = ""
    timeout: int = 120
    prepare: tuple = ()
    check: tuple = ()
    inputs: tuple = ()
    outputs: tuple = ()
    env_file: str = ""
    env: dict = field(default_factory=dict)
    requires: tuple = ()
    details: tuple = ()
    shared: tuple = ()
    group: str = ""

    @property
    def title(self):
        return self.label or self.name


@dataclass(frozen=True)
class Recipe:
    root: Path
    services: tuple = field(default_factory=tuple)

    @property
    def path(self):
        return registration_path(self.root)

    def service(self, name):
        for service in self.services:
            if service.name == name:
                return service
        raise RecipeError(f"{self.path} has no service {name!r}")

    def groups(self):
        """Group names in registration order."""
        return list(dict.fromkeys(s.group for s in self.services if s.group))

    def members(self, group):
        """Service names of a group (case-insensitive), in registration order."""
        names = [s.name for s in self.services if s.group and s.group.casefold() == group.strip().casefold()]
        if not names:
            known = ", ".join(self.groups()) or "none yet (herdr-run help register)"
            raise RecipeError(f"{self.root.name} has no server group {group!r}. Groups: {known}")
        return names


def _strings(value, where):
    if value is None:
        return ()
    if not isinstance(value, (list, tuple)) or not all(isinstance(item, str) and item for item in value):
        raise RecipeError(f"{where} must be a list of strings")
    return tuple(value)


def registration_path(root):
    return state_root() / "registrations" / f"{project_key(root)}.json"


def load(root):
    root = Path(root).resolve()
    path = registration_path(root)
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        raise RecipeError(f"No services registered for {root}. Run `herdr-run register --help`.") from None
    except json.JSONDecodeError as error:
        raise RecipeError(f"{path}: {error}") from None
    return validate(root, data)


def registrations():
    """Every locally registered project, including separately registered nested ones."""
    for path in sorted((state_root() / "registrations").glob("*.json")):
        try:
            data = json.loads(path.read_text())
            yield validate(Path(data["project"]).resolve(), data)
        except (OSError, KeyError, json.JSONDecodeError, RecipeError):
            continue


def git_identity(folder):
    """(checkout top level, shared .git directory) for folder, or None outside Git."""
    try:
        result = subprocess.run(["git", "--no-optional-locks", "-C", str(folder), "rev-parse",
                                 "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
                                capture_output=True, text=True, timeout=10)
    except OSError:
        return None
    if result.returncode:
        return None
    top, common = result.stdout.rstrip("\n").split("\n")
    return Path(top).resolve(), Path(common).resolve()


def validate(root, data):
    if not isinstance(data, dict) or not isinstance(data.get("services"), list):
        raise RecipeError("Registration must contain a services array")
    services, names, ports = [], set(), set()
    for index, raw in enumerate(data["services"]):
        where = f"services[{index}]"
        if not isinstance(raw, dict):
            raise RecipeError(f"{where} must be an object")
        name, repo, port = raw.get("name"), raw.get("repo"), raw.get("port")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name or ""):
            raise RecipeError(f"{where}.name must be a short lowercase id")
        if not isinstance(repo, str) or not repo or Path(repo).is_absolute() or ".." in Path(repo).parts:
            raise RecipeError(f"{where}.repo must be a folder relative to the workspace")
        if not isinstance(port, int) or not 0 < port < 65536:
            raise RecipeError(f"{where}.port must be a port number")
        if name in names or port in ports:
            raise RecipeError(f"{where}: duplicate name or port")
        names.add(name)
        ports.add(port)
        details = raw.get("details") or []
        if not isinstance(details, (list, tuple)) or not all(isinstance(d, dict) and d.get("label") and (d.get("env") or d.get("value")) for d in details):
            raise RecipeError(f"{where}.details entries need a label and an env or value")
        start = _strings(raw.get("start"), f"{where}.start")
        if not start:
            raise RecipeError(f"{where}.start is required")
        if raw.get("prepare") and not raw.get("outputs"):
            raise RecipeError(f"{where}.outputs must name what prepare creates")
        env = raw.get("env", {})
        if not isinstance(env, dict) or not all(isinstance(k, str) and isinstance(v, str) for k,v in env.items()):
            raise RecipeError(f"{where}.env must map variable names to strings")
        if not isinstance(raw.get("env_file", ""), str):
            raise RecipeError(f"{where}.env_file must be a path")
        if int(raw.get("timeout", 120)) <= 0:
            raise RecipeError(f"{where}.timeout must be positive")
        if raw.get("health") and not raw["health"].startswith(("http://", "https://")):
            raise RecipeError(f"{where}.health must be an HTTP URL")
        shared = _strings(raw.get("shared"), f"{where}.shared")
        if any(Path(path).is_absolute() or ".." in Path(path).parts for path in shared):
            raise RecipeError(f"{where}.shared paths must be relative to the service folder")
        group = raw.get("group") or ""
        if not isinstance(group, str) or len(group.strip()) > 40 or any(c in group for c in "\r\n\t"):
            raise RecipeError(f"{where}.group must be a short name (40 characters at most)")
        services.append(Service(
            name=name, repo=repo.rstrip("/"), start=start, port=port, label=raw.get("label", ""),
            health=raw.get("health", ""), timeout=int(raw.get("timeout", 120)),
            prepare=_strings(raw.get("prepare"), f"{where}.prepare"), inputs=_strings(raw.get("inputs"), f"{where}.inputs"),
            check=_strings(raw.get("check"), f"{where}.check"), outputs=_strings(raw.get("outputs"), f"{where}.outputs"),
            env_file=raw.get("env_file", ""), env=raw.get("env", {}),
            requires=_strings(raw.get("requires"), f"{where}.requires"), details=tuple(details), shared=shared,
            group=group.strip()))
    if not services:
        raise RecipeError("Register at least one service")
    return Recipe(root=Path(root).resolve(), services=tuple(services))


def register(root, services, replace=False):
    """Merge named services atomically. Omitted services stay registered."""
    root = Path(root).resolve()
    path = registration_path(root)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(path.with_suffix(".lock"), "a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current = load(root) if path.exists() else None
        previous = [] if replace or current is None else [asdict(s) for s in current.services]
        by_name = {s["name"]: s for s in previous}
        for service in services:
            if not isinstance(service, dict) or "name" not in service:
                raise RecipeError("Each service needs a name")
            by_name[service["name"]] = service
        recipe = validate(root, {"services": list(by_name.values())})
        atomic_json(path, {"version": 1, "project": str(root), "services": [asdict(s) for s in recipe.services]})
        return recipe


def unregister(root, names):
    """Remove named services; the registration file goes when none remain."""
    root = Path(root).resolve()
    path = registration_path(root)
    with open(path.with_suffix(".lock"), "a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current = load(root)
        unknown = set(names) - {s.name for s in current.services}
        if unknown:
            raise RecipeError(f"{root} has no service {', '.join(sorted(unknown))}")
        remaining = [asdict(s) for s in current.services if s.name not in names]
        if remaining:
            atomic_json(path, {"version": 1, "project": str(root), "services": remaining})
        else:
            path.unlink()



def atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix=".registration-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(data, stream, indent=2)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def find_root(start):
    """Nearest registered project, including an external Git worktree's anchor."""
    start = Path(start).resolve()
    for folder in (start, *start.parents):
        if registration_path(folder).is_file():
            return folder
    # A linked worktree may live outside the project; its common .git does not.
    git = subprocess.run(["git", "-C", str(start), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                         capture_output=True, text=True)
    if git.returncode == 0:
        common = Path(git.stdout.strip()).parent
        for folder in (common, *common.parents):
            if registration_path(folder).is_file():
                return folder
    raise RecipeError(f"No registered project for {start}. See: herdr-run register --help")



def checkouts(recipe, root=None):
    """Service name -> service folder below root (default: the primary project)."""
    return {s.name: str((Path(root or recipe.root) / s.repo).resolve()) for s in recipe.services}


def fingerprint(service, folder, tool_path=""):
    """Changes when the dependency inputs or the preparation command change."""
    digest = hashlib.sha256(json.dumps(service.prepare).encode())
    digest.update(json.dumps(service.check).encode())
    digest.update(tool_path.encode())
    for name in service.inputs:
        path = Path(folder) / name
        digest.update(name.encode() + b"\0" + (path.read_bytes() if path.is_file() else b"<missing>") + b"\0")
    return digest.hexdigest()


def read_env(folder, files):
    values = {}
    for name in files:
        path = Path(folder) / name
        if not path.is_file():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.removeprefix("export ").strip()
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            values[key] = value
    return values


def expand(value, project, folder):
    return value.replace("{project}", str(project)).replace("{checkout}", str(folder))


def env_path(service, project, folder):
    """The service's env file; a relative path is relative to its service folder."""
    return Path(folder) / expand(service.env_file, project, folder)


def details(service, folder, project=None):
    """Login details for the UI, read from the checkout's own local env files."""
    env = read_env(folder, [expand(service.env_file, project or folder, folder)] if service.env_file else [".env"])
    result = []
    for item in service.details:
        value = item.get("value") if "value" in item else env.get(item["env"], "")
        if value:
            result.append({"label": item["label"], "value": value, "secret": bool(item.get("secret"))})
    return result


def tool_path(path, roots=()):
    """PATH without entries that belong to one checkout (an activated venv, node_modules/.bin)."""
    keep = []
    for entry in (path or "").split(os.pathsep):
        if not entry or "/.venv/" in entry + "/" or "/node_modules/" in entry + "/":
            continue
        if any(entry == str(root) or entry.startswith(str(root) + "/") for root in roots):
            continue
        if entry not in keep:
            keep.append(entry)
    return os.pathsep.join(keep)
