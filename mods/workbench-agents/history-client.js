import { exec, appHome, home, watchFolder } from "herdr";

export const historyDirectory = () => home() + "/.cache/herdr-history";
export const watchHistory = () => watchFolder(historyDirectory());
export async function historyRequest(target, request) {
  const response = await exec("python3", ["-B", appHome() + "/mods/workbench-agents/history_bridge.py",
    JSON.stringify({...request, terminal:target.address, registration:target.registration})], {timeout:22000});
  if (response.code) throw Error(response.stderr || "History helper failed");
  let result;
  try { result = JSON.parse(response.stdout); } catch { throw Error("Invalid history response"); }
  if (!result.ok) throw Error((result.error || "OpenCode history unavailable").replace(/Refresh history\./g,"Updating history…"));
  return result.result;
}
