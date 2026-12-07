"""One preview stack per registered project. A target names the services that
should run and the checkout folder of each; services absent from it are stopped.
Prepare once, launch changed services together, observe the same health contract
everywhere, recover the last working launch. hc owns processes; this module owns
only transitions between targets. previews.py decides what a target contains.
"""
from __future__ import annotations

import contextlib
import fcntl
import hashlib
import json
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import recipe as recipes

class StackError(Exception):
    def __init__(self, message, service=None):
        super().__init__(message)
        self.service = service


class Superseded(Exception):
    pass


def default_root():
    return recipes.state_root() / "stacks"


def stack_key(root):
    return recipes.project_key(root)


def terminal_name(key, service):
    # Include project identity: different projects named alike cannot share terminals.
    return f"{key[-8:]}-{service.name}"[:32]


class Store:
    def __init__(self, root):
        self.root = Path(root)

    def read(self, key):
        try:
            return json.loads((self.root / f"{key}.json").read_text())
        except FileNotFoundError:
            return {}

    @contextlib.contextmanager
    def lock(self, key, kind):
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        with open(self.root / f"{key}.{kind}.lock", "a+") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)

    def change(self, key, edit):
        """All read/modify/write operations share this short state lock."""
        with self.lock(key, "state"):
            state = self.read(key)
            edit(state)
            fd, name = tempfile.mkstemp(prefix=f".{key}-", dir=self.root)
            try:
                with os.fdopen(fd, "w") as handle:
                    json.dump(state, handle, indent=2)
                os.replace(name, self.root / f"{key}.json")
            finally:
                if os.path.exists(name):
                    os.unlink(name)
            return state

    def update(self, key, **changes):
        return self.change(key, lambda state: state.update(changes))

    def keys(self):
        return sorted(p.stem for p in self.root.glob("*.json")) if self.root.is_dir() else []


class Stacks:
    def __init__(self, store, system, clock=time.monotonic, sleep=time.sleep):
        self.store, self.system, self.clock, self.sleep = store, system, clock, sleep

    def _request(self, recipe, target, path=None, if_running=False, generation=None, stop=False):
        key = stack_key(recipe.root)

        def edit(state):
            if if_running and state.get("desired") != "running":
                return
            if generation is not None and generation <= state.get("generation", 0):
                raise Superseded()
            state.update(project=str(recipe.root), sequence=state.get("sequence", 0) + 1,
                         requested=target, desired="stopped" if stop else "running")
            if generation is not None:
                state["generation"] = generation
            if path:
                state["tool_path"] = path

        state = self.store.change(key, edit)
        return key, state

    def up(self, recipe, target, tool_path=None, if_running=False, force=False, generation=None):
        key, state = self._request(recipe, target, tool_path, if_running, generation)
        if if_running and state.get("desired") != "running":
            return "idle"
        path = state.get("tool_path")
        if not path:
            raise StackError("Run `herdr-run up` once from a terminal so Herdr knows your tools (PATH).")
        return self._activate(recipe, key, state["sequence"], target, path, force)

    def _activate(self, recipe, key, request, target, path, force=False):
        with self.store.lock(key, "operation"):
            self._current(key, request)
            previous = self.store.read(key).get("active") or self.store.read(key).get("last_good")
            start = self.clock()
            timings = {}
            self._phase(key, "preparing", target)
            try:
                self.prepare(recipe, target, path, lambda: self._current(key, request))
                runs = self._runs(recipe, key, target, path)
                timings["prepare"] = round(self.clock() - start, 3)
                self._current(key, request)
                observed = self._observe(runs)
                old = (previous or {}).get("runs", {})
                active = {**target, "runs": runs}

                def publish(state):
                    if state.get("sequence") != request or state.get("desired") != "running":
                        raise Superseded()
                    state.update(active=active, last_good=active, launching=None, failed_launch=None,
                        transition={"phase": "ready", "target": target["workspace"], "timings": timings})

                # force: True (all), one service name, or a collection of names.
                forced = {force} if isinstance(force, str) else set(force or ()) if force is not True else set(runs)
                changed = {name: run for name, run in runs.items()
                           if name in forced or run != old.get(name) or observed[name]["state"] != "ready"}
                removed = {name: run for name, run in old.items() if name not in runs}
                if not changed and not removed:
                    timings["total"] = round(self.clock() - start, 3)
                    self.store.change(key, publish)
                    return "unchanged"
                self._ports_available(runs)
            except Superseded:
                raise
            except Exception as error:
                self._phase(key, "failed", target, error=str(error), service=getattr(error, "service", None))
                raise StackError(str(error), getattr(error, "service", None)) from error

            self._current(key, request)
            self.store.update(key, active=None, launching={**target, "runs": runs})
            self._phase(key, "switching", target)
            try:
                # Stop changed processes only; reuse unchanged services/infrastructure.
                shutdown = {**{n: old.get(n, r) for n, r in changed.items()}, **removed}
                before = self.clock()
                self._stop(shutdown)
                timings["stop"] = round(self.clock() - before, 3)
                self._current(key, request)
                before = self.clock()
                self._start(changed, lambda: self._current(key, request))
                timings["start_and_ready"] = round(self.clock() - before, 3)
                self._current(key, request)
            except Exception as error:
                self._stop(changed)
                restored, message = None, str(error)
                # A newer selection starts next; Stop must never trigger a rollback restart.
                if not isinstance(error, Superseded) and previous and old:
                    self._phase(key, "recovering", target, error=message)
                    try:
                        self._current(key, request)
                        self._start({n: r for n, r in old.items() if n in changed or n in removed},
                                    lambda: self._current(key, request))
                        restored = previous
                    except Exception as recovery:
                        self._stop(old)
                        message += f"\nRestoring {previous['workspace']} failed: {recovery}"
                self.store.update(key, active=restored, launching=None, failed_launch={**target, "runs": runs})
                if isinstance(error, Superseded):
                    self._phase(key, "stopped" if self.store.read(key).get("desired") == "stopped" else "superseded", target)
                    raise
                self._phase(key, "failed", target, error=message, service=getattr(error, "service", None),
                            kept=restored and restored["workspace"], timings=timings)
                raise StackError(message + (f"\n{restored['workspace']} was restored." if restored else ""),
                                 getattr(error, "service", None)) from error

            timings["total"] = round(self.clock() - start, 3)
            try:
                self.store.change(key, publish)
            except Superseded:
                # A Stop/selection can arrive between the final health result
                # and publication. Keep launching state for its cleanup owner.
                self._stop(changed)
                raise
            return "ready"

    def down(self, recipe):
        key, state = self._request(recipe, {}, stop=True)
        with self.store.lock(key, "operation"):
            self._current(key, state["sequence"], running=False)
            state = self.store.read(key)
            runs = (state.get("launching") or state.get("active") or state.get("failed_launch") or state.get("last_good") or {}).get("runs", {})
            self._stop(runs)
            self.store.update(key, active=None, launching=None, transition={"phase": "stopped"})

    def restart(self, recipe, service_name=None):
        key = stack_key(recipe.root)
        state = self.store.read(key)
        active = state.get("active") or state.get("last_good")
        if not active:
            raise StackError("The stack has no previous launch. Start it with `herdr-run up`.")
        if service_name:
            recipe.service(service_name)
        return self.up(recipe, {k: active[k] for k in ("workspace", "checkouts")}, force=service_name or True)

    def logs(self, recipe, service_name, lines):
        terminal = self.system.find(terminal_name(stack_key(recipe.root), recipe.service(service_name)))
        if not terminal:
            raise StackError(f"{service_name} has no output yet")
        return self.system.logs(terminal["address"], lines)

    def prepare(self, recipe, target, path, current=lambda: None):
        """Validate existing environments first; install only through registered commands.

        Receipts live beside runner state, never in a checkout. The agent's
        explicit check may adopt an existing environment without reinstalling.
        """
        for service in recipe.services:
            if service.name not in target["checkouts"]:
                continue
            current()
            folder = Path(target["checkouts"][service.name])
            if not folder.is_dir():
                raise StackError(f"{target['workspace']} has no {service.repo} checkout ({folder})", service.name)
            for name in service.requires:
                if not Path(recipes.expand(str(folder / name), recipe.root, folder)).exists():
                    raise StackError(f"{service.title}: missing {name}", service.name)
            if service.env_file and not recipes.env_path(service, recipe.root, folder).is_file():
                raise StackError(f"{service.title}: configuration file unavailable", service.name)
            if not service.prepare and not service.check:
                continue
            expected = recipes.fingerprint(service, folder, path)
            outputs = [Path(recipes.expand(str(folder / name), recipe.root, folder)) for name in service.outputs]
            # Keyed by the installed environment, not the checkout: worktrees share
            # one environment (symlinked), so a switch never re-verifies it.
            environment = sorted(str(o.resolve()) for o in outputs) or [str(folder)]
            receipt_key = hashlib.sha256(f"{recipe.root}:{service.name}:{environment}".encode()).hexdigest()
            receipts = Store(self.store.root.parent / "prepared")
            # prepare and up may be called by separate agents at the same time.
            with receipts.lock(receipt_key, "operation"):
                installed = all(o.exists() for o in outputs)
                receipt = receipts.read(receipt_key)
                if installed and receipt.get("fingerprint") == expected:
                    continue
                check = [recipes.expand(a, recipe.root, folder) for a in service.check]
                # Adoption is for pre-existing installations only. Once inputs
                # change, the recorded package-manager command must reconcile them.
                code, output = self.system.run(check, str(folder), path, 60) if installed and check and not receipt else (1, "Dependency inputs changed or not prepared")
                if code:
                    if not service.prepare:
                        raise StackError(f"{service.title}: setup check failed. Ask the agent to prepare the environment "
                                         f"and register a setup command.\n{output[-2000:]}", service.name)
                    # Never modify an environment used by a live service that keeps
                    # running. This service, and services this target moves to
                    # another checkout, restart after preparation anyway.
                    active = self.store.read(stack_key(recipe.root)).get("active") or {}
                    for name, run in active.get("runs", {}).items():
                        if name == service.name or target["checkouts"].get(name, run["cwd"]) != run["cwd"]:
                            continue
                        active_folder = Path(run["cwd"]).resolve()
                        if folder.resolve() == active_folder or any(o.resolve().is_relative_to(active_folder) for o in outputs):
                            raise StackError(f"{service.title}: environment update overlaps the running preview; "
                                             "stop it explicitly or prepare a separate environment", service.name)
                    argv = [recipes.expand(a, recipe.root, folder) for a in service.prepare]
                    code, output = self.system.run(argv, str(folder), path, 900)
                    if not code and check:
                        code, output = self.system.run(check, str(folder), path, 60)
                if code or not all(o.exists() for o in outputs):
                    raise StackError(f"{service.title}: preparation failed\n" + "\n".join(output.splitlines()[-20:]), service.name)
                current()
                if recipes.fingerprint(service, folder, path) != expected:
                    raise StackError(f"{service.title}: dependency inputs changed during preparation; retry", service.name)
                receipts.update(receipt_key, fingerprint=expected, checkout=str(folder), service=service.name)

    def _runs(self, recipe, key, target, path):
        runs = {}
        for s in recipe.services:
            if s.name not in target["checkouts"]:
                continue
            cwd = target["checkouts"][s.name]
            env_file = recipes.env_path(s, recipe.root, cwd) if s.env_file else ""
            runs[s.name] = {"name": terminal_name(key, s), "service": s.name, "label": s.title,
                "cwd": cwd, "argv": [recipes.expand(a, recipe.root, cwd) for a in s.start],
                "path": path, "env": {k: recipes.expand(v, recipe.root, cwd) for k, v in s.env.items()},
                "port": s.port, "health": s.health, "timeout": s.timeout,
                "config": hashlib.sha256(Path(env_file).read_bytes()).hexdigest() if env_file else "",
                "dependencies": recipes.fingerprint(s, cwd, path),
                "details": recipes.details(s, cwd, recipe.root)}
        return runs

    def _observe(self, runs):
        snap = self.system.snapshot([r["name"] for r in runs.values()])

        def observe(item):
            name, r = item
            terminal = snap.terminals.get(r["name"])
            live = terminal and terminal.get("state") == "live"
            ready = live and snap.owns(r["name"], r["port"]) and (not r["health"] or self.system.http_ok(r["health"]))
            return name, {"state": "ready" if ready else "starting" if live else "failed" if terminal else "stopped",
                          "terminal": terminal}

        with ThreadPoolExecutor(max_workers=max(1, len(runs))) as pool:
            return dict(pool.map(observe, runs.items()))

    def _start(self, runs, current):
        # Launch before waiting: unrelated API/frontend initialization overlaps.
        deadlines = {}
        for name, r in runs.items():
            current()
            try:
                self.system.clear(r["name"])
                self.system.launch(r["name"], r["cwd"], r["argv"], r["path"], name, r["env"])
            except Exception as error:
                raise StackError(f"{r['label']}: {error}", name) from error
            deadlines[name] = self.clock() + r["timeout"]
        pending = dict(runs)
        while pending:
            current()
            for name, observation in self._observe(pending).items():
                r, terminal = pending[name], observation["terminal"]
                if observation["state"] == "ready":
                    del pending[name]
                elif not terminal or terminal.get("state") != "live" or self.clock() >= deadlines[name]:
                    tail = self.system.logs(terminal["address"], 40) if terminal else ""
                    raise StackError(f"{r['label']} did not become healthy\n" + "\n".join(tail.splitlines()[-20:]), name)
            if pending:
                self.sleep(.25)

    def _stop(self, runs):
        if not runs:
            return
        with ThreadPoolExecutor(max_workers=len(runs)) as pool:
            def stop(r):
                terminal = self.system.find(r["name"])
                if terminal and terminal.get("state") == "live":
                    self.system.stop(terminal["address"])
            list(pool.map(stop, runs.values()))
        deadline = self.clock() + 15
        while True:
            snapshot = self.system.snapshot([])
            occupied = [r["port"] for r in runs.values() if snapshot.listeners.get(r["port"])]
            if not occupied:
                return
            if self.clock() >= deadline:
                raise StackError(f"Ports did not close: {occupied}")
            self.sleep(.25)

    def _ports_available(self, runs):
        snap = self.system.snapshot([r["name"] for r in runs.values()])
        for r in runs.values():
            if snap.listeners.get(r["port"]) and not snap.owns(r["name"], r["port"]):
                raise StackError(f"Port {r['port']} ({r['label']}) belongs to another process", r["service"])

    def status(self, recipes_=()):
        """Every registered service (stopped ones too) plus any remaining stacks."""
        entries, all_runs = [], {}
        known = {stack_key(r.root): r for r in recipes_}
        for key in dict.fromkeys([*known, *self.store.keys()]):
            state = self.store.read(key)
            if key not in known and not state.get("project"):
                continue
            display = state.get("launching") or state.get("active") or state.get("failed_launch") or state.get("last_good") or {}
            if state.get("desired") == "stopped" or not state.get("desired"):
                display = {}
            runs = display.get("runs", {})
            if key not in known and not runs:
                continue  # an unregistered project with nothing running
            all_runs.update({f"{key}/{name}": r for name, r in runs.items()})
            entries.append((key, state, display, runs, known.get(key)))
        observed = self._observe(all_runs) if all_runs else {}
        result = []
        for key, state, display, runs, recipe in entries:
            transition = state.get("transition", {})
            services = []
            selected = state.get("selected", {})
            for service in (recipe.services if recipe else ()):
                if service.name in runs:
                    continue
                cwd = selected.get(service.name) or str((recipe.root / service.repo).resolve())
                services.append({"name": service.name, "label": service.title, "port": service.port,
                    "url": f"http://localhost:{service.port}", "state": "stopped", "terminal": None,
                    "cwd": cwd, "details": [],
                    "error": transition.get("error", "") if transition.get("service") == service.name else ""})
            for name, r in runs.items():
                obs = observed[f"{key}/{name}"]
                live = obs["terminal"] and obs["terminal"].get("state") == "live"
                phase = "stopped" if state.get("desired") == "stopped" and not live else obs["state"]
                if phase == "starting" and state.get("active") and not state.get("launching"):
                    phase = "unhealthy"
                services.append({"name": name, "label": r["label"], "port": r["port"],
                    "url": f"http://localhost:{r['port']}", "state": phase,
                    "terminal": obs["terminal"]["address"] if live else None,
                    "cwd": r["cwd"], "details": r.get("details", []),
                    "error": transition.get("error", "") if transition.get("service") == name else ""})
            order = [s.name for s in recipe.services] if recipe else []
            groups = {s.name: s.group for s in recipe.services} if recipe else {}
            for service in services:
                service["group"] = groups.get(service["name"], "")
            services.sort(key=lambda s: order.index(s["name"]) if s["name"] in order else len(order))
            result.append({"key": key, "project": state.get("project") or str(recipe.root), "desired": state.get("desired", "stopped"),
                "workspace": (state.get("active") or {}).get("workspace"),
                "requested": (state.get("requested") or {}).get("workspace"),
                "transition": transition, "services": services})
        return result

    def _phase(self, key, phase, target, **extra):
        self.store.update(key, transition={"phase": phase, "target": target.get("workspace"), **extra})

    def _current(self, key, request, running=True):
        state = self.store.read(key)
        if state.get("sequence") != request or (running and state.get("desired") != "running"):
            raise Superseded()
