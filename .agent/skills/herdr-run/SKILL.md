---
name: herdr-run
description: Set up, run, diagnose, and optimize development servers and worktree previews through herdr-run and Herdr Services. Use when registering a project's frontend or APIs, reusing Python/Node environments, showing development login details, switching feature workspaces with parallel agents, investigating slow startup or high idle CPU, or modifying the herdr-run integration. Covers minimal project changes, measured optimization, readiness and recovery; also use when the user calls the command “herder run.”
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

3. Identify the canonical project root, the requested physical checkout, and
   which workspace currently owns the preview. Use absolute paths when uncertain.
4. Choose the reference that fits the task:

   | Task | Read |
   | --- | --- |
   | Register commands, configuration, credentials, or dependency setup | [Registration and operation](references/registration.md) |
   | Diagnose high CPU or slow switches; decide whether a project change is justified | [Optimization](references/optimization.md) |
   | Change the runner, Services panel, or workspace integration | [Architecture and maintenance](references/architecture.md) |

## Operating model

- Each independent feature agent works in its own checkout. A feature workspace
  may group worktrees from several repositories.
- Worktrees selection changes the Project/Commit review target and requests a
  preview switch. It does not move existing agents or their uncommitted changes.
- One preview stack per registered project runs at a time. Distinct projects
  still need nonconflicting ports.
- `herdr-run` owns registration, preparation, activation and health. `hc` owns
  persistent terminals and process lifetime. The Services panel presents results.
- Registering a service does not start it. `up` activates the whole registered
  stack; a background agent should not take over another workspace's preview
  merely to check its own changes.
- Partial workspaces can use `herdr-run map-workspace` to explicitly record every
  service checkout, including approved primary dependencies. The runner fills only
  saved mappings and rejects same-named workspaces with conflicting checkout paths.
- Project files are optional. Registrations, preparation receipts and launch
  state normally live in `~/.local/state/herdr-run/`.

## Setup workflow

### 1. Discover before changing

Inspect existing start scripts, interpreter versions, manifests/lockfiles,
installed environments, config loading, health endpoints and listener ownership.
For multiple repositories, write down the exact component → checkout mapping.
Include source dependencies such as a sibling template directory, even when
they do not run a server.

Reuse an existing registration with `herdr-run show --project /absolute/root`.
The command can contain sensitive local metadata; do not paste its full output
into shared documentation or reports.

### 2. Choose the smallest preparation

- Already prepared: validate and reuse. Do not reinstall because a new agent or
  terminal opened.
- Missing dependency: use the existing package manager and declared requirements.
- Conflicting feature requirements: use a separate environment instead of
  upgrading/downgrading a shared live environment.
- Missing repeatable setup: record a command locally first. Add a project script
  only when it is genuinely useful to the project and the task authorizes it.

Register a bounded `--check`, relevant `--input` files, and concrete `--output`
paths. A check must validate enough to justify adopting an existing installation;
an import alone or `pip check` alone does not prove all declared dependencies match.
Record `--prepare` if the runner should repair missing/changed dependencies.
See the reference for the exact receipt behavior and shared-environment limits.

### 3. Register and verify

Use one stable service ID and the canonical project root. Capture the full
command, expected port, health URL, config source and optional login-key names.
After changing an existing registration, supply its complete definition: omitted
fields of that service reset to defaults.

Use `prepare` to set up an inactive feature. Use `up` when the user wants its
preview activated. Verify:

- required services answer their configured health checks;
- each process runs from its intended checkout;
- Python imports/frontend assets come from that checkout, not an editable
  installation or dependency link to another feature;
- frontend requests reach the matching APIs;
- no duplicate server was created;
- credentials displayed belong to the actual preview configuration.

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
