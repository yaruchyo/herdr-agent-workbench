import net from "node:net";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";

export const runtimeDirectory = () => path.join(os.homedir(), ".cache", "herdr-history");
export const terminalKey = (core, terminal) => createHash("sha256").update(`${core}\n${terminal}`).digest("hex").slice(0, 24);

export async function startBridge({core, terminal, describe, handle, directory = runtimeDirectory()}) {
  await fs.mkdir(directory, {recursive:true, mode:0o700});
  const instance = randomUUID();
  const key = terminalKey(core, terminal);
  const registration = path.join(directory, `${key}.json`);
  const socket = path.join(directory, `${key}-${instance.slice(0, 8)}.sock`);
  const clients = new Set();
  let closed = false, writes = Promise.resolve();
  const snapshot = () => ({protocol:1, instance, terminal, core, socket, ...describe()});
  const publish = () => {
    const value = JSON.stringify(snapshot());
    writes = writes.catch(() => {}).then(async () => {
      if (closed) return;
      const temporary = `${registration}.${instance}.tmp`;
      await fs.writeFile(temporary, value, {mode:0o600});
      await fs.rename(temporary, registration);
    });
    return writes;
  };
  const server = net.createServer(client => {
    const cancellation = new AbortController();
    clients.add(client);
    client.setTimeout(20000, () => client.destroy());
    client.on("error", () => {});
    client.on("close", () => { clients.delete(client); cancellation.abort(); });
    let input = "", started = false;
    client.setEncoding("utf8");
    client.on("data", async chunk => {
      if (started) return;
      input += chunk;
      if (input.length > 16384) { client.destroy(); return; }
      if (!input.includes("\n")) return;
      started = true;
      try {
        const request = JSON.parse(input.slice(0, input.indexOf("\n")));
        if (request.instance && request.instance !== instance) throw Error("OpenCode restarted. Refresh history.");
        const result = request.method === "describe" ? snapshot() : await handle(request, cancellation.signal);
        if (!client.destroyed) client.end(JSON.stringify({ok:true, result}) + "\n");
      } catch (error) {
        if (!client.destroyed) client.end(JSON.stringify({ok:false, error:String(error.message || error)}) + "\n");
      }
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve); });
  await fs.chmod(socket, 0o600);
  await publish();
  return {instance, registration:path.basename(registration), publish, async close() {
    closed = true;
    for (const client of clients) client.destroy();
    await new Promise(resolve => server.close(resolve));
    await writes.catch(() => {});
    const current = await fs.readFile(registration, "utf8").then(JSON.parse).catch(() => null);
    if (current?.instance === instance) await fs.unlink(registration).catch(() => {});
    await fs.unlink(socket).catch(() => {});
  }};
}
