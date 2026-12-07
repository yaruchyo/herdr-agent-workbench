"""Per-service lifecycle and checkout selection on top of stack.py.

Each project's stack state remembers, per service, the selected checkout folder
(`selected`). Starting/stopping a service changes which services the stack's
target contains; selecting a repository's checkout (Herdr Worktrees or
`herdr-run switch`) updates `selected` for the services of that repository and
restarts only those that are running. Repository identity (Git's common
directory) decides ownership, so nested repositories and registrations match.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import recipe as recipes
from . import worktree  # puts the Branches/Worktrees helpers on sys.path
from .stack import Superseded, stack_key


def running(state):
    """Names of the services the stack currently wants running."""
    if state.get("desired") != "running":
        return []
    return list(((state.get("requested") or state.get("active") or {}).get("checkouts") or {}))


def primary_folder(recipe, service):
    return str((recipe.root / service.repo).resolve())


def link_shared_files(folders, registrations=None):
    """Best effort: give linked worktrees the primary's shared local files before
    they are served, including worktrees made outside Herdr. A failure leaves the
    checkout unchanged; preparation then reports what is missing. Returns
    warnings for --share data blocked by separate copies."""
    warnings = []
    for folder in dict.fromkeys(str(f) for f in folders):
        try:
            _, blocked = worktree.ensure_links(folder, registrations)
            if blocked:
                warnings.append(worktree.blocked_message(folder, blocked))
        except Exception:
            pass
    return warnings


class Previews:
    def __init__(self, stacks):
        self.stacks = stacks
        self.warnings = []

    def _path(self, recipe, tool_path):
        """The toolchain PATH is part of every launch spec: keep the saved one so a
        command from another terminal cannot restart unrelated running servers.
        The first terminal `up` records it."""
        return None if self.stacks.store.read(stack_key(recipe.root)).get("tool_path") else tool_path

    def _select(self, recipe, mapping):
        """Remember checkouts; return the stack state after the update."""
        def edit(state):
            state.setdefault("project", str(recipe.root))
            state["selected"] = {**state.get("selected", {}), **mapping}
        return self.stacks.store.change(stack_key(recipe.root), edit)

    def _target(self, recipe, state, names, label):
        selected = state.get("selected", {})
        services = {s.name: s for s in recipe.services}
        return {"workspace": label, "checkouts": {
            name: selected.get(name) if selected.get(name) and Path(selected[name]).is_dir()
            else primary_folder(recipe, services[name]) for name in names}}

    def start(self, recipe, names, tool_path=None, label=None):
        names = [recipe.service(n).name for n in names] or [s.name for s in recipe.services]
        state = self._select(recipe, {})
        wanted = list(dict.fromkeys([*running(state), *names]))
        target = self._target(recipe, state, wanted, label or self._label(recipe, state, wanted))
        self.warnings += link_shared_files(target["checkouts"].values())
        return self.stacks.up(recipe, target, tool_path=self._path(recipe, tool_path))

    def stop(self, recipe, names=()):
        state = self.stacks.store.read(stack_key(recipe.root))
        names = [recipe.service(n).name for n in names]
        remaining = [n for n in running(state) if names and n not in names]
        if not remaining:
            return self.stacks.down(recipe)
        return self.stacks.up(recipe, self._target(recipe, state, remaining, self._label(recipe, state, remaining)))

    def restart(self, recipe, name, tool_path=None):
        """Restart a running server; a stopped one is started."""
        if name not in running(self.stacks.store.read(stack_key(recipe.root))):
            return self.start(recipe, [name], tool_path)
        return self.stacks.restart(recipe, name)

    def restart_group(self, recipe, names, tool_path=None):
        """One activation: running members restart, stopped members start and
        other running servers are kept."""
        state = self._select(recipe, {})
        active = running(state)
        restarting = [n for n in names if n in active]
        if not restarting:
            return self.start(recipe, names, tool_path)
        wanted = list(dict.fromkeys([*active, *names]))
        target = self._target(recipe, state, wanted, self._label(recipe, state, wanted))
        self.warnings += link_shared_files(target["checkouts"].values())
        return self.stacks.up(recipe, target, tool_path=self._path(recipe, tool_path), force=restarting)

    def moving(self, recipe, mapping):
        """Running services whose folder this mapping changes."""
        state = self.stacks.store.read(stack_key(recipe.root))
        active, current = running(state), ((state.get("requested") or {}).get("checkouts") or {})
        return sorted(name for name, cwd in mapping.items() if name in active and current.get(name) != cwd)

    def select(self, recipe, mapping, label, generation=None, tool_path=None):
        """Record selected checkouts; restart only running services that move."""
        moving = self.moving(recipe, mapping)
        state = self._select(recipe, mapping)
        active = running(state)
        if not moving:
            return "unchanged" if active else "idle"
        target = self._target(recipe, state, active, label)
        self.warnings += link_shared_files(target["checkouts"].values())
        return self.stacks.up(recipe, target, tool_path=self._path(recipe, tool_path), if_running=True, generation=generation)

    def _label(self, recipe, state, names):
        """What the stack serves: the branch of a single feature checkout, else main."""
        branches = set()
        for name in names:
            cwd = (state.get("selected") or {}).get(name)
            if cwd and Path(cwd).resolve() != Path(primary_folder(recipe, recipe.service(name))):
                branches.add(branch_of(cwd))
        return branches.pop() if len(branches) == 1 else ", ".join(sorted(branches)) if branches else "main"

    def follow(self, label, members, generation=None, tool_path=None):
        """Apply a selection of exact checkouts: members [(git common dir, checkout)].
        Every registration whose services live in those repositories follows."""
        selected = {}
        for common, cwd in members:
            identity = recipes.git_identity(cwd)
            if not identity or str(identity[1]) != str(Path(common).resolve()) or identity[0] != Path(cwd).resolve():
                raise recipes.RecipeError(f"{cwd}: checkout changed; refresh Worktrees")
            selected[str(identity[1])] = identity[0]
        registrations = list(recipes.registrations())
        self.warnings += link_shared_files(selected.values(), registrations)
        results, identities = [], {}
        for recipe in registrations:
            mapping = {}
            for service in recipe.services:
                folder = (recipe.root / service.repo).resolve()
                if folder not in identities:
                    identities[folder] = recipes.git_identity(folder)
                identity = identities[folder]
                if identity and str(identity[1]) in selected:
                    mapping[service.name] = str(selected[str(identity[1])] / folder.relative_to(identity[0]))
            if not mapping:
                continue
            entry = {"project": str(recipe.root), "services": sorted(mapping), "restarted": self.moving(recipe, mapping)}
            try:
                entry["outcome"] = self.select(recipe, mapping, label, generation, tool_path)
            except Superseded:
                entry["outcome"] = "superseded"
            except Exception as error:  # reported per registration; others still switch
                entry.update(outcome="failed", error=str(error))
            results.append(entry)
        return results


def servers_using(folder):
    """Names of running servers whose checkout lies inside folder."""
    from .stack import Store, default_root
    store, folder, names = Store(default_root()), Path(folder).resolve(), []
    for recipe in recipes.registrations():
        state = store.read(stack_key(recipe.root))
        checkouts = (state.get("requested") or {}).get("checkouts") or {}
        names += [n for n in running(state) if checkouts.get(n) and Path(checkouts[n]).resolve().is_relative_to(folder)]
    return names


def branch_of(folder):
    import subprocess
    result = subprocess.run(["git", "-C", str(folder), "branch", "--show-current"], capture_output=True, text=True)
    return result.stdout.strip() or "detached"


PRIMARY_NAMES = ("main", "master", "primary")


def branch_members(project_recipes, branch):
    """[(common dir, checkout)] of every repository used by these registrations
    that has `branch` checked out; `main`/`master`/`primary` mean the originals."""
    from create_workspace import inventory
    members, seen = [], set()
    for recipe in project_recipes:
        for service in recipe.services:
            identity = recipes.git_identity(recipe.root / service.repo)
            if not identity or identity[1] in seen:
                continue
            seen.add(identity[1])
            trees = inventory(identity[0])
            primary = trees[0]
            if branch in PRIMARY_NAMES or primary["branch"] == branch:
                members.append((str(identity[1]), primary["path"]))
                continue
            match = [t for t in trees if t["branch"] == branch and not t.get("unavailable")]
            if match:
                members.append((str(identity[1]), match[0]["path"]))
    return members


def selection_path():
    return recipes.state_root() / "selection.json"


def publish_selection(project, branch, removed=()):
    """Tell Herdr which feature the servers now use, so its Worktrees selection,
    Project tree and Commit follow a command-line switch. With `removed`, Herdr
    only falls back if its selection used one of those removed checkouts."""
    import shutil
    import subprocess
    recipes.atomic_json(selection_path(), {"project": str(project), "branch": branch, "removed": list(removed),
                                           "at": int(time.time() * 1000)})
    if shutil.which("herdr-app"):
        subprocess.run(["herdr-app", "do", "workbench-nav.sync-selection"], capture_output=True, timeout=10)


def read_selection():
    try:
        return json.loads(selection_path().read_text())
    except (OSError, ValueError):
        return {}
