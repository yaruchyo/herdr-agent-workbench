"""herdr-run's manual: `herdr-run --help` (overview) and `herdr-run help TOPIC`.

The help is the complete reference for agents; keep it in sync with behavior.
Lines stay within 80 columns.
"""

OVERVIEW = """\
herdr-run: dev servers and feature worktrees for projects opened in Herdr.
Read this first; `herdr-run help TOPIC` has the details for every part.

MODEL
  Project      The folder opened in Herdr (e.g. ~/work/cronvy). All servers of
               the project are registered under it, also those in nested
               repositories (e.g. 00_extended_apps/contact_form_crm).
  Environment  One per repository, in its primary (original) checkout: .env*,
               .venv, node_modules and registered --share data such as
               data/crm.db. Every worktree links to them, so all worktrees and
               main use the same configuration, packages and local data.
  Feature      A branch. `worktree create BRANCH` creates the branch and its
               worktree together at PROJECT/.worktrees/BRANCH/<repo path>.
  Selection    Per repository: the primary checkout or one feature worktree.
               `herdr-run switch` and Herdr's Worktrees panel change the same
               selection; they stay in sync in both directions.
  Group        Two or more servers of one application, e.g. group "Cronvy" =
               its backend, apps catalog and frontend. Herdr's Services panel
               shows each group as one foldable block; `--group` starts, stops
               and restarts them together. Ungrouped servers are listed on
               their own. Couple a server: register NAME --update --group APP;
               decouple it: register NAME --update --group "" (help register).

THE WORKFLOW (commands work from anywhere inside the project)
  1. herdr-run status
       What is registered and running, by group. Reuse what exists.
  2. Not registered yet? Register it once (herdr-run help register):
       herdr-run register NAME --project PROJECT --repo REPO_PATH \\
         [--group APP] --port PORT --health URL [--share data/app.db] \\
         -- COMMAND ...
       An application with two or more servers: give each the same --group.
       A single-server app needs no group. Unsure which servers belong
       together? Ask the user.
  3. herdr-run worktree create BRANCH --repo REPO_PATH
       New feature: branch + worktree + links to the shared environment.
       Work only inside the printed folder.
  4. herdr-run up --group APP        (one server alone: herdr-run up NAME)
       Start an application: all servers of its group, each on its
       repository's current selection. Asked to "start the server" of an app
       that has a group? Start the group.
  5. herdr-run switch BRANCH        (back: herdr-run switch main)
       Run the feature: its repositories' running servers restart on the
       worktree, others keep running. Herdr's Worktrees, Project tree and
       Commit follow. This changes what the user sees: switch only when asked
       to preview, or when the user is not reviewing something else.
  6. herdr-run logs NAME | herdr-run status
       Diagnose. Failures name the server and keep the previous one running.
  7. herdr-run worktree remove BRANCH
       Finish (after the user's commit/merge request). Servers running from it
       move back to main first. Add --discard only when told to drop work.

COMMANDS
  status [--group G] [--json]       servers: state, URL, branch, folder, error
  up [NAME ...]                     start (default: all servers of the project)
  down [NAME ...]                   stop (default: all servers of the project)
  restart NAME                      restart a server (starts it when stopped)
  up|down|restart --group G         the same for every server of group G
  register NAME --update --group G  couple: put a server into group G
  register NAME --update --group "" decouple: the server is listed on its own
  logs NAME [--lines N]             recent output of a server
  switch BRANCH|main                select a feature for its repositories
  worktree create|list|link|remove  feature worktrees (help worktrees)
  register NAME ... -- COMMAND      register or replace a server (help register)
  register NAME --update [options]  change some options, keep the rest
  unregister NAME [--project P]     stop and remove a server's registration
  show [--project P]                registration JSON (may contain secrets)
  help [TOPIC]                      this manual
  Options: --project P selects a project explicitly (default: the registered
  project containing the current folder; inside a worktree, its project).

RULES
  - Never start a registered server another way or on its port.
  - Never create feature worktrees with plain `git worktree add` or another
    tool's worktree feature: they would miss the shared environment links.
  - Installing or removing a package affects every worktree and main.
  - --share data is the user's real data. Tests use a temporary database;
    schema changes reach every worktree at once; never commit database files.
  - Keep secrets in .env files and refer to them by name; never print them.
  - Do not edit the JSON state files by hand; use the commands.

TOPICS (herdr-run help TOPIC)
  register        every registration option, its purpose, examples, --update
  servers         up/down/restart/switch: what restarts, Herdr sync, recovery
  worktrees       layout, create/list/link/remove, links, cleanup
  environments    shared .env/.venv/node_modules/--share data and their rules
  preparation     dependency checks and installs: when they run, the guard
  internals       state files, terminals, saved PATH, what changes them
  troubleshooting symptom -> action
  optimization    slow starts and high CPU: measure, then fix the cause
"""

REGISTER = """\
herdr-run register: tell herdr-run how to run a server (once per server).

Registration only writes ~/.local/state/herdr-run/registrations/; it starts
nothing. Re-registering a NAME replaces its whole definition (options left out
reset to defaults). To change some options and keep the rest, use --update.

  herdr-run register NAME --project PROJECT --repo REPO_PATH --port PORT \\
    --health URL [--group APP] [--label TEXT] [--timeout SECONDS] \\
    [--env-file PATH] \\
    [--check 'CMD'] [--prepare 'CMD'] [--input FILE ...] [--output PATH ...] \\
    [--share PATH ...] [--env KEY=VALUE ...] [--require PATH ...] \\
    [--login-env Label=KEY ...] [--secret-env Label=KEY ...] -- COMMAND ARG ...

BEFORE REGISTERING
  Find how the project already runs: README/AGENTS.md, package.json scripts,
  Makefile, Procfile, docker-compose, the app's config. Note the start command,
  port, a URL that answers when ready, the .env it reads, how dependencies are
  installed, and local data it keeps outside Git (database file, uploads).

OPTIONS AND WHY
  NAME          Short lowercase id ([a-z0-9][a-z0-9_-]*), unique on the machine
                is best: other commands find servers by NAME.
  --project     The folder opened in Herdr, absolute. One project holds all of
                its servers, including those in nested repositories.
  --repo        The server's folder relative to the project ('.' = the project
                folder itself), e.g. 00_extended_apps/contact_form_crm. The
                server's Git repository is found from this folder.
  COMMAND       Runs in that folder inside the selected checkout (primary or a
                worktree). Use paths relative to it: .venv/bin/python app.py,
                npm run dev, node_modules/.bin/vite. They resolve through the
                worktree's links, so one command works everywhere. No shell is
                used; wrap shell syntax as: sh -c '...'.
  --port        The TCP port it listens on; unique per project. A conflict
                fails instead of silently moving (use the app's strict-port
                option, e.g. vite --strictPort).
  --health      HTTP URL returning 2xx/3xx only when the app is really ready.
                Without it, owning the port counts as ready (weaker).
  --group       The application this server belongs to (up to 40 chars, any
                case), e.g. "Cronvy" for its backend, catalog and frontend.
                Services shows a group as one foldable block; `up/down/restart
                --group` act on all of it. Give it to apps with two or more
                servers, all with the same name; a single-server app needs no
                group and is listed on its own. Ask the user when it is unclear
                which servers belong together. Changing only the group never
                restarts anything (see COUPLE AND DECOUPLE below).
  --label       Display name in Services and status (default: NAME).
  --timeout     Seconds to wait for health after start (default 120).
  --env-file    The .env the app loads, relative to the server folder (.env).
                Used for login details shown in Services and to restart when
                the config changes. It does not inject variables: the app or
                COMMAND must load it (e.g. uvicorn --env-file .env).
  --check       Fast, side-effect-free test that the installed dependencies
                match and the code is imported from this checkout. Runs when
                its inputs change (help preparation). Example:
                  .venv/bin/python -c "import app, pathlib; assert
                  pathlib.Path(app.__file__).resolve().is_relative_to(
                  pathlib.Path.cwd().resolve())"
  --prepare     Installs what --check found missing, into the shared
                environment: uv pip install --python .venv/bin/python -r
                pyproject.toml, npm install. Noninteractive, bounded.
  --input       Files whose content decides when to re-check (repeatable):
                pyproject.toml, uv.lock, package.json, package-lock.json.
  --output      What --prepare creates (repeatable): .venv, node_modules. Also
                linked into every worktree, so the environment stays shared.
  --share       Local data outside Git every worktree must use (repeatable),
                relative to the server folder: data/crm.db, uploads. Linked
                from the primary like .env (help environments).
  --env         Non-secret launch overrides KEY=VALUE (repeatable).
  --require     Paths that must exist before starting (repeatable), e.g. a
                sibling template folder the server reads.
  --login-env / --secret-env  Label=ENV_KEY: values read from --env-file and
                shown in Services (secret ones masked).
  Placeholders: {project} = the project folder, {checkout} = the server folder
  in the selected checkout. Relative paths are usually simpler.

UPDATE SOME OPTIONS
  herdr-run register NAME --update [options] [-- NEW COMMAND ...]
  Given single-value options replace the old value; repeatable options
  (--share, --input, --output, --require, --env, logins) are added. Adding
  --share/--output links it into existing worktrees immediately. A running
  server uses the change after `herdr-run restart NAME`. To remove a list entry,
  re-register the full definition (see `herdr-run show`).

COUPLE AND DECOUPLE (groups; no restart, running servers keep running)
  herdr-run register NAME --update --group APP   couple: NAME joins group APP
  herdr-run register NAME --update --group ""    decouple: NAME stands alone
  Couple servers into one group, one command per server:
    herdr-run register platform --update --group Cronvy
    herdr-run register catalog --update --group Cronvy
    herdr-run register frontend --update --group Cronvy
  Decouple one server: it leaves the group and is listed on its own:
    herdr-run register crm --update --group ""
  Decouple a whole group: run that for every member. `herdr-run status
  --group APP` lists them. Moving a server to another group is the same
  command with the other name. Services follows on its next refresh.

EXAMPLES
  Python app in a nested repository with a SQLite database:
    herdr-run register crm --project ~/work/cronvy \\
      --repo 00_extended_apps/contact_form_crm --port 5050 \\
      --health http://127.0.0.1:5050/ --env-file .env \\
      --check '.venv/bin/python -c "import flask, app"' \\
      --prepare 'uv pip install --python .venv/bin/python -r pyproject.toml' \\
      --input pyproject.toml --output .venv --share data/crm.db \\
      -- .venv/bin/python app.py
  FastAPI with uvicorn (the second --env-file is uvicorn's own):
    herdr-run register api --project ~/work/app --repo backend --port 8000 \\
      --health http://localhost:8000/health --env-file .env \\
      -- .venv/bin/python -m uvicorn main:app --port 8000 --reload \\
         --env-file .env
  Vite frontend:
    herdr-run register web --project ~/work/app --repo frontend --port 5173 \\
      --health http://localhost:5173/ --check 'npm ls --depth=0' \\
      --prepare 'npm install' --input package.json --input package-lock.json \\
      --output node_modules -- npm run dev -- --port 5173 --strictPort

SEVERAL AT ONCE
  herdr-run register --project ROOT --file FILE (or --file - for stdin) with
  {"services":[{"name":"api","repo":"backend","port":8000,"start":[...],
  "health":"...","check":["sh","-c","..."],"prepare":[...],"inputs":[...],
  "outputs":[...],"shared":[...],"env_file":".env","details":[...],
  "group":"App"}]}
  --replace replaces the project's whole list.

REMOVE
  herdr-run unregister NAME [--project P]   stops it and removes its definition.
"""

SERVERS = """\
herdr-run up / down / restart / switch / status / logs: running servers.

STARTING AND STOPPING
  herdr-run up [NAME ...]     Starts servers (default: all of the current
                              project) in their repository's selected checkout.
                              Prepares dependencies first (help preparation),
                              then waits until --health answers.
  herdr-run down [NAME ...]   Stops servers (default: all of the project).
  herdr-run restart NAME      Restarts one server (starts it when stopped).
  NAME is looked up in the current project first, then in all registrations.
  Run the first `up` of a project from a terminal: it records the toolchain
  PATH that Herdr (with its minimal PATH) uses later (help internals).

GROUPS (one application's servers)
  herdr-run up --group APP       Starts every server of the group together;
                                 healthy running members are kept.
  herdr-run down --group APP     Stops the group's servers only.
  herdr-run restart --group APP  Restarts running members and starts stopped
                                 ones, in one step.
  herdr-run status --group APP   Only that group's servers.
  The group is looked up in the current project (or --project), ignoring
  case; give server names or --group, not both. Servers of other groups keep
  running. Herdr's Services panel shows one foldable block per group with the
  same Start/Stop/Restart, and ungrouped servers as plain rows; it lists
  running, starting and failed servers only, so a stopped server disappears
  from it until it is started again. Couple/decouple: help register.

SELECTION AND SWITCHING
  Each repository has one selected checkout: its primary or a feature worktree.
  `herdr-run switch BRANCH` selects, for every repository of the project that
  has BRANCH checked out, that worktree; `switch main` (or master/primary)
  selects the primary checkouts. Selecting a worktree in Herdr does the same.
  - Running servers of those repositories restart in the new checkout.
  - Servers of other repositories keep running untouched.
  - Stopped servers stay stopped; `up` later starts them on the selection.
  - Repositories without servers just change what Herdr shows.
  - Re-selecting what already runs restarts nothing.
  Ownership is decided by Git repository identity (the shared .git folder),
  never by folder names, so nested and separately registered repositories
  match correctly.

WHAT COUNTS AS A CHANGE
  A server restarts when its launch specification differs from the running
  one: checkout folder, command, port, health URL, launch env, toolchain PATH,
  --env-file content, or dependency inputs. Unchanged healthy servers are kept.
  Ordinary code edits do not restart anything; the app's own reloader (e.g.
  uvicorn --reload, Vite HMR) picks them up.

HERDR STAYS IN SYNC
  - Selecting a worktree in Herdr runs the same switch for its repositories.
  - `herdr-run switch` also selects that worktree in Herdr (Worktrees, Project
    tree and Commit follow). A switch therefore changes the user's view.
  - New terminals in Herdr always start in the project folder.

READINESS, FAILURE AND RECOVERY
  Ready means: its terminal is alive, the process tree owns --port, and
  --health answers 2xx/3xx (if registered) before --timeout. If a start fails,
  the new processes are stopped and the previous launch of those servers is
  restarted; status/logs show the error and which checkout runs now. Unrelated
  servers keep running throughout. A newer switch supersedes an older one in
  progress; Stop cancels pending starts and never triggers a restart.

STATUS AND LOGS
  herdr-run status        every registered server, under its group: state
                          (ready, starting, unhealthy, failed, stopped), URL,
                          branch, folder and the last error.
  herdr-run status --json machine-readable (may include login values).
  herdr-run logs NAME     the server terminal's recent output (--lines N).
"""

WORKTREES = """\
herdr-run worktree: one Git branch + worktree per feature, same name for both.

  herdr-run worktree create BRANCH [--repo PATH ...] [--from REF] [--link PATH]
  herdr-run worktree list [--repo PATH ...]
  herdr-run worktree link [FOLDER ...] [--link PATH ...]
  herdr-run worktree remove BRANCH [--repo PATH ...] [--discard]

LAYOUT
  Worktrees live at PROJECT/.worktrees/BRANCH/<repo path inside the project>,
  e.g. cronvy/.worktrees/feature/maps/00_extended_apps/contact_form_crm.
  --project defaults to the registered project containing the current folder;
  --repo (relative to the project, repeatable) defaults to the repository
  containing the current folder. A feature spanning several repositories uses
  the same branch name in each. `.worktrees/` is excluded from the enclosing
  repository via .git/info/exclude (local, never committed).

CREATE
  Creates the branch (from the repository's current HEAD, or --from REF) and
  its worktree in one step, then links the shared environment. Uncommitted
  changes stay where they are; nothing is stashed or moved. Prints the folder:
  work only there. Fails if the branch or folder already exists.

LINKS (one environment per repository)
  Linked from the primary checkout into the worktree, when Git ignores them:
    - .env*, .venv, node_modules in the repository root and in every
      registered server folder;
    - registered --output paths and --share data;
    - any --link PATH given.
  Links are added on create, when the worktree is selected in Herdr, on
  switch/up, and by `worktree link`. Existing files are never replaced. If a
  --share path exists as a separate copy (e.g. an empty database created
  before linking), herdr-run warns "separate copies block the shared ...":
  move the copy away (e.g. mv data/crm.db data/crm.db.backup), run
  `herdr-run worktree link`, then restart the named servers (they keep the
  files they already opened).

LIST
  Every checkout with its branch and number of uncommitted changes, for the
  repositories of the project's registered servers (or --repo).

REMOVE
  Without --repo, removes the feature's checkouts in every repository under
  PROJECT/.worktrees/BRANCH. Servers running from them move back to main
  first. Then each worktree folder (its links only, never the linked
  originals) and its local branch are deleted.
  It refuses uncommitted changes or a branch not merged into the primary's
  current branch unless --discard is given (this deletes that work). It also
  refuses while a terminal or agent works inside the folder: close it or cd
  elsewhere, then retry. Remote branches are never deleted. Registrations stay;
  Herdr's selection falls back to the project checkout if it showed the
  removed worktree.

COMMIT, MERGE, PUSH
  Ordinary Git in the worktree; herdr-run does not commit, push or merge.
  Committing changes nothing in herdr-run; the server keeps running.
"""

ENVIRONMENTS = """\
herdr-run environments: one shared environment per repository.

WHAT IS SHARED
  Configuration  .env, .env.* (Git-ignored ones) of the primary checkout.
  Packages       .venv, node_modules and registered --output paths.
  Local data     registered --share paths (SQLite databases, uploads).
  Every worktree links to the primary's files, so all worktrees and main use
  one configuration, one installed package set and one copy of the data.

PACKAGES
  - Install from any worktree into the shared environment with the project's
    package manager, e.g. `uv pip install --python .venv/bin/python PKG` or
    `npm install PKG`, declare it in the manifest, then
    `herdr-run restart NAME`.
  - Installed packages are visible in every worktree and main immediately;
    removing one breaks every worktree that needs it.
  - Registered --check/--prepare handle declared dependencies automatically on
    the next up/switch (help preparation).
  - Editable installs (pip install -e) point at one checkout. Run apps as
    scripts/modules from their folder and assert the import origin in --check.
  - `npm ci` deletes node_modules; through a link that replaces the shared
    folder with a private one. Prefer `npm install` as --prepare.

CONFIGURATION
  - A worktree reads the primary's .env. To give one worktree its own config,
    replace its .env link with a regular file (it stays private, ignored).
  - Changing the primary's .env changes it for every worktree.

LOCAL DATA (--share)
  - Register it: herdr-run register NAME --update --share data/crm.db
  - It is the user's real data: code running in any worktree reads and writes
    it. SQLite follows the link and keeps -wal/-shm next to the real file.
  - Tests must use a temporary database, never the shared file.
  - Schema changes (new tables/columns) apply to every worktree at once: keep
    them compatible with main.
  - Risky experiment: copy instead of link, in that worktree only, and tell the
    user: rm data/crm.db && cp PRIMARY_REPO/data/crm.db data/crm.db
    (PRIMARY_REPO = the repository's original folder).
  - Database files must be ignored and untracked. `.gitignore` does not untrack
    files committed earlier: `git rm --cached FILE` (ask the user first).
    Never commit them; if `git status` shows them, stop and ask.
"""

PREPARATION = """\
herdr-run preparation: dependency checks and installs before a start.

WHEN IT RUNS
  Before a server starts or switches (up, restart, switch), per server:
  1. The folder, --require paths and --env-file must exist.
  2. Without --check and --prepare: no dependency validation.
  3. If --output paths exist and a receipt matches, nothing runs (warm start).
  4. Otherwise --check runs (60 s limit). Passing records a receipt: an
     existing environment is adopted without installing.
  5. If the check fails, --prepare runs (900 s limit), then --check again, and
     every --output must exist. Only then is a receipt recorded.
  6. Without --prepare, a failing check stops the start and reports why.

RECEIPTS
  Stored in ~/.local/state/herdr-run/prepared/, keyed by project, server and
  the real (resolved) environment path. Worktrees sharing one environment
  share the receipt, so switching never re-installs. A receipt is invalid when
  the --check/--prepare commands, the toolchain PATH or the bytes of an --input
  file change (e.g. a feature edits pyproject.toml): then the check runs again
  and installs into the shared environment if needed.

THE GUARD
  herdr-run refuses to install into an environment that a running server which
  keeps running uses (error "environment update overlaps the running
  preview"). The server being started/switched itself is allowed. Stop the
  other server deliberately, then retry.

LIMITS
  The Herdr panel waits up to 600 s; run long first-time installs from a
  terminal (`herdr-run up NAME`). Preparation gets the toolchain PATH, not the
  server's --env values; put setup-only needs into the --prepare command.
"""

INTERNALS = """\
herdr-run internals: where state lives and what changes it.

STATE (plain JSON, no database; ~/.local/state/herdr-run/, override with
HERDR_RUN_STATE)
  registrations/<project>.json  server definitions (register/unregister)
  stacks/<project>.json         runtime: the selected checkout per server
                                ("selected"), the servers that should run
                                ("requested"), the current/last good launch,
                                transition phase, errors, timings, saved PATH
  prepared/*.json               dependency receipts (help preparation)
  selection.json                last `switch`, read by Herdr to follow it
  *.lock                        short locks serializing concurrent commands
  Herdr's own UI state is in ~/.config/herdr-app/shared.json. Links are
  symlinks in the worktrees; exclude rules live in each repository's
  .git/info/exclude.

WHAT CHANGES WHAT
  register / --update / unregister   registrations
  up / down / restart / switch        stacks (and processes)
  Herdr Worktrees selection           stacks via the same switch logic
  worktree create / link              links in that worktree only
  worktree remove                     moves its servers to main, deletes the
                                      worktree + branch; state stays valid
  git commit / merge / push           nothing in herdr-run
  A selected checkout that no longer exists falls back to the primary.

PROCESSES
  Servers run in persistent hc terminals (named <project-id>-<server>), not as
  children of the command, so they survive the terminal or agent that started
  them. `herdr-run logs NAME` reads their output; Herdr's Services panel shows
  and controls them. Ports are checked: a port owned by a foreign process is
  never killed; the start fails instead.

TOOLCHAIN PATH
  The first terminal `up` of a project records PATH (without .venv or
  node_modules entries). Later commands from any terminal or from Herdr reuse
  it, so a different terminal cannot restart unrelated servers by accident.

SAFETY
  herdr-run never commits, pushes, merges, stashes or resets. It never edits
  project files except the links it adds and .git/info/exclude entries.
"""

TROUBLESHOOTING = """\
herdr-run troubleshooting: symptom -> action.

  No registered server named X     `herdr-run status`; register it, or pass
                                   --project for another project.
  No registered project for ...    Run inside the project, or pass --project.
  has no server group X            The error lists the project's groups; couple
                                   servers: register NAME --update --group X
  A one-server group in Services   Decouple it (a plain row then):
                                   register NAME --update --group ""
  Stopped server not in Services   Expected: the panel lists running servers.
                                   `herdr-run up NAME` / `up --group APP`.
  Run `herdr-run up` once from a terminal
                                   Herdr lacks the toolchain PATH: run the
                                   first `up` of the project in a terminal.
  configuration file unavailable   --env-file is missing in the selected
                                   checkout: check the primary has it and the
                                   worktree links it (`worktree link`).
  setup check failed               Read the output; install into the shared
                                   environment or register --prepare.
  preparation failed               Read the install output; fix the manifest or
                                   the command, then `herdr-run up NAME`.
  environment update overlaps the running preview
                                   Another running server uses that
                                   environment; stop it deliberately, retry.
  Port P belongs to another process
                                   Find it (lsof -nP -iTCP:P -sTCP:LISTEN);
                                   never kill unrelated processes; ask.
  did not become healthy           `herdr-run logs NAME`; check --health URL,
                                   --port and that the app binds that port.
  App shows no/old data in a worktree
                                   The data is not shared: register --share
                                   PATH (--update), move separate copies away,
                                   `herdr-run worktree link`, restart.
  separate copies block the shared ...
                                   Move that copy away, `worktree link`,
                                   restart the named servers.
  .env/.venv missing in a worktree `herdr-run worktree link FOLDER`; the
                                   primary must have them and Git must ignore
                                   them.
  Server runs the wrong checkout   `herdr-run status` shows branch and folder;
                                   `herdr-run switch BRANCH` or `switch main`.
  Code imported from main in a feature
                                   An editable install points at main: run as
                                   script/module from the folder; assert the
                                   import origin in --check.
  worktree remove refuses          Uncommitted/unmerged work: commit or ask the
                                   user about --discard. Processes inside:
                                   close those terminals/agents, retry.
  Herdr does not follow a switch   Open the project in Herdr; the selection
                                   follows when Herdr runs. `status` remains
                                   the source of truth for servers.
"""

OPTIMIZATION = """\
herdr-run optimization: measure first, then fix the actual cause.

MEASURE
  `herdr-run status --json` shows transition timings: prepare, stop,
  start_and_ready, total. Separate cold first start from warm switches; repeat
  warm switches with unchanged inputs. `herdr-run logs NAME` and
  `ps -axo pid,%cpu,etime,comm -r` show slow startup and idle CPU.

CHEAPEST FIXES FIRST
  1. Reuse the shared environment: a matching receipt skips checks entirely;
     keep --input to the real manifests/locks so receipts stay valid.
  2. Native file watching: uvicorn needs `watchfiles` (else it polls every
     file); exclude .venv/node_modules/build output from reloaders; Vite uses
     native watching unless polling is configured.
  3. Supported dev options of the framework (caches, lighter dev modes).
  4. Servers start in parallel; there is no start ordering. If B needs A, use
     the app's retry/readiness behavior.
  5. If the app rebuilds on every start, use its documented cache option or
     propose a small, explicit project change; never patch startup silently.

AVOID
  A second package manager, per-worktree environments, copying .venv folders
  (absolute paths inside break), polling watchers on local disks, and promises
  of "instant" or "zero CPU". Report measured before/after numbers.
"""

TOPICS = {
    "register": REGISTER,
    "servers": SERVERS,
    "worktrees": WORKTREES,
    "environments": ENVIRONMENTS,
    "preparation": PREPARATION,
    "internals": INTERNALS,
    "troubleshooting": TROUBLESHOOTING,
    "optimization": OPTIMIZATION,
}

# `herdr-run COMMAND --help` opens the topic that explains COMMAND.
COMMAND_TOPICS = {
    "register": "register", "unregister": "register", "show": "register",
    "up": "servers", "down": "servers", "restart": "servers", "switch": "servers",
    "status": "servers", "logs": "servers",
    "worktree": "worktrees",
}


def text(topic=None):
    if not topic:
        return OVERVIEW
    if topic not in TOPICS:
        raise ValueError(f"Unknown help topic {topic!r}. Topics: {', '.join(TOPICS)}")
    return TOPICS[topic]
