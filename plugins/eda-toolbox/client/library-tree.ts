import type { LibraryFile, ReportVersion } from "../shared/reports";

export const kindLabels = {
  timing: "Timing reports",
  synthesis: "Synthesis reports",
  dft: "DFT reports",
  physical: "Physical design reports",
  simulation: "Simulation reports",
  summary: "Summary reports",
  other: "Other reports",
  markdown: "Markdown",
  text: "Plain text",
} as const;

type Level = "module" | "version" | "kind" | "folder";
interface Branch {
  level: Level;
  order?: number;
  historical?: boolean;
  key: string;
  label: string;
  category: boolean;
  children: Map<string, Branch>;
  leaves: LibraryFile[];
  count: number;
  current: boolean;
}
export type TreeRow = { key: string; depth: number } & (
  | { file: LibraryFile; detail?: string }
  | { label: string; category: boolean; count: number; expanded: boolean; level: Level }
);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function makeBranch(key: string, label: string, category = false): Branch {
  return {
    key,
    label,
    level: category ? "kind" : "folder",
    category,
    children: new Map(),
    leaves: [],
    count: 0,
    current: false,
  };
}

function groupKey(parent: string, kind: string) {
  return parent ? JSON.stringify([parent, kind]) : "kind:" + kind;
}
function descend(parent: Branch, label: string, current: boolean, kind?: string) {
  const key = kind ? groupKey(parent.key, kind) : parent.key + "/" + label;
  let child = parent.children.get(key);
  if (!child) {
    child = makeBranch(key, label, !!kind);
    parent.children.set(key, child);
  }
  child.count++;
  child.current ||= current;
  return child;
}

export function reportOrigin(file: LibraryFile) {
  return "version" in file ? file.version : undefined;
}
export function versionTitle(version: ReportVersion, tr: (text: string) => string) {
  const label = version.label || tr("Working files");
  if (version.source === "saved") return tr("Saved") + " · " + label;
  if (version.source !== "job" && version.source !== "vcs") return label;
  const date = new Date(version.createdAt);
  const time =
    date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " " +
    date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  return label + " · " + time;
}
function versionGroup(
  root: Branch,
  v: ReportVersion,
  tr: (text: string) => string,
  current: boolean,
) {
  const module = descend(root, v.moduleName || tr("Unassigned"), current, "module:" + v.moduleName);
  module.level = "module";
  const version = descend(
    module,
    versionTitle(v, tr) + (v.current && v.label ? " · " + tr("Latest") : ""),
    current,
    "version:" + v.id,
  );
  version.level = "version";
  version.order = v.current ? Number.MAX_SAFE_INTEGER : v.createdAt;
  version.historical = !v.current;
  return version;
}
export function buildTree(
  files: LibraryFile[],
  group: boolean,
  tr: (text: string) => string,
  selection?: string,
) {
  const root = makeBranch("", "");
  const byVersion =
    group &&
    files.some((f) => {
      const v = reportOrigin(f);
      return v && (v.moduleName || v.id);
    });
  for (const file of files) {
    const current = file.path === selection;
    const v = reportOrigin(file);
    const parent = byVersion && v ? versionGroup(root, v, tr, current) : root;
    let node = group ? descend(parent, tr(kindLabels[file.kind]), current, file.kind) : root;
    if (!byVersion || !v?.id) {
      for (const part of file.path.split("/").slice(0, -1)) node = descend(node, part, current);
    }
    node.leaves.push(file);
  }
  return root;
}

function compactPath(node: Branch) {
  let folder = node;
  let label = node.label;
  while (!folder.category && !folder.leaves.length && folder.children.size === 1) {
    folder = folder.children.values().next().value!;
    label += "/" + folder.label;
  }
  return { folder, label };
}

export function treeRows(
  root: Branch,
  expanded: ReadonlyMap<string, boolean>,
  reveal: boolean,
  searching = false,
) {
  const rows: TreeRow[] = [];
  function visit(parent: Branch, depth: number) {
    const branches = Array.from(parent.children.values()).sort(
      (a, b) => (b.order ?? 0) - (a.order ?? 0) || collator.compare(a.label, b.label),
    );
    for (const branch of branches) {
      const { folder, label } = compactPath(branch);
      const open =
        expanded.get(folder.key) ?? (folder.current || searching || (reveal && !folder.historical));
      rows.push({
        key: folder.key,
        level: folder.level,
        label,
        depth,
        category: folder.category,
        count: folder.count,
        expanded: open,
      });
      if (open) visit(folder, depth + 1);
    }
    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const file of parent.leaves) {
      if (names.has(file.name)) duplicates.add(file.name);
      names.add(file.name);
    }
    for (const file of [...parent.leaves].sort((a, b) => collator.compare(a.name, b.name)))
      rows.push({
        file,
        key: "file:" + file.path,
        depth,
        detail: duplicates.has(file.name) ? file.path : undefined,
      });
  }
  visit(root, 0);
  return rows;
}

export function shortSize(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString() + " B";
  const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return bytes < 1024 ** 2 ? format(bytes / 1024) + " KiB" : format(bytes / 1024 ** 2) + " MiB";
}
