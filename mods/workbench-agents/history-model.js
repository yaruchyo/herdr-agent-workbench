export const historyIdentity = value => value ? JSON.stringify([value.instance, value.sessionID, value.generation]) : "";

export function historyRows(rows) {
  return (rows || []).filter(row => typeof row.id === "string").map(row => {
    const text = typeof row.text === "string" ? row.text : "";
    const attachments = (row.files || []).join(", ");
    return {...row, text, preview:text.replace(/\s+/g, " ").trim() || attachments || "Empty message",
      detail:[text, attachments].filter(Boolean).join("\n\n")};
  });
}

export function mergeHistory(previous, incoming) {
  const rows = new Map(previous.map(row => [row.id, row]));
  for (const row of historyRows(incoming)) rows.set(row.id, row);
  return [...rows.values()].sort((a,b) => a.created - b.created || a.id.localeCompare(b.id));
}

export function historyTarget(rows, terminal, live) {
  const row = rows.find(row => row.address === terminal);
  if (!row) return null;
  const registration = live.find(item => item.address === row.address)?.labels?.["workbench.history"];
  return {...row, registration:typeof registration === "string" ? registration : null};
}
