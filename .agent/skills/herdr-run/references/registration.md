# Registration and operation

## Contents

- [Commands](#commands)
- [Project and checkout identity](#project-and-checkout-identity)
- [Python example](#python-example)
- [Node and Vite examples](#node-and-vite-examples)
- [Registration fields](#registration-fields)
- [Preparation behavior](#preparation-behavior)
- [Configuration and credentials](#configuration-and-credentials)
- [Troubleshooting](#troubleshooting)

## Commands

Check the installed `--help` before using examples. All `/work/...` paths here
are placeholders, not paths to create automatically.

| Command | Effect |
| --- | --- |
| `herdr-run status` | Observe all known stacks and current service health |
| `herdr-run status --json` | Machine-readable status; details can include secrets |
| `herdr-run show --project /work/app` | Read the local registration, not runtime state |
| `herdr-run register ... -- COMMAND ARG...` | Merge a named definition into the local registration; no launch |
| `herdr-run map-workspace NAME --project ROOT --checkout REPO=PATH ...` | Save a complete preview mapping locally; no launch or Git changes |
| `herdr-run prepare /work/features/a --project /work/app` | Validate/prepare a workspace without switching preview |
| `herdr-run up /work/features/a --project /work/app` | Prepare and activate that workspace |
| `herdr-run restart --project /work/app` | Restart the active or last-good workspace using the current registration |
| `herdr-run restart api --project /work/app` | Force the named service through the same activation path |
| `herdr-run logs api --project /work/app --lines 40` | Read the service terminal's recent output |
| `herdr-run down --project /work/app` | Stop the stack and disable automatic follow until explicitly started |

Do not use older proposed commands such as `herdr services`, `hsvc`,
`herdr-run Backend -- ...`, `ls`, `rm`, or `--restart`. They are not the current
CLI. There is no dedicated per-service unregister command in this version.
To remove a definition, import the intended complete list with `--replace`;
registration alone leaves existing processes alone until activation/down.

## Project and checkout identity

`--project` is the canonical root grouping the services. `--repo` is a service
directory relative to that root, such as `backend`, `frontend`, or `.`.
Register once against the canonical root rather than once under every feature.

`up`/`prepare` normally infer a workspace root from component directories above
the working folder. Use an explicit folder when starting inside nested packages.
For single-repository `--repo .`, invoke from the actual checkout root; the
current ancestor heuristic does not correct an arbitrary subdirectory to Git's
top-level directory.

Herdr supplies exact members when selecting worktrees. For an external grouped
layout or uncertain discovery, specify them explicitly:

```sh
herdr-run up --project /work/app --workspace feature-a \
  --checkout backend=/work/features/a/backend \
  --checkout frontend=/work/features/a/frontend
```

Every registered repo must map to a member. Do not silently fill a missing
feature component with the primary checkout. An unchanged baseline component
is acceptable when explicitly selected and recorded. Existing agent sessions
stay where they were launched.

For a frontend-only worktree that intentionally reuses the main API, save the
complete mapping once using the workspace name displayed in Herdr:

```sh
herdr-run map-workspace feature-a --project /work/app \
  --checkout backend=/work/app/backend \
  --checkout frontend=/work/app/.worktrees/feature-a/frontend
```

The registration's `workspaces` map supplies the explicitly recorded missing
components when Herdr selects that workspace. Any supplied service checkout must
match the saved mapping; a same-named workspace in a different location is rejected.
Re-run the command to replace a mapping after moving a checkout. New/unmapped
workspaces still require complete service mappings. Missing mapped directories fail
before stopping servers. Normal service re-registration preserves these mappings.
`herdr-run up --project /work/app --workspace feature-a` activates a saved mapping;
`prepare` with the same flags verifies it without switching the running preview.

## Python example

Assume `/work/app/backend` is already runnable with its own `.venv` and `/health`
endpoint. Register its normal command and a shared configuration source:

```sh
herdr-run register api --project /work/app --repo backend \
  --label 'Application API' --port 8000 \
  --health http://localhost:8000/health \
  --env-file '{project}/backend/.env' \
  --login-env Email=DEV_EMAIL --secret-env Password=DEV_PASSWORD \
  -- .venv/bin/python -m uvicorn main:app --port 8000 --reload \
     --env-file '{project}/backend/.env'
```

The first `--env-file` belongs to **herdr-run**; the second belongs to **Uvicorn**.
Only the second loads configuration into the application. Both reference the
same file so displayed login details and config-change detection are aligned.
Use a project-appropriate HTTP endpoint and bind address.

For reusable setup, add these options before `--` when re-registering the
complete definition:

- `--check 'PROJECT_ENV_VALIDATION_COMMAND'`
- `--prepare 'PROJECT_INSTALL_COMMAND'`
- `--input pyproject.toml --input uv.lock`
- `--output .venv/bin/python` plus other important expected outputs.

Those command strings are placeholders. Choose the actual package manager and
validation contract. `uv sync --locked` is appropriate for an existing uv project
with a current lockfile, not automatically for every `pyproject.toml`.

The registered check should be side-effect-light and avoid importing `main` if
that import starts network/database work. Check installed dependency versions
against the project's declarations, and inspect the resolved application module
location separately. `uv pip check` detects inconsistent installed packages;
it does not prove every requirement in a new manifest was installed.

An existing absolute interpreter path can be used from another worktree if its
dependencies are compatible. Verify import origins: editable installs, `PYTHONPATH`
and generated packages can point back to the primary checkout. Do not assume a
successful import means the correct feature was loaded.

## Node and Vite examples

For a prepared Vite project with a `dev` script:

```sh
herdr-run register web --project /work/app --repo frontend \
  --label Frontend --port 5173 --health http://localhost:5173/ \
  -- npm run dev -- --port 5173 --strictPort
```

Use `--strictPort` so a conflict fails instead of silently serving another port.
Avoid plain `npx vite` when packages may be absent: npm can prompt to install an
unexpected version. Use the existing script and recorded preparation instead.

If the project needs a shared env directory or native-watch override and the
installed Vite version supports its JS API, registration can supply it without
editing `vite.config.*`:

```sh
herdr-run register web --project /work/app --repo frontend \
  --label Frontend --port 5173 --health http://localhost:5173/ \
  --env-file '{project}/frontend/.env' \
  --env HERDR_ENV_DIR='{project}/frontend' \
  -- node --input-type=module -e \
  'import {createServer} from "vite"; const server = await createServer({envDir:process.env.HERDR_ENV_DIR,server:{port:5173,strictPort:true,watch:{usePolling:false}}}); await server.listen(); server.printUrls();'
```

This example replaces the web definition above. It still loads the selected
project's Vite config. Check its plugins, environment modes, API URLs and HMR
behavior; it is an option for Vite, not a wrapper for every frontend framework.
The `vite` import must resolve in the selected checkout.

## Registration fields

`register --project ROOT --file FILE` or `--file -` imports JSON. The input is
copied into local registration storage, not watched afterward. Unknown fields
are not a way to add capabilities: use the supported fields below.

| JSON field | CLI option | Meaning |
| --- | --- | --- |
| `name` | positional service ID | Short lowercase `[a-z0-9][a-z0-9_-]*` name; unique per stack |
| `repo` | `--repo` | Relative component directory; default CLI value `.` |
| `start` | arguments after `--` | Executable and arguments, required; no implicit shell |
| `port` | `-p`, `--port` | Required listening TCP port, unique in the registration |
| `label` | `--label` | Optional display label |
| `health` | `--health` | HTTP health URL; omission falls back to owned-port detection |
| `timeout` | `--timeout` | Readiness deadline in seconds; default 120 |
| `check` | `--check '...'` | Existing-environment validation command |
| `prepare` | `--prepare '...'` | Repair/install command; requires nonempty outputs |
| `inputs` | repeated `--input` | Files whose bytes affect the preparation fingerprint |
| `outputs` | repeated `--output` | Paths that must exist after preparation |
| `requires` | repeated `--require` | Required paths checked before preparation |
| `env_file` | `--env-file` | Metadata/config source; not automatic app injection |
| `env` | repeated `--env KEY=VALUE` | Explicit non-secret process overrides |
| `details` | `--login-env Label=KEY`, `--secret-env Label=KEY` | Display values read from configuration |

CLI check/prepare strings become `sh -c` commands. JSON check/prepare/start
values are argv arrays; use `["sh", "-c", "..."]` explicitly for shell syntax.
Placeholders `{project}` and `{checkout}` expand in start/check/prepare argv,
launch env values, env_file, and required/output paths. Input file names are
relative to the selected service folder; they do not expand placeholders.

```json
{
  "services": [
    {
      "name": "web",
      "repo": "frontend",
      "label": "Frontend",
      "port": 5173,
      "start": ["npm", "run", "dev", "--", "--port", "5173", "--strictPort"],
      "health": "http://localhost:5173/",
      "check": ["sh", "-c", "npm ls --depth=0 && node -e \"require.resolve('vite')\""],
      "prepare": ["npm", "ci"],
      "inputs": ["package.json", "package-lock.json", ".npmrc"],
      "outputs": ["node_modules/.bin/vite"]
    }
  ]
}
```

Adapt the check to the actual manifest, workspace layout and package manager.
This npm example is a useful minimum, not proof of an exact lockfile match.

**Update semantics:** registration replaces the entire matching service
definition, preserving other names. `--replace` replaces the whole list. Keep
existing config/health/details when updating one option. Prefer short IDs;
terminal names are truncated to 32 characters in the current implementation.

## Preparation behavior

1. Check the destination folder, `requires`, and env_file.
2. With neither check nor prepare, proceed without dependency validation.
3. With outputs present and a matching receipt, skip check and install.
4. With no previous receipt, outputs present and a check, run the check first.
   Passing it adopts the existing environment without installation.
5. Otherwise run prepare. If none is registered, report the setup requirement.
   Changed input fingerprints require preparation even if an import might pass.
6. After prepare, run check if provided, verify outputs, and confirm inputs did
   not change during setup. Only then save a successful receipt.

The fingerprint covers check/prepare argv, toolchain PATH and declared input
bytes. It does not automatically detect every tool binary/version change at the
same path or every manual package mutation. Declare tool-version files as inputs
and validate after changing toolchains.

Receipts are keyed by project/service/checkout under the runner's `prepared/`
directory. A receipt is evidence of prior successful setup, not a dependency
lockfile. Setup checks currently have a 60-second limit, preparation 900 seconds;
the UI operation timeout is 600 seconds. Run lengthy first-time setup explicitly
from the terminal rather than relying on a panel request to wait indefinitely.

The overlap guard checks known active source directories and declared output
paths. It cannot discover every external shared environment or another agent's
package mutation. Declare outputs accurately; coordinate shared installations.
Preparation receives the tool PATH, not the service's registered `env` overrides;
put setup-only requirements explicitly in its command or project script.

## Configuration and credentials

Use existing environment files through the framework's supported loader.
`--env-file` on the runner checks file availability, hashes its contents and
reads display metadata. It does **not** populate the service environment.

`details` may use `{"label":"Docs","value":"http://localhost:8000/docs"}`
or `{"label":"Password","env":"DEV_PASSWORD","secret":true}`. Values
should be actual development configuration, not invented accounts. Masking is
visual: local state and `status --json` can contain the resolved value. Avoid
secrets in `--env`, commands, logs or checked-in registration exports.

The metadata reader handles simple KEY=VALUE and quoted strings, not a complete
dotenv interpreter with expansion/multiline semantics. The application loader
remains authoritative. Metadata is captured with the launch; after a config
change use up/restart to refresh it. Runtime account creation is not automatically
extracted from logs or published through a metadata-update protocol.

## Troubleshooting

| Symptom | Inspect and act |
| --- | --- |
| CLI cannot find registration | Verify canonical root; use `--project`; do not register each feature as a new project |
| Missing `.venv/bin/python` | Verify target outputs and recorded setup; use existing environment only after import-origin checks |
| Missing npm/node from a GUI launch | Run up once from a correctly configured terminal; saved toolchain PATH is then available to Herdr |
| npx waits at an install prompt | Use installed project script; prepare dependencies explicitly |
| Port belongs to another process | Inspect owner before stopping anything; do not kill unrelated servers or silently move ports |
| Uvicorn process lives but app failed | Read logs and use application HTTP health, not just parent-process liveness |
| Shared-env update is rejected | Stop the owning preview deliberately or prepare a separate environment |
| Selected workspace differs from preview | Read transition error/actual cwd; repair destination, then retry |
| Failed rollback | Inspect actual processes and health; do not report the old preview as restored |
| Healthy server on a hidden high port | Managed registrations support valid ports; unmanaged discovery hides 49152–65535 |

Use `status`, `show`, `logs` and the Services panel before changing state files.
Do not hand-edit `stacks/` or receipts while operations are running. Use an
isolated `HERDR_RUN_STATE` directory for experiments; it must be consistent
between commands and UI to refer to the same registrations.
