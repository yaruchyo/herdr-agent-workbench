# Measured optimization with minimal project changes

## Contents

- [Establish the bottleneck](#establish-the-bottleneck)
- [Dependency reuse](#dependency-reuse)
- [Configuration reuse](#configuration-reuse)
- [Watchers and process reuse](#watchers-and-process-reuse)
- [Application startup caches](#application-startup-caches)
- [Choosing project changes](#choosing-project-changes)
- [Proof and reporting](#proof-and-reporting)

## Establish the bottleneck

Separate these costs before proposing a fix:

| Cost | Evidence | First response |
| --- | --- | --- |
| Dependency setup | Install logs; `transition.timings.prepare` | Reuse existing environment, validate receipt/input files |
| Shutdown | `timings.stop`; remaining owned listeners | Inspect child lifetime and graceful shutdown |
| App startup | `timings.start_and_ready`; timestamped app logs | Find slow initialization, builds, network calls |
| Idle CPU | Repeated process samples after startup settles | Inspect reloaders, polling, browser/GPU and background tasks |
| Monitoring overhead | Time a status request and inspect spawned commands | Reuse current observation path; avoid per-service full-machine scans |
| Browser load | Network/console/source identity | Check matching APIs, caching, bundles and runtime errors |

Example read-only diagnostics, on macOS:

```sh
herdr-run status --json
herdr-run logs api --project /work/app --lines 80
ps -axo pid,ppid,%cpu,etime,comm -r
lsof -nP -iTCP:8000 -sTCP:LISTEN
```

Do not publish raw `status --json` or unfiltered logs if they include credentials.
Per-process macOS CPU percentages are normally per core; 100% is not necessarily
100% of the entire machine. A short sample cannot establish the sole cause of
fan noise. Distinguish app processes from browser GPU, WindowServer and other tools.

For meaningful measurements, record cold setup, first build, and several warm
switches separately. Keep configuration/source inputs unchanged for warm tests.
Use the same health endpoint and verify the selected checkout after each run.

## Dependency reuse

### Python

An interpreter in a fixed `.venv` can execute code from another working directory.
Moving a virtualenv directory is different: installed scripts and editable
packages often embed absolute paths. Prefer existing validated environments or
recreate them with the package manager instead of copying the directory.

Before sharing an environment:

1. Check Python version/ABI and declared dependencies for both features.
2. Resolve application import origins from the target checkout.
3. Inspect editable installs and PYTHONPATH. A successful import from main while
   previewing feature B is a correctness failure.
4. Ensure setup does not modify a live service's or another agent's environment.

Adding one library may upgrade/downgrade its dependencies. Use pip/uv/Poetry's
resolver; don't infer compatibility from the package name. Keep separate
environments when requirements conflict. Sharing package downloads is usually
safe and useful; sharing one mutable installation is conditional.

Use uv for a project already using it. `uv sync --locked` rejects stale lockfiles;
do not introduce uv or Poetry just to claim faster startup. `pip check`/`uv pip
check` validate installed metadata consistency, not complete agreement with all
selected-worktree requirements. A robust project check may also inspect required
distributions/versions and the installed application location.

### Node/Vite

Use the selected project's package manager and lockfile. `npm ci` requires a
consistent lock and replaces node_modules, so it belongs in preparation, not in
every normal server start. Never run it against a dependency tree serving another
preview. Use `npm run dev` or a supported framework entry point; avoid implicit
downloads through npx.

Node's resolution is directory-dependent. Merely adding a tool's binary directory
to PATH does not make its libraries resolvable from a different project. Validate
imports in the selected checkout before reusing a Node installation.

Prefer download caches. If a project already has a validated copy-on-write install
strategy, it can be a recorded setup command; the current runner does not implement
automatic dependency-directory cloning. Don't bring back removed custom cloning
code solely to avoid the package manager.

### Lockfiles versus receipts

- A lockfile records a resolved dependency set and is normally shared with the project.
- A runner receipt records that setup passed for input bytes, command and PATH
  at a particular checkout. It is local and not proof of all future environment state.
- Tool-version files and install configuration belong among dependency inputs.
- Without pinned dependencies, reproducibility is weaker; explain that instead of
  silently generating or committing a new lockfile during a preview switch.

## Configuration reuse

Prefer a stable shared configuration source plus explicit feature overrides.
Use the application's documented loader; runner metadata options alone do not
load environment variables. Avoid copying identical .env files on every switch.

Use `{project}` for shared machine-local config and `{checkout}` for source-relative
inputs. Check paths to templates, generated projects, uploads, browser runtimes
and background-job state. A fast API that builds from another feature's template
is still wrong.

Vite's inherited process variables take precedence over its .env files. Replaying
an entire old shell can preserve a stale API URL. The runner saves a filtered tool
PATH and explicitly registered overrides; it does not recreate every environment
manager's shell hooks. Use project-supported tool commands where necessary.

Review existing local overrides before changing which source wins. The current
simple metadata reader should not be extended into an alternative dotenv engine
just to make a single project work.

## Watchers and process reuse

Use native notifications on local macOS filesystems. Polling can be needed on
network/container-mounted paths, so confirm the environment before disabling it.

For Uvicorn, check startup output for `WatchFiles` versus `StatReload`. Missing
watchfiles can make the reloader repeatedly traverse thousands of installed Python
files. Installing a development watcher in the existing environment may be enough;
declare it in the project only when adopting it as a reproducible project dependency.
Exclude environments, dependency directories, build outputs and temporary artifacts,
while retaining application entrypoint and source watching. Verify a real reload.

For Vite, inspect `server.watch`; a native-watching override can be passed through
its supported JS API if suitable for the project. Verify HMR over its WebSocket,
not only HTTP 200. Fixed `strictPort` prevents silently changing frontend URLs.

Keep one active stack for resource efficiency. Current launches overlap before
readiness waiting. There is no dependency-graph option: if service B truly requires
A to be healthy before starting, use an existing application retry/readiness
mechanism or an explicit bounded project startup command. Do not claim JSON order
provides dependency gating.

Retain a service only when its checkout/launch inputs and health match. A new
checkout generally needs a new process to discard old imports, globals, routes,
file watchers and background tasks. Avoid in-process module swapping or symlink
flips as a generic worktree-switch implementation.

Multiple warm stacks can reduce return-to-feature latency but need distinct ports,
correct frontend/API wiring, more memory and a database/job isolation policy.
They are not currently implemented by this one-stack-per-project runner.

## Application startup caches

If app startup itself builds a template, compiles generated code or verifies it in
a browser, package reuse in the runner does not bypass that work. Inspect existing
development/cache options first. An application optimization should be an explicit
part of the task, not an unannounced consequence of registering a server.

A small, approved cache change should:

- Reuse existing artifact mechanisms before adding storage or services.
- Key results by actual relevant source and dependency content, including dirty
  edits and deletions; branch name or HEAD alone may be insufficient.
- Include build settings, booking modes/variants and verifier inputs that can
  invalidate a previously trusted result.
- Publish cache entries only after successful build/verification.
- Build normally on a miss; preserve correctness and readiness semantics.
- Be opt-in for local development when production impact is not in scope.
- Preserve production behavior and verify that boundary behaviorally.

### Cronvy lesson, not a generic runner requirement

In the development investigation, normal environment preparation already took
milliseconds. The platform then built a template inside a new temporary directory,
running npm installation, compilation and browser verification on each startup.
Its temporary npm cache and timestamp-dependent Git snapshot prevented useful reuse.

A later user-approved narrow optimization reused the existing template artifact
path and made local snapshot identity stable with build/verifier invalidation.
An opt-in `LOCAL_TEMPLATE_CACHE` setting kept production on its old path.
Measured warm backend restarts were about 4–5 seconds versus roughly 48 seconds
for the single-template feature; primary cold startup was longer. First cache fill
and real input changes remained slow. These are historical local observations,
not a benchmark guarantee or a setting every project should acquire.

The important lesson is to identify and eliminate repeated application work,
not to keep adding runner features. That Cronvy optimization is separate from the
generic workbench code and may not exist in another checkout or installation.

## Choosing project changes

| Finding | Smallest reasonable action |
| --- | --- |
| Existing env and commands work | Register them locally; validate source origin |
| Dependencies are absent | Use the current manager and manifests; record repeatable setup |
| App relies on an undeclared package | Correct its normal manifest/lock with task authorization |
| Setup is undocumented/complex | Reuse or add one project-owned setup script |
| Reload consumes CPU | Supported watcher dependency/config override, then measure |
| App unconditionally rebuilds | Existing supported cache mode, or propose a narrow tested app change |
| Only labels/UI are wrong | Fix runner/panel attribution rather than changing the app |

No mandatory Herdr recipe, source monkey-patching, lockfile rewriting on every
switch, automatic stashing/committing, or hidden fallback to another feature.
Do not install packages globally into the OS to solve a per-project mismatch.

## Proof and reporting

Use disposable projects for deliberate failures, process cleanup and concurrency
tests. For real previews, preserve unrelated edits and follow project test guidance.
Some repository scripts are operational tools that mutate data, not unit tests.

Useful acceptance scenarios:

1. A→B→A serves each checkout's uncommitted source and retains the agents' locations.
2. Repeating a warm switch performs no dependency install or unchanged build.
3. A new dependency is prepared once; input changes during preparation prevent a receipt.
4. Preparation failure leaves the current preview available.
5. Startup failure attempts recovery and reports its actual outcome.
6. Stop and rapid selections do not leave a stale request running the wrong feature.
7. Expected port ownership and application health agree; an unrelated listener is not ready.
8. Native watching updates source while idle CPU remains low.
9. Credentials/config and frontend/API wiring match the actual workspace.

Report changed paths and scope, measured cold/warm timings, observed idle CPU,
verification performed and unresolved failures. Use “sampled at 0.0%” rather than
“uses no CPU,” and “recovery verified in this case” rather than “cannot fail.”
