import { parseListeners, parseFolders } from "./services-model.js";

const LSOF = "/usr/sbin/lsof";

// Reads local listening processes through an injected exec. It never holds a
// view context; callers decide when to scan and when to redraw.
export class ServiceDiscovery {
  constructor(exec) { this.exec = exec; this.processes = []; this.error = null; this.running = null; }

  scan() {
    // Overlapping timer ticks share the scan already in progress.
    this.running ||= this.read().finally(() => { this.running = null; });
    return this.running;
  }

  async read() {
    try {
      const listening = await this.exec(LSOF, ["-nP", "-w", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], {timeout: 10000});
      // lsof exits 1 when nothing matches.
      if (listening.code > 1) throw Error(listening.stderr || "Could not list listening processes");
      const processes = parseListeners(listening.stdout);
      if (processes.length) {
        const folders = await this.exec(LSOF, ["-w", "-a", "-p", processes.map(p => p.pid).join(","), "-d", "cwd", "-Fpn"], {timeout: 10000});
        if (folders.code > 1) throw Error(folders.stderr || "Could not read process folders");
        const cwd = parseFolders(folders.stdout);
        for (const process of processes) process.cwd = cwd.get(process.pid) || null;
      }
      this.processes = processes;
      this.error = null;
    } catch (error) {
      // Keep the last good list; a transient failure must not empty the panel.
      this.error = String(error.message || error);
    }
  }

  async open(url) {
    const chrome = await this.exec("open", ["-a", "Google Chrome", url], {timeout: 10000});
    if (chrome.code === 0) return;
    const fallback = await this.exec("open", [url], {timeout: 10000});
    if (fallback.code !== 0) throw Error(fallback.stderr || "Could not open " + url);
  }
}
