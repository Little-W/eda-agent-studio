function legacyFileToTask(node) {
  const raw = node;
  const data =
    raw.data !== null && typeof raw.data === "object" && !Array.isArray(raw.data) ? raw.data : {};
  const position =
    raw.position !== null && typeof raw.position === "object" ? raw.position : { x: 0, y: 0 };
  return {
    id: String(raw.id ?? ""),
    kind: "task",
    position,
    data: {
      label: String(data.label ?? ""),
      content: String(data.content ?? ""),
    },
  };
}
export function normalizeLegacyNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  const out = [];
  for (const item of nodes) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const node = item;
    out.push(String(node.kind ?? "") === "file" ? legacyFileToTask(node) : node);
  }
  return out;
}
