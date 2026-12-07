import { ServiceDiscovery } from "./services-discovery.js";
import { serviceRows } from "./services-model.js";

// The view's single entry point for services. herdr-run owns preview stacks
// (recipe, preparation, switching, state); this asks it and renders the answer.
// Preparation can install dependencies, so stack changes get a long timeout.
const SWITCH_MS = 600000;
const checkoutArgs = members => members.flatMap(([repo, cwd]) => ["--checkout", `${repo}=${cwd}`]);

export function createServices({exec, helper}) {
  const discovery = new ServiceDiscovery(exec);
  let stacks = [], error = null, loading = null;
  const cli = async (args, timeout = 30000) => {
    const result = await exec("python3", ["-B", helper, ...args], {timeout});
    if (result.code) throw Error((result.stderr || result.stdout || "herdr-run failed").trim().replace(/^herdr-run: /, ""));
    return (result.stdout || "").trim();
  };
  const load = () => loading ||= cli(["status", "--json"]).then(
    text => { stacks = JSON.parse(text || "[]"); error = null; },
  ).catch(failure => { error = String(failure.message || failure); })
    .finally(() => { loading = null; });
  // `workspace` is {name, members: [[git common dir, checkout]]}, captured when it was selected.
  const target = workspace => ["--from-herdr", "--json", "--workspace", workspace.name, ...checkoutArgs(workspace.members)];
  const outcome = text => { const value = JSON.parse(text || "{}"); return {results:value.results || [], warnings:value.warnings || []}; };
  return {
    scan: () => Promise.all([discovery.scan(), load()]),
    open: url => discovery.open(url),
    rows: state => serviceRows(discovery.processes, stacks, state),
    stacks: () => stacks,
    // Start/stop individual servers (or all of a project) on their selected checkouts.
    up: (root, name) => cli(["up", ...(name ? [name] : []), "--project", root, "--from-herdr"], SWITCH_MS),
    // Selecting a worktree switches the running services of its repositories in
    // every registration; other services and stopped servers are left alone.
    follow: async (workspace, generation) => outcome(await cli(["follow",
      ...(generation ? ["--generation", String(generation)] : []), ...target(workspace)], SWITCH_MS)),
    down: (root, name) => cli(["down", ...(name ? [name] : []), "--project", root, "--from-herdr"], SWITCH_MS),
    restart: (root, service) => cli(["restart", service, "--project", root, "--from-herdr"], SWITCH_MS),
    // `action` is up, down or restart, for every server of the group.
    group: (action, root, group) => cli([action, "--group", group, "--project", root, "--from-herdr"], SWITCH_MS),
    get error() { return error || discovery.error; },
  };
}
