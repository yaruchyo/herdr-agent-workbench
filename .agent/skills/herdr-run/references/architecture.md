# Architecture and maintenance

This describes the implementation in this repository, not earlier proposals.
When the source or installed help differs, inspect the current implementation
and update the skill with the change. Paths below are relative to the repo root.

## Ownership

```text
OpenCode agent A → feature A working directory
OpenCode agent B → feature B working directory

Herdr selected workspace
  ├─ Commit / Project → selected checkout files
  └─ captured preview request
        → workbench-agents rail
        → herdr-run activation
            → preparation/checks
            → hc persistent terminals
            → application processes + HTTP readiness

Services panel ← runner status + discovered unmanaged listeners
```

| Owner | Responsibility |
| --- | --- |
| Git | Worktrees, branch/HEAD/index and diffs; ignored environments are separate |
| Existing navigation | Project ownership, terminal discovery and focus; new-terminal cwd |
| Existing Commit controller | Captured repository/checkout/file/index operations |
| Agent during setup | Correct project commands, dependencies, env loading and health contract |
| `recipe.py` | Local registration, validation, lookup, path expansion, fingerprints, metadata |
| `stack.py` | Preparation receipts, desired state, activation, restart, health and recovery |
| `system.py` | hc adapter, process/listener snapshot, HTTP, preparation subprocesses |
| `hc` | Persistent terminal and process lifetime |
| `services.js` | CLI transport for Services and captured worktree-follow requests |
| Services model/view | Grouping, selected-versus-preview state, details and controls |

Keep this division. The current implementation uses neither process-compose nor
Docker as its service supervisor. Adding a second lifecycle manager is not a
small refactor; it requires an explicit ownership redesign.

## Source map

- [Entry point](../../../../mods/workbench-agents/herdr_run.py): installed link target;
  imports the package without writing bytecode in the app home.
- [CLI and help](../../../../mods/workbench-agents/herdr_services/cli.py):
  commands, registration options/import and user-facing messages.
- [Registration model](../../../../mods/workbench-agents/herdr_services/recipe.py):
  despite the historical filename, reads local registrations, not mandatory
  `herdr-services.json` files in projects.
- [Lifecycle](../../../../mods/workbench-agents/herdr_services/stack.py):
  `Stacks`, state store and preparation logic.
- [System boundary](../../../../mods/workbench-agents/herdr_services/system.py):
  `System`, `CoreError`, `Snapshot`; no application-specific optimization.
- [Captured selections](../../../../ui/workspaces.js):
  `selectWorkspace` publishes exact unfiltered members and a monotonic generation.
- [Workspace model](../../../../ui/workspace-model.js): physical checkout grouping.
- [Panel transport](../../../../mods/workbench-agents/services.js),
  [pure rows](../../../../mods/workbench-agents/services-model.js),
  [unmanaged discovery](../../../../mods/workbench-agents/services-discovery.js),
  [view and rail](../../../../mods/workbench-agents/main.js).
- [Shared-module distribution](../../../../scripts/sync-workbench-ui.py): generated
  copies stay inside each mod's import boundary.
- [Installer](../../../../install.sh): copies runtime code, checks mods, links
  `~/.local/bin/herdr-run` and retires the old `service.py`/`launch.py` modules.

## State locations

Default root: `~/.local/state/herdr-run/`. `HERDR_RUN_STATE` overrides it for
isolated execution; changing it in one CLI does not reconfigure Herdr's process.

| Directory | Content |
| --- | --- |
| `registrations/` | Canonical project path, full service definitions and explicit named preview checkout mappings |
| `prepared/` | Dependency-check/preparation receipts per project/service/checkout |
| `stacks/` | Requested/actual/last-good launches, intent, generation, transition and timings |

Project keys combine a sanitized root basename with a hash of its resolved path.
Process names contain a project-hash prefix and service ID. A project path move
changes its local identity; don't assume branches alone identify runtime state.
Atomic JSON replacement uses private temporary files. Short state locks protect
updates; a longer operation lock serializes activation. Registration and
preparation have their own scoped locks.

Run records capture argv, cwd, tool PATH, explicit env, health, timeout, dependency
fingerprint, config-content hash and resolved display details. Local files can
therefore contain displayed credentials; they are not publishable project assets.
Recovery stores the launch specification, not a snapshot of every source/config
file, database, package installation or external side effect.

## Selection and activation

1. `ui/workspaces.js` saves the review selection and launch root. It publishes
   `agent-workbench.preview-requests[projectId]` containing root, machine,
   generation (`at`) and exact repository-name → checkout-path pairs.
2. Repository visibility filters do not remove required runtime members.
3. The always-present Agents rail consumes new local requests, even when Services
   is hidden. Old persisted selections are marked handled at initialization.
4. `services.js` observes the project stack. If desired state is running, it calls
   `up --if-running --from-herdr --project ... --workspace ... --checkout ...
   --generation ...`.
5. The CLI completes partial selections only from an explicitly saved
   `map-workspace` mapping, rejecting mismatched supplied service paths. Unmapped
   partial workspaces still fail. The runner records intent under the state lock, serializes activation under
   the operation lock, and rejects stale request generations.
6. Prepare validates declared paths/configuration, adopts a checked installation
   or executes its registered setup. Current-request checks occur around stages;
   preparation subprocesses are not instantly interrupted mid-command.
7. Resolve candidate run specifications. Healthy unchanged runs are retained;
   changed, unhealthy and removed services enter the replacement path.
8. Check for foreign port owners before shutdown. Stop affected owned terminals,
   wait for ports to close, then launch replacement terminals through
   `hc run --bg --no-parent`.
9. Each launch call returns before readiness waiting. Thus startup overlaps,
   although issuing the launch calls themselves is sequential. HTTP probes run
   concurrently using one process/listener snapshot per observation cycle.
10. Only the current request publishes success. Startup failure stops partial
    candidates and attempts the captured previous launch. Supersession/Stop must
    not trigger an unwanted restart. The view suppresses stale notifications.

`restart` delegates to activation rather than implementing another launch path.
An explicit named restart can also reconcile other changed/unhealthy registered
services because it uses that common path. `down` changes desired state and
invalidates pending activation; selecting another worktree then stays idle.

## Readiness and status

- A terminal must be live and own the expected port through its process ancestry.
- If registered, the HTTP probe must return 2xx/3xx after normal urllib redirect
  handling. The implementation does not validate a custom response body or
  workspace token; choose an endpoint that genuinely represents readiness.
- Without `health`, ownership of the port is the fallback, not application-health proof.
- Uvicorn reload parents can stay alive after worker startup failure. They may
  require the health deadline to fail; raising the timeout does not repair them.
- Status batches the process table/listener scan and probes across managed runs.
  It is still polling: Services scans every four seconds while visible/active.
  Unmanaged discovery performs its own lsof/cwd scan. Do not describe this as
  push-only, no polling, or exactly one global OS scan for the entire UI.
- Managed rows show the launch cwd and health; stack headers show requested,
  serving, preparation/switch/recovery state. During transitions they may differ.
- Unmanaged rows are grouped by cwd and port list, which collapses common reload
  pairs but is a heuristic, not proof of shared socket identity. Unmanaged discovery
  suppresses high ephemeral ports and listeners accounted for by managed rows.
  It does not identify every MCP helper or arbitrary non-HTTP protocol.

## Important boundaries when extending

- Local macOS operation is the tested target: fcntl locks, ps and lsof paths are
  OS-specific. Remote worktree-follow requests are skipped by the current rail.
- No dependency graph is implemented. Don't add a `depends_on` JSON field and
  expect ordering to change. Use supported project behavior or design that feature explicitly.
- A selected workspace is not an immutable source snapshot. Agents can continue
  editing its files; dev reload reflects those changes.
- The runner cannot reverse a database migration or rewind shared app data on
  recovery. New multi-stack support also needs ports, URLs, jobs and data isolation.
- A project-local import/check command is not an OS isolation boundary.
- The overlap guard is based on recorded active folders/output paths, not global
  knowledge of all environments. Accurate declarations and agent coordination matter.
- Readiness is evaluated over a loop, not as a globally atomic health snapshot.
  Runtime crashes still require observation/retry; no guarantee of permanent health.
- A nonzero `herdr-run` outcome and actual live state both matter. Never translate
  every failure into “the previous workspace was restored.”

## KISS maintenance workflow

1. Read the repo `AGENTS.md` and installed Herdr API/local notes. Check branch,
   staged work and runtime state before editing.
2. Reproduce one concrete failure or measured bottleneck.
3. Change the owner of that behavior. Keep app-specific setup in registration or
   existing project scripts, not hard-coded into the generic runner.
4. Replace duplicated paths and update their callers in the same change. Remove
   retired runtime files through an explicit installer migration; don't delete
   unfamiliar user files or all local state to make a test pass.
5. Keep canonical workspace code in `ui/`; regenerate copies with the sync script.
6. Validate behavior with disposable checkouts/processes. Tests should reproduce
   failure/ownership/recovery scenarios, not merely mirror function implementation.
7. Update help, this skill, README and relevant project instructions when semantics
   change. Keep the global instruction short. Commit/push only when requested.

## Verification commands

For runtime changes, use the repository's relevant gates:

```sh
python3 -B scripts/sync-workbench-ui.py --check
python3 -B -m unittest tests.test_herdr_run
node --test tests/services.test.mjs tests/models.test.mjs
python3 -B tests/history-native.py
```

Broaden to existing full suites when the change affects shared behavior:

```sh
node --test tests/*.test.mjs
python3 -B -m unittest discover -s tests
```

When installing runtime changes, follow the repo's required `./install.sh`,
exercise populated and later states in the app, and inspect `herdr-app status`.
A passing initial native render is not proof of later async actions. For a
documentation-only skill edit, validate links/examples and scope instead of
reinstalling or restarting the user's services unnecessarily.

For disposable end-to-end checks, use a separate `HERDR_RUN_STATE`, actual source
differences served at a test port, a forced startup failure, recovery verification
and cleanup in `finally`. Model tests cover captured requests and state races;
live verification should additionally prove process cwd, HTTP behavior and no
duplicate listeners. Preserve real project indexes and uncommitted changes.
