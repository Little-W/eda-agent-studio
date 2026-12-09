export const GRAPH_OP_NAMES = [
  "create_node",
  "remove_node",
  "update_node_data",
  "connect",
  "disconnect",
  "create_group",
  "set_group_members",
];
export function opGroupOf(op) {
  const name = String(op?.op ?? "");
  return GRAPH_OP_NAMES.includes(name) ? "graph" : null;
}
export function unknownOpsOf(ops) {
  return (ops ?? []).filter((op) => opGroupOf(op) === null).map((op) => String(op?.op ?? ""));
}
export const ALLOWED_OP_NAMES_TEXT = GRAPH_OP_NAMES.join(" / ");
export const ROLE_SOURCE_ASSET_ID_FIELD = "__roleSourceAssetId";
