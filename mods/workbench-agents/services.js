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
  // `workspace` is {name, members: [[repo, checkout]]}, captured when it was selected.
  const target = (root, workspace) => ["--from-herdr", "--project", root, "--workspace", workspace.name, ...checkoutArgs(workspace.members)];
  return {
    scan: () => Promise.all([discovery.scan(), load()]),
    open: url => discovery.open(url),
    rows: state => serviceRows(discovery.processes, stacks, state),
    stacks: () => stacks,
    up: (root, workspace) => cli(["up", ...target(root, workspace)], SWITCH_MS),
    // Selecting a worktree moves a running preview there; a stopped one stays stopped.
    async follow(root, workspace, generation) {
      await load();
      if (error) throw Error(error);
      if (!stacks.some(s => s.project === root && s.desired === "running")) return "The preview is not running";
      return cli(["up", "--if-running", ...(generation ? ["--generation", String(generation)] : []),
        ...target(root, workspace)], SWITCH_MS);
    },
    down: root => cli(["down", "--project", root]),
    restart: (root, service) => cli(["restart", service, "--project", root], SWITCH_MS),
    get error() { return error || discovery.error; },
  };
}
