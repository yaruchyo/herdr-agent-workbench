---
name: herdr-run
description: Register, start, switch, diagnose, and optimize development servers and feature worktrees through herdr-run and Herdr Services. Use when registering a project's frontend or APIs, reusing Python/Node environments, showing development login details, switching feature workspaces with parallel agents, investigating slow startup or high idle CPU, or modifying the herdr-run integration. Covers minimal project changes, measured optimization, readiness and recovery; also use when the user calls the command “herder run.”
---

# Reliable, efficient Herdr previews

Help the agent prepare a project once, then let the runner repeat that setup.
Prefer existing tools and commands. A successful result is the correct feature's
code serving through healthy processes, with its working edits preserved.

## Start here

1. Read the target project's `AGENTS.md` and relevant setup/testing instructions.
2. Read the installed command's help; the installed version can differ from this repository:

   ```sh
   herdr-run --help
   herdr-run register --help
   herdr-run status
   ```

3. Identify the project root (the folder opened in Herdr), the server's
   repository path inside it, and what `herdr-run status` says is running.
4. Choose the reference that fits the task:

   | Task | Read |
   | --- | --- |
   | Register commands, configuration, credentials, or dependency setup | [Registration and operation](references/registration.md) |
   | Diagnose high CPU or slow switches; decide whether a project change is justified | [Optimization](references/optimization.md) |
   | Change the runner, Services panel, or workspace integration | [Architecture and maintenance](references/architecture.md) |

## Operating model

- **Project:** the folder opened in Herdr. Every server of the project is
  registered under it, including servers inside nested repositories.
- **One environment per repository:** the primary checkout's `.env*`, `.venv`,
  `node_modules`, registered outputs and registered `--share` data (local
  databases such as `data/crm.db`). Every worktree symlinks to them.
  Packages installed from any worktree are available to all worktrees and main;
  a removed package is missing everywhere.
- **Feature = branch.** `herdr-run worktree create BRANCH --repo PATH` creates the
  branch and its worktree at `PROJECT/.worktrees/BRANCH/<repo path>` together.
- **Selection:** per repository, primary or one feature worktree. Herdr's
  Worktrees panel and `herdr-run switch` change the same selection: running
  servers of those repositories restart on it, all other servers keep running,
  stopped servers stay stopped, and Herdr's Project tree and Commit follow.
- `herdr-run` owns registration, preparation, activation and health; `hc` owns
  terminals and process lifetime; the Services panel presents and controls them.
- Registrations, receipts and launch state live in `~/.local/state/herdr-run/`;
  no project files are required.

## The workflow (the one reliable way)

Run commands from anywhere inside the project.

1. **Check:** `herdr-run status`. Reuse a registered/running server; never start
   another process on a registered port.
2. **Register once** (skip when already registered):

   ```sh
   herdr-run register NAME --project PROJECT --repo REPO_PATH --port PORT \
     [--group APP] --health http://localhost:PORT/HEALTH --env-file .env \
     --check 'QUICK_DEPENDENCY_AND_IMPORT_CHECK' \
     --prepare 'INSTALL_INTO_SHARED_ENV' --input MANIFEST --output .venv \
     -- .venv/bin/python app.py
   ```

   Paths are relative to the service folder of the selected checkout, so the same
   command works in the primary and every worktree. While registering, find
   local data the app keeps outside Git (its config's database path, ignored
   files such as `data/*.db`, uploads) and add `--share PATH` for each.
   An application with two or more servers gets one `--group APP` for all of
   them (e.g. Cronvy's backend, apps catalog and frontend); a single-server app
   needs none. Ask the user when membership is unclear. Couple a registered
   server with `register NAME --update --group APP`, decouple it with
   `register NAME --update --group ""` (one command per server; no restart).
3. **Start:** `herdr-run up --group APP` for an application, `herdr-run up NAME`
   for one server. It verifies/prepares dependencies, starts the
   servers and waits for health. Read `herdr-run logs NAME` on failure.
   Services shows one foldable block per group and ungrouped servers as plain
   rows; stopped servers leave the panel.
4. **Feature work:** `herdr-run worktree create BRANCH --repo REPO_PATH`; work only
   inside the printed checkout.
5. **Preview the feature:** `herdr-run switch BRANCH`. Back: `herdr-run switch main`.
6. **New dependency:** from the worktree, install into the shared environment with
   the project's package manager (e.g. `uv pip install --python .venv/bin/python
   PKG`), declare it in the manifest, then `herdr-run restart NAME`.
7. **Shared data rules:** `--share` data is the user's real data. Tests use a
   temporary database. Schema changes apply to every worktree immediately; keep
   them compatible with main. For a risky experiment, replace the link with a copy
   in that worktree and tell the user. Never commit database files. If a command
   warns "separate copies block the shared …", move that copy away and run
   `herdr-run worktree link`.
8. **Finish:** commit/push/merge only when asked; then
   `herdr-run worktree remove BRANCH` (add `--discard` only when told to drop work).

## Setup details

### 1. Discover before changing

Inspect existing start scripts, interpreter versions, manifests/lockfiles,
installed environments, config loading, health endpoints and listener ownership.
Reuse an existing registration (`herdr-run show --project ROOT`; it can contain
local secrets, so do not paste it into shared documents).

### 2. Choose the smallest preparation

- Already prepared: validate and reuse. Do not reinstall because a new agent,
  terminal or worktree appeared.
- Missing dependency: use the existing package manager and declared requirements,
  installing into the repository's shared environment.
- Missing repeatable setup: record a `--prepare` command locally first. Add a
  project script only when genuinely useful and authorized.

Register a bounded `--check`, relevant `--input` files, and concrete `--output`
paths. A check must validate enough to justify adopting an existing installation
(an import alone or `pip check` alone does not prove declared dependencies match)
and must assert the app's code is imported from the current checkout.

### 3. Verify

- required servers answer their health checks (`herdr-run status`);
- each process runs from the intended checkout (status shows branch and folder);
- Python imports/frontend assets come from that checkout, not an editable
  installation pointing at another checkout;
- frontend requests reach the matching APIs; no duplicate server was created;
- credentials displayed belong to the actual configuration.

The runner's ready state is useful evidence, not proof of a complete browser
workflow. Exercise the requested feature in the browser when that is the task.

## Optimization workflow

Measure before proposing changes. Separate dependency preparation, process
shutdown, application startup and steady-state CPU. Read logs and timing fields;
do not infer the bottleneck from the framework name.

Apply the highest-impact, lowest-risk fix first:

1. Reuse validated installed packages and package-manager download caches.
2. Use native watchers and avoid scanning environments/generated files.
3. Use supported development commands and configuration overrides.
4. Let independent services initialize concurrently; verify real dependencies.
5. If the application rebuilds during every startup, prefer its documented
   reuse/cache option. If none exists, propose a small, explicit project change
   with correct invalidation and tests. Do not silently monkey-patch startup.

After each meaningful change, measure the same scenario again. Distinguish a
cold first build from warm restarts. Do not promise “instant,” “zero CPU,” or
universal timing guarantees.

## Project-change policy

The goal is minimal, useful changes—not necessarily zero changes:

- Appropriate: an actually missing dependency, the project's normal lockfile,
  a repeatable setup command, documented configuration, or an approved narrow
  application optimization.
- Machine-local: registrations, absolute tool paths, credentials, receipts,
  process IDs, timings and diagnostic logs.
- Avoid: mandatory Herdr configuration in every repo, automatic commits/stashes,
  a second package manager, duplicated supervisors, or shared mutable build
  outputs that cause feature contamination.

Preserve staged and unstaged user work. When reverting, undo only your changes;
shared files may contain another agent's feature edits.

## Completion report

Keep the report short: actual preview workspace, URLs/health, files changed,
whether packages were reused or installed, measured cold/warm time when relevant,
and any remaining blocker. Reference credentials through Services rather than
printing passwords. State exactly what was verified.

## Discovery and portability

This skill lives in the explicitly requested `.agent/skills/` directory. This
repository's `AGENTS.md` links to it; do not assume every agent harness discovers
that directory automatically. When adopting the skill elsewhere, use that
harness's supported skill location or an explicit instruction reference.

Keep the global instruction small:

```markdown
If starting a server in Herdr, read `herdr-run --help` first.
```
