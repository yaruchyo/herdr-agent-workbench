# Registration and operation

## Contents

- [Commands](#commands)
- [Server groups](#server-groups)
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
| `herdr-run status` | Every registered server: state, URL, branch and checkout folder |
| `herdr-run status --json` | Machine-readable status; details can include secrets |
| `herdr-run show --project /work/app` | Read the local registration, not runtime state |
| `herdr-run register NAME ... -- COMMAND ARG...` | Merge a named definition into the local registration; no launch |
| `herdr-run unregister NAME --project /work/app` | Stop and remove a definition |
| `herdr-run up [NAME ...]` | Start servers (default: all of the current project) on their selected checkout |
| `herdr-run down [NAME ...]` | Stop servers; a stopped server stays stopped when the selection changes |
| `herdr-run restart NAME` | Restart one server (starts it when stopped) |
| `herdr-run up\|down\|restart --group APP` | The same for every server of one application; other servers keep running. Restart restarts running members and starts stopped ones in one step |
| `herdr-run status --group APP` | Only that group's servers |
| `herdr-run register NAME --update --group APP` | Couple: put a server into a group; no restart |
| `herdr-run register NAME --update --group ""` | Decouple: the server leaves its group and is listed on its own; no restart |
| `herdr-run logs NAME --lines 40` | Read the server terminal's recent output |
| `herdr-run switch BRANCH` / `switch main` | Select a feature for every repository that has it; running servers of those repositories restart; Herdr's Worktrees, Project and Commit follow |
| `herdr-run worktree create BRANCH --repo PATH` | Create the branch and its worktree together, linked to the shared environment |
| `herdr-run worktree list` / `link [PATH]` / `remove BRANCH [--discard]` | Inspect, repair links, clean up |

Commands work from anywhere inside the project, including inside a worktree.
Server names resolve in the current project first, then across registrations.
Groups resolve in the current project (or `--project`), ignoring case; give
names or `--group`, not both.

## Server groups

A group is one application's servers, e.g. `Cronvy` = Platform API, Apps
Catalog API and Frontend. Herdr's Services panel shows each group as one
foldable block with a running count and Start/Restart/Stop for all members.

- When registering several servers of one app, give them the same `--group`.
  A single-server app needs no group: it is a plain row in Services, whose name
  opens its URL. Ask the user when membership is unclear.
- Couple existing registrations with `--update --group APP`, decouple with
  `--update --group ""`, one command per server (a whole group: each member,
  listed by `status --group APP`). Neither restarts anything.
- Asked to start an app that has a group, run `herdr-run up --group APP`; use
  `up NAME` only to run one component alone.
- Services lists running, starting and failed servers only. A stopped server
  disappears from the panel and returns when started again.

## Project and checkout identity

`--project` is the folder opened in Herdr. Register **every** server of that
project under it, including servers in nested repositories:
`--repo 00_extended_apps/contact_form_crm`. Register once, never per feature.

The runner identifies a server's repository by Git identity (its common `.git`
directory), not by folder names. For each repository, one checkout is selected:
the primary or a feature worktree. The server's command runs in the matching
service folder of the selected checkout. Selecting a feature for one repository
never moves servers of other repositories.

Each repository has **one environment**: the primary checkout's ignored `.env*`,
`.venv`, `node_modules` (at the repository root and in each registered service
folder) and the registered `--output` paths. Worktrees symlink to them, so:

- configuration is read from the primary in every worktree;
- packages installed from any worktree are visible to all worktrees and main;
- removing a package removes it everywhere;
- a worktree that needs its own `.env` replaces the symlink with a real file.

Local data outside Git (SQLite databases, uploads) is shared the same way when
registered with `--share PATH` (repeatable, relative to the service folder):

```sh
herdr-run register crm ... --share data/crm.db -- .venv/bin/python app.py
```

SQLite follows the link and keeps its `-wal`/`-shm` files next to the real
database, so every worktree sees the same rows. A worktree that already has its
own copy is never overwritten: herdr-run warns "separate copies block the
shared …"; move the copy away and run `herdr-run worktree link`. Keep database
files ignored *and untracked* (`git rm --cached` files committed before the
ignore rule; a `.gitignore` entry does not untrack them).

Links are added when a worktree is created, selected in Herdr, switched to or
started, and by `herdr-run worktree link`. Existing files are never replaced.

## Python example

Assume `/work/app/backend` is already runnable with its own `.venv` and `/health`
endpoint. Register its normal command with paths relative to the service folder;
they resolve through the shared links in every worktree:

```sh
herdr-run register api --project /work/app --repo backend \
  --label 'Application API' --port 8000 \
  --health http://localhost:8000/health \
  --env-file .env \
  --login-env Email=DEV_EMAIL --secret-env Password=DEV_PASSWORD \
  -- .venv/bin/python -m uvicorn main:app --port 8000 --reload --env-file .env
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

Verify import origins: an editable install (`pip install -e .`) in the shared
`.venv` points at one checkout. Run the app as a script/module from its folder
(`python app.py`, `python -m uvicorn main:app`) so the selected checkout's code
wins, and assert it in `--check`, e.g.
`.venv/bin/python -c "import app, pathlib; assert pathlib.Path(app.__file__).resolve().is_relative_to(pathlib.Path.cwd().resolve())"`.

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
| `shared` | repeated `--share` | Local data (e.g. `data/crm.db`) linked from the primary into every worktree |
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

Receipts are keyed by project/service and the resolved environment (output
paths) under the runner's `prepared/` directory, so worktrees sharing one
environment verify it once; a feature with different dependency inputs is
checked and, when needed, prepared into that same shared environment. A receipt is evidence of prior successful setup, not a dependency
lockfile. Setup checks currently have a 60-second limit, preparation 900 seconds;
the UI operation timeout is 600 seconds. Run lengthy first-time setup explicitly
from the terminal rather than relying on a panel request to wait indefinitely.

The overlap guard refuses to modify an environment used by a running server that
keeps running; the server being (re)started and servers moving to another
checkout restart afterwards and are allowed. It checks recorded active folders
and declared output paths. It cannot discover every external shared environment or another agent's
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
| CLI cannot find registration | Verify the project root opened in Herdr; use `--project`; do not register each feature or nested repository as its own project |
| Missing `.venv/bin/python` | Verify target outputs and recorded setup; use existing environment only after import-origin checks |
| Missing npm/node from a GUI launch | Run up once from a correctly configured terminal; saved toolchain PATH is then available to Herdr |
| npx waits at an install prompt | Use installed project script; prepare dependencies explicitly |
| Port belongs to another process | Inspect owner before stopping anything; do not kill unrelated servers or silently move ports |
| Uvicorn process lives but app failed | Read logs and use application HTTP health, not just parent-process liveness |
| Shared-env update is rejected | Another running server uses that environment; stop it deliberately, then retry |
| `.env`/`.venv` missing in a worktree | `herdr-run worktree link PATH`; the primary must have them and Git must ignore them |
| Server runs an unexpected checkout | `herdr-run status` shows branch/folder per server; `herdr-run switch BRANCH` or `switch main` |
| Failed rollback | Inspect actual processes and health; do not report the old preview as restored |
| Healthy server on a hidden high port | Managed registrations support valid ports; unmanaged discovery hides 49152–65535 |

Use `status`, `show`, `logs` and the Services panel before changing state files.
Do not hand-edit `stacks/` or receipts while operations are running. Use an
isolated `HERDR_RUN_STATE` directory for experiments; it must be consistent
between commands and UI to refer to the same registrations.
