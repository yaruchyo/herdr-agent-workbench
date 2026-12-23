# Agent Workbench

This folder is the editable source for the Herdr workbench. Run `./install.sh`
to generate shared modules, compile the macOS helper, install, and check the mods.

For `herdr-run` setup, worktree previews, startup optimization, or runner changes,
read [.agent/skills/herdr-run/SKILL.md](.agent/skills/herdr-run/SKILL.md).

## Read first

- Read the target Herdr home's `AGENTS.md` and `AGENTS.local.md` for the installed
  version's API and local notes. The default home is `~/.config/herdr-app`.
- Read `COLORS.md` for color changes and `ui/README.md` for shared geometry.
- Source lives here. Files under the app home's `mods/workbench-*` and
  `layouts/agent-workbench.json` are installed copies.

## Ownership

- `ui/geometry.json` owns dimensions and radii. Shared builders live in `ui/`.
- `scripts/sync-workbench-ui.py` distributes shared modules into all seven mods
  and updates geometry-owned layout fields. Edit canonical sources, then run it.
- Preserve the layout's compact inline node formatting: the sync script matches
  those lines. Keep the existing layout/mod names and state keys.
- The layout defines structure; `workbench-nav` owns project and terminal
  discovery/selection. Other panels consume the shared project/workspace model.
- Use `setShared` and layout commands for runtime state. Saved app state belongs
  to the installation, not this source folder.
- Herdr ships the status bar, terminal menu, pane assets, and program icons.

## Behavior to preserve

- Closing a project stops its managed services and retains agent and shell sessions.
  Switching projects keeps services running. Closing a terminal ends it.
- Project/checkout changes reuse sessions; new terminals start in the opened project.
- Worktree selection is a review choice: Project stays rooted at the opened project
  and maps each repository folder to its selected checkout; Commit and previews
  follow it. Only services of the selected repositories switch.
- Agents start, switch and inspect servers only through the workflow in
  `herdr-run --help` (register once under the opened project, `up NAME`,
  `worktree create BRANCH --repo PATH`, `switch BRANCH|main`). One environment per
  repository: worktrees link the primary's ignored `.env*`/`.venv`/`node_modules`.
  `switch` and Worktrees selection stay in sync in both directions.
- The editor autosaves with compare-before-write checks and recovery drafts.
- File clicks browse diffs; checkboxes/Space stage. Commit uses staged changes.
- Git operations retain their captured repository/checkout targets.
- Animate through native transitions. Use live Herdr data rather than polling it.
- Guard helper execution during `checking()`. Use the callback's own `cx`.
- Retain component attribution files.

## Validation

Run `python3 -B scripts/sync-workbench-ui.py --check`, then `./install.sh`.
The installer checks every mod. Also exercise changed behavior in the app and
inspect `herdr-app status`; a passing initial render does not test later UI states.
Use disposable repositories for testing Git/file mutations.

Historical `data/` fixture references in component docs are local development
records, not a test suite shipped here. Do not recreate those paths in someone's
live configuration. No Git initialization, commits, or publication is automatic.
