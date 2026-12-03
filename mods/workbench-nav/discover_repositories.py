"""Read-only workspace Git discovery. The source is also sent to remote machines."""
import json
import os
import subprocess
import sys
import time
from urllib.parse import urlsplit, urlunsplit

SKIP = {".git", "node_modules", ".venv", "venv", "__pycache__", ".cache",
        ".pytest_cache", ".mypy_cache", ".ruff_cache", ".vercel", ".next",
        "dist", "build", "coverage", "vendor", ".tox", ".npm", ".yarn"}


def discover(folder, seconds=22, max_directories=50000):
    root = os.path.realpath(os.path.expanduser(folder))
    deadline = time.monotonic() + seconds
    warnings, repos, seen = [], {}, set()
    pending = [root]

    def git(path, *args, optional=False):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Discovery time limit reached; press Refresh to retry")
        result = subprocess.run(
            ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", *args],
            cwd=path, capture_output=True, text=True,
            timeout=min(5, remaining),
        )
        if result.returncode:
            if optional and result.returncode == 1:
                return ""
            raise ValueError(result.stderr.strip() or "Cannot read Git repository")
        return result.stdout

    def inspect(path):
        # Each field is read independently: paths containing newlines stay intact.
        top = git(path, "rev-parse", "--show-toplevel").removesuffix("\n")
        common = git(path, "rev-parse", "--path-format=absolute", "--git-common-dir").removesuffix("\n")
        common = os.path.realpath(common)
        if common in repos:
            return
        trees, current = [], None
        for field in git(path, "worktree", "list", "--porcelain", "-z").split("\0"):
            if field.startswith("worktree "):
                current = {"path": field[9:], "branch": "detached"}
                trees.append(current)
            elif current is not None:
                if field.startswith("branch "):
                    current["branch"] = field[7:].removeprefix("refs/heads/")
                elif field.startswith("HEAD "):
                    current["head"] = field[5:]
                elif field == "bare" or field.startswith("prunable"):
                    current["unavailable"] = True
                elif field.startswith("locked"):
                    current["locked"] = True
        trees = [t for t in trees if not t.get("unavailable") and os.path.isdir(t["path"])]
        if not trees:
            return
        # Prefer the main checkout when it belongs to this workspace. A linked
        # worktree can sort before its main checkout during filesystem traversal.
        if os.path.commonpath([root, trees[0]["path"]]) == root:
            top = trees[0]["path"]
        # Otherwise keep the checkout discovered here, not an external main.
        label = os.path.relpath(top, root)
        origin = git(path, "config", "--get", "remote.origin.url", optional=True).removesuffix("\n")
        # Origin labels are display data: strip embedded auth and query parameters.
        if "://" in origin:
            try:
                parts = urlsplit(origin)
                origin = urlunsplit((parts.scheme, parts.netloc.rsplit("@", 1)[-1], parts.path, "", ""))
            except ValueError:
                origin = ""
        repos[common] = {"id": common, "root": top,
                         "name": os.path.basename(top) if label == "." else label.replace(os.sep, "/"),
                         "worktrees": trees, "origin": origin}

    if not os.path.isdir(root):
        return {"root": root, "repositories": [], "warnings": ["Workspace directory is unavailable"], "complete": False}
    while pending:
        path = pending.pop()
        if time.monotonic() >= deadline or len(seen) >= max_directories:
            warnings.append("Discovery limit reached; some repositories may be missing")
            break
        if path in seen:
            continue
        seen.add(path)
        marker = os.path.join(path, ".git")
        if os.path.isdir(marker) or os.path.isfile(marker):
            try:
                inspect(path)
            except (OSError, ValueError, subprocess.TimeoutExpired, TimeoutError) as error:
                warnings.append(f"{path}: {error}")
        try:
            with os.scandir(path) as entries:
                children = sorted(entry.path for entry in entries
                                  if entry.name not in SKIP and entry.is_dir(follow_symlinks=False))
            pending.extend(reversed(children))
        except OSError as error:
            warnings.append(f"{path}: {error}")
    return {"root": root, "repositories": sorted(repos.values(), key=lambda r: (r["root"] != root, r["name"].casefold())),
            "warnings": warnings[:20], "complete": not warnings}


if __name__ == "__main__":
    print(json.dumps(discover(sys.argv[1]), ensure_ascii=True))
