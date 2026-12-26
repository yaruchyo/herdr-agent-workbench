"""Worktree-scoped, compare-before-write change editing for Herdr.

Invoked via python3 -c with a small JSON request. Original bytes never travel in
argv. Undo records live outside the repository, private to the current user.
"""
import base64
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import uuid

LIMIT = 1024 * 1024


def git(*args, data=None, env=None, ok=(0,)):
    p = subprocess.run(["git", "--no-optional-locks", "--literal-pathspecs",
                        "-c", "core.fsmonitor=false", *args], input=data,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if p.returncode not in ok:
        raise ValueError(p.stderr.decode("utf-8", "replace").strip() or "Git command failed")
    return p.stdout


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_path(name):
    p = Path(name)
    if p.is_absolute() or not p.parts or any(x in ("..", ".git") for x in p.parts):
        raise ValueError("Invalid repository-relative path")
    here = Path.cwd()
    for part in p.parts:
        here /= part
        if here.is_symlink():
            raise ValueError("Symbolic links are not editable in this diff")
    return p


def image(data, mode):
    if data is None:
        return None
    if len(data) > LIMIT:
        raise ValueError("File exceeds the 1 MiB interactive editing limit")
    text = data.decode("utf-8")
    if "\0" in text:
        raise ValueError("Binary files are not editable in this diff")
    return {"text": text, "mode": mode}


def blob(entry):
    if entry is None:
        return None
    mode, oid = entry
    if mode not in ("100644", "100755"):
        raise ValueError("Only regular text files are editable in this diff")
    size = int(git("cat-file", "-s", oid))
    if size > LIMIT:
        raise ValueError("File exceeds the 1 MiB interactive editing limit")
    return image(git("cat-file", "blob", oid), mode)


def snapshot(name):
    path = safe_path(name)
    head = git("rev-parse", "--verify", "-q", "HEAD", ok=(0, 1)).decode().strip()
    branch = git("symbolic-ref", "-q", "HEAD", ok=(0, 1)).decode().strip()
    entry = git("ls-files", "--stage", "-z", "--", name).split(b"\0")
    entries = [x for x in entry if x]
    if len(entries) > 1:
        raise ValueError("Resolve this file's merge conflicts before using rollback")
    index_entry = None
    if entries:
        mode, oid, stage = entries[0].split(b"\t", 1)[0].decode().split()
        if stage != "0":
            raise ValueError("Resolve this file's merge conflicts before using rollback")
        index_entry = (mode, oid)
    base_entry = None
    if head:
        tree = git("ls-tree", "-z", head, "--", name).split(b"\0")[0]
        if tree:
            mode, kind, oid = tree.split(b"\t", 1)[0].decode().split()
            if kind != "blob":
                raise ValueError("Submodules are not editable in this diff")
            base_entry = (mode, oid)
    work = None
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Only regular files are editable in this diff")
        if info.st_size > LIMIT:
            raise ValueError("File exceeds the 1 MiB interactive editing limit")
        work = image(path.read_bytes(), "100755" if info.st_mode & 0o111 else "100644")
        work["permissions"] = stat.S_IMODE(info.st_mode)
    result = {"path": name, "head": head, "branch": branch,
              "base": blob(base_entry), "index": blob(index_entry), "work": work,
              "indexEntry": index_entry}
    result["token"] = snapshot_token(result)
    return result


def snapshot_token(value):
    return digest(json.dumps({k: v for k, v in value.items() if k != "token"}, ensure_ascii=True, sort_keys=True).encode())


def lines(img):
    # Split ONLY on LF: str.splitlines also splits source-code control characters.
    text = img["text"] if img else ""
    return re.findall(r"[^\n]*\n|[^\n]+$", text)


def changes(base, target):
    return [(a, b, c, d) for tag, a, b, c, d in
            difflib.SequenceMatcher(None, lines(base), lines(target), autojunk=False).get_opcodes()
            if tag != "equal"]


def view(s, staged=False):
    target = s["index"] if staged else s["work"]
    before, after = lines(s["base"]), lines(target)
    patch = []
    for line in difflib.unified_diff(before, after, fromfile="a", tofile="b", n=3):
        if line.endswith("\n"):
            patch.append(line[:-1])
        else:
            patch.extend([line, "\\ No newline at end of file"])
    return {"path": s["path"], "token": s["token"], "head": s["head"],
            "lines": patch[2:] if patch else [], "oldText": "".join(before), "newText": "".join(after),
            "editable": not staged and target is not None,
            "staged": s["index"] != s["base"],
            "blocks": [{"id": str(i), "oldStart": a, "oldCount": b-a, "newStart": c, "newCount": d-c}
                       for i, (a, b, c, d) in enumerate(changes(s["base"], target))]}


def same_work(name, expected):
    path = safe_path(name)
    if expected is None:
        return not path.exists()
    if not path.is_file():
        return False
    return (path.read_bytes() == expected["text"].encode("utf-8") and
            stat.S_IMODE(path.stat().st_mode) == expected.get("permissions", int(expected["mode"][-3:], 8)))


def write_work(name, expected, target):
    path = safe_path(name)
    if not same_work(name, expected):
        raise ValueError("File changed since the diff was loaded. Refresh and review it again.")
    if target is None:
        if path.exists():
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".herdr-edit-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(target["text"].encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, target.get("permissions", int(target["mode"][-3:], 8)))
        if not same_work(name, expected):
            raise ValueError("File changed during the operation. Refresh and review it again.")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def revert_block(s, block_id):
    blocks = changes(s["base"], s["work"])
    a, b, c, d = blocks[int(block_id)]
    original, current = lines(s["base"]), lines(s["work"])
    work = dict(s["work"] or s["base"] or {"mode": "100644"})
    work["text"] = "".join(current[:c] + original[a:b] + current[d:])
    # Remove only staged edits in this base range. Unrelated staged hunks keep
    # their original bytes. An overlapping larger staged edit is ambiguous.
    staged_lines = lines(s["index"])
    remove = []
    for x, y, u, v in changes(s["base"], s["index"]):
        overlap = (x == y == a if a == b else
                   (a <= x < b if x == y else max(a, x) < min(b, y)))
        if a == b and x <= a < y:
            overlap = True
        if not overlap:
            continue
        if not (a <= x and y <= b):
            raise ValueError("This block overlaps a larger staged edit. Unstage this file, then revert the block.")
        remove.append((x, y, u, v))
    for x, y, u, v in reversed(remove):
        staged_lines[u:v] = original[x:y]
    index = s["index"]
    if remove:
        index = {"text": "".join(staged_lines), "mode": (s["index"] or s["base"])["mode"]}
        if s["base"] is None and not index["text"]:
            index = None
    return {"work": work, "index": index}


def cache_dir():
    folder = Path.home() / ".cache" / "herdr-workbench-changes" / digest(str(Path.cwd()).encode())[:24]
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(folder, 0o700)
    return folder


def save_record(record, record_id=None):
    name = record_id or uuid.uuid4().hex
    folder = cache_dir()
    fd, temp = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(record, f)
        os.replace(temp, folder / (name + ".json"))
    finally:
        if os.path.exists(temp):
            os.unlink(temp)
    for old in sorted(folder.glob("*.json"), key=lambda p: p.stat().st_mtime)[:-100]:
        old.unlink()
    return name


def mutate(request):
    operation = request["action"]
    prior = None
    if operation in ("undo", "redo"):
        record_id = request["record"]
        if not re.fullmatch(r"[0-9a-f]{32}", record_id):
            raise ValueError("Invalid undo record")
        prior = json.loads((cache_dir() / (record_id + ".json")).read_text())
        expected = prior["after"] if operation == "undo" else prior["before"]
        targets = prior["before"] if operation == "undo" else prior["after"]
        requests = [{"path": s["path"], "token": s["token"]} for s in expected]
    else:
        requests = request["files"]
    if not requests or len({f["path"] for f in requests}) != len(requests):
        raise ValueError("Choose distinct files to edit")
    # Lock the actual worktree index, never the common/main checkout's index.
    index_path = Path(git("rev-parse", "--path-format=absolute", "--git-path", "index").decode().strip())
    lock = Path(str(index_path) + ".lock")
    fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    owns_lock = True
    committed = False
    temp_index = None
    applied = []
    before = []
    record_id = None
    try:
        before = [snapshot(f["path"]) for f in requests]
        if any(s["token"] != f["token"] for s, f in zip(before, requests)):
            raise ValueError("File, staged content, or branch changed since review. Refresh and review again.")
        if sum(len(json.dumps(s)) for s in before) > 6 * LIMIT:
            raise ValueError("Select fewer files for this rollback")
        if prior is None:
            targets = []
            for s, f in zip(before, requests):
                if operation == "revert":
                    targets.append(revert_block(s, f["block"]))
                elif operation == "rollback":
                    # Added files become unversioned; retain their local copies.
                    target = dict(s["base"]) if s["base"] else s["work"]
                    if target and s["work"]:
                        target = {**target, "permissions": (s["work"].get("permissions", 0o644) & ~0o111) | (0o111 if target["mode"] == "100755" else 0)}
                    targets.append({"work": target, "index": s["base"]})
                else:
                    raise ValueError("Unknown edit action")
        record_id = save_record({"before": before, "targets": targets, "state": "prepared"})
        index_changed = any(s["index"] != t["index"] for s, t in zip(before, targets))
        if index_changed:
            temp_fd, temp_index = tempfile.mkstemp(prefix="herdr-index-", dir=index_path.parent)
            os.close(temp_fd)
            if index_path.exists():
                Path(temp_index).write_bytes(index_path.read_bytes())
            else:
                os.unlink(temp_index)
            env = {**os.environ, "GIT_INDEX_FILE": temp_index}
            for s, target in zip(before, targets):
                if s["index"] == target["index"]:
                    continue
                if target["index"] is None:
                    git("update-index", "--force-remove", "--", s["path"], env=env)
                else:
                    obj = target["index"]
                    oid = git("hash-object", "-w", "--stdin", data=obj["text"].encode()).decode().strip()
                    git("update-index", "--add", "--cacheinfo", obj["mode"], oid, s["path"], env=env)
        for s in before:
            if snapshot(s["path"])["token"] != s["token"]:
                raise ValueError("Repository changed during this operation. Refresh and review again.")
        for s, target in zip(before, targets):
            if s["work"] != target["work"]:
                write_work(s["path"], s["work"], target["work"])
                applied.append((s, target))
        if index_changed:
            with os.fdopen(fd, "wb") as f:
                fd = None
                f.write(Path(temp_index).read_bytes())
                f.flush()
                os.fsync(f.fileno())
            os.replace(lock, index_path)
            owns_lock = False
        committed = True
        # Record only the state WE wrote. A concurrent agent edit immediately
        # after our replace must not become part of the undo baseline.
        after = []
        for s, target in zip(before, targets):
            work = dict(target["work"]) if target["work"] is not None else None
            if work is not None:
                work["permissions"] = work.get("permissions", int(work["mode"][-3:], 8))
            index = target["index"]
            entry = None if index is None else (index["mode"], git("hash-object", "--stdin", data=index["text"].encode()).decode().strip())
            value = {**s, "work": work, "index": index, "indexEntry": entry}
            value["token"] = snapshot_token(value)
            after.append(value)
        save_record({"before": before, "after": after, "state": "complete"}, record_id)
        return {"ok": True, "record": record_id, "paths": [s["path"] for s in after]}
    except Exception:
        # Restore only files that still equal what this operation just wrote.
        if not committed:
            for s, target in reversed(applied):
                if same_work(s["path"], target["work"]):
                    write_work(s["path"], target["work"], s["work"])
        raise
    finally:
        if fd is not None:
            os.close(fd)
        if owns_lock and lock.exists():
            lock.unlink()
        if temp_index and os.path.exists(temp_index):
            os.unlink(temp_index)


def main(request):
    root = git("rev-parse", "--show-toplevel").decode().strip()
    if Path(root).resolve() != Path.cwd().resolve():
        raise ValueError("Operation must run at the selected worktree root")
    if request["action"] == "snapshot":
        return {"ok": True, **view(snapshot(request["path"]), request.get("staged", False))}
    if request["action"] == "prepare":
        files = []
        for path in request["paths"]:
            state = snapshot(path)
            if request.get("checked"):
                work = state["work"]
                image_on_disk = {k: work[k] for k in ("text", "mode")} if work else None
                if state["index"] == state["base"] or state["index"] != image_on_disk:
                    raise ValueError(f"{path} is no longer fully staged. Refresh and review again.")
            files.append({"path": path, "token": state["token"]})
        return {"ok": True, "files": files}
    return mutate(request)


if __name__ == "__main__":
    try:
        print(json.dumps(main(json.loads(sys.argv[1])), ensure_ascii=True))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
