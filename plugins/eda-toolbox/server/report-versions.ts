import { join } from "node:path";
import type { ReportFile, ReportVersion } from "../shared/reports";

export const archiveName = "eda-report-versions";
const versionFolder =
  /^(?:(?:v|rev(?:ision)?|gen(?:eration)?|r|run|build|iter(?:ation)?)[_-]?\d[\w.-]*|20\d\d[-_]?\d\d[-_]?\d\d[\w.-]*)$/i;
const generic =
  /^(?:out|output|results?|build|logs?|reports?|run[_-]reports|runs?|versions?|flow|work|dc|pt|timing|power|area|synthesis|dft|atpg|vcs|sim|simulation|coverage|urgReport)$/i;
type Origin = Omit<ReportVersion, "current">;
type Reader = (path: string) => Promise<Record<string, unknown>>;

export function designName(sample: string) {
  return /^\s*(?:Design(?: Name)?|Top(?: Level)? Module|Current Design)\s*[:=]\s*([a-zA-Z_][\w$.:/-]{0,159})\s*$/im.exec(
    sample,
  )?.[1];
}

function value(input: unknown) {
  if (typeof input === "number") return String(input);
  if (
    typeof input === "string" &&
    input.trim() &&
    !Array.from(input).some((c) => c.charCodeAt(0) < 32)
  )
    return input.trim().slice(0, 200);
}
function timestamp(input: unknown) {
  return Date.parse(value(input) ?? "") || 0;
}
function folderOrigin(parts: string[], design?: string): Origin {
  const index = parts.findIndex((part) => versionFolder.test(part));
  const reportIndex = parts.findIndex((part) => /^reports?$/i.test(part));
  const before = index < 0 ? parts : parts.slice(0, index);
  const inferred = before.findLast((part) => !generic.test(part));
  const following =
    index >= 0
      ? parts.slice(index + 1).find((part) => !generic.test(part))
      : parts[reportIndex + 1];
  const moduleName =
    design ??
    inferred ??
    (following && !generic.test(following) && !versionFolder.test(following) ? following : "");
  if (index >= 0)
    return {
      source: "folder",
      moduleName,
      id: parts.slice(0, index + 1).join("/"),
      label: parts[index]!,
      createdAt: 0,
    };
  return { source: "loose", moduleName, id: "", label: "", createdAt: 0 };
}

function projectTop(project: Record<string, unknown>) {
  const design = project.design;
  return design && typeof design === "object" && "top" in design ? value(design.top) : undefined;
}

async function jobOrigin(root: string, id: string, runId: string, read: Reader): Promise<Origin> {
  const dir = join(root, id);
  const [job, inputs, project, manifest] = (await Promise.all(
    ["job.json", "inputs.json", "flow/project.json", "flow/manifest.json"].map((name) =>
      read(join(dir, name)),
    ),
  )) as Record<string, unknown>[];
  const projectRevision = value(
    inputs?.projectRevision ?? manifest?.projectRevision ?? project?.revision,
  );
  const generationId = value(inputs?.generationId ?? manifest?.generationId);
  const tool = value(job?.tool)?.toUpperCase();
  const label = [projectRevision ? "R" + projectRevision : undefined, tool, runId.slice(0, 8)]
    .filter(Boolean)
    .join(" · ");
  return {
    id,
    source: "job",
    moduleName: projectTop(project ?? {}) ?? "",
    runId,
    projectRevision,
    generationId,
    createdAt: timestamp(job?.createdAt) || timestamp(manifest?.generatedAt),
    label,
  };
}

async function vcsOrigin(root: string, id: string, runId: string, read: Reader): Promise<Origin> {
  const run = await read(join(root, id, "report.json"));
  return {
    id,
    source: "vcs",
    moduleName: value(run.tbTop) ?? value(run.dutTop) ?? value(run.caseName) ?? "",
    runId,
    label: runId,
    createdAt: timestamp(run.startedAt),
  };
}

function managed(root: string, parts: string[], read: Reader, cache: Map<string, Promise<Origin>>) {
  const index = parts.findIndex((p) => p === "eda-jobs" || p === "eda-vcs-runs");
  const runId = parts[index + 1];
  if (index < 0 || !runId) return;
  const id = parts.slice(0, index + 2).join("/");
  let origin = cache.get(id);
  if (!origin) {
    origin =
      parts[index] === "eda-jobs"
        ? jobOrigin(root, id, runId, read)
        : vcsOrigin(root, id, runId, read);
    cache.set(id, origin);
  }
  return origin;
}

function saved(parts: string[]): Origin | undefined {
  if (parts[0] !== archiveName || !parts[1] || !parts[2]) return;
  return {
    id: parts.slice(0, 3).join("/"),
    source: "saved",
    moduleName: parts[1],
    label: parts[2],
    createdAt: 0,
  };
}

const numberedVersion =
  /^(v|rev|revision|r|gen|generation|build|iter|iteration|run)[_-]?(\d+(?:\.\d+)*)$/i;
const naturalOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function newer(candidate: ReportVersion, last: ReportVersion) {
  if (candidate.source === "saved" || last.source === "saved") {
    if (candidate.source !== last.source) return last.source === "saved";
  }
  if (candidate.source === "folder" && last.source === "folder") {
    const a = numberedVersion.exec(candidate.label);
    const b = numberedVersion.exec(last.label);
    if (a && b && a[1]!.toLowerCase() === b[1]!.toLowerCase()) {
      const byNumber = naturalOrder.compare(a[2]!, b[2]!);
      if (byNumber) return byNumber > 0;
    }
  }
  return (
    candidate.createdAt > last.createdAt ||
    (candidate.createdAt === last.createdAt && naturalOrder.compare(candidate.id, last.id) > 0)
  );
}

export function currentVersions(files: ReportFile[]) {
  const latest = new Map<string, ReportVersion>();
  for (const { version } of files) {
    if (!version) continue;
    const last = latest.get(version.moduleName);
    if (!last || newer(version, last)) latest.set(version.moduleName, version);
  }
  return latest;
}

export async function organizeReports(
  root: string,
  files: ReportFile[],
  designs: Map<string, string>,
  read: Reader,
) {
  const cache = new Map<string, Promise<Origin>>();
  const versions = new Map<string, ReportVersion>();
  const knownTimes = new Set<string>();
  const modules = new Map<string, string>();
  for (const file of files) {
    const parts = file.path.split("/").slice(0, -1);
    const design = designs.get(file.path);
    const origin =
      saved(parts) ?? (await managed(root, parts, read, cache)) ?? folderOrigin(parts, design);
    if (origin.runId && design && !origin.moduleName && !modules.has(origin.id))
      modules.set(origin.id, design);
    const key = JSON.stringify([origin.moduleName, origin.id]);
    let version = versions.get(key);
    if (!version) {
      version = { ...origin, current: false };
      versions.set(key, version);
      if (origin.createdAt) knownTimes.add(key);
    }
    if (!knownTimes.has(key)) version.createdAt = Math.max(version.createdAt, file.modifiedAt);
    file.version = version;
  }
  for (const version of versions.values())
    if (!version.moduleName) version.moduleName = modules.get(version.id) ?? "";
  const latest = currentVersions(files);
  for (const version of versions.values())
    version.current = latest.get(version.moduleName) === version;
  return files.sort(
    (a, b) =>
      b.version!.createdAt - a.version!.createdAt ||
      b.modifiedAt - a.modifiedAt ||
      a.path.localeCompare(b.path),
  );
}
