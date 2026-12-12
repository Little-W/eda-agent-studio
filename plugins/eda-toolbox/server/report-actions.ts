import { mkdir, mkdtemp, realpath, rename, rm, writeFile, lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { z } from "zod";
import { type edaReportSaveVersion, type ReportFile, type reportSearch } from "../shared/reports";
import { reportMarkdown } from "../shared/report-link";
import {
  listWorkspaceReports,
  readWorkspaceReport,
  withFile,
  reportPreviewBytes,
} from "./report-library";
import { archiveName, currentVersions } from "./report-versions";

type SaveInput = RpcInput<typeof edaReportSaveVersion>;
type Search = z.output<typeof reportSearch>;
const maxSavedBytes = 128 * 1024 * 1024;
async function safeFolder(parent: string, name: string) {
  const dir = join(parent, name);
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if ((await realpath(dir)) !== dir || !(await lstat(dir)).isDirectory())
    throw new Error("Choose a directory inside this workspace.");
  return dir;
}

async function copyReport(root: string, staging: string, file: ReportFile, expected?: string) {
  const bytes = await withFile(join(root, file.path), async (handle, size, modified) => {
    if (size !== file.size || file.modifiedAt !== modified || size > maxSavedBytes)
      throw new Error("Report changed. Refresh and try again.");
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
      if (!bytesRead) throw new Error("Report changed. Refresh and try again.");
      offset += bytesRead;
    }
    if (
      (await handle.stat()).mtimeMs !== modified ||
      (expected && createHash("sha256").update(buffer).digest("hex") !== expected)
    )
      throw new Error("Report changed. Refresh and try again.");
    return buffer;
  });
  const destination = join(staging, file.path);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
}

async function versionFiles(root: string, input: SaveInput) {
  const selected = await readWorkspaceReport(root, input.path, input.digest);
  if (selected.file.path !== input.path)
    throw new Error("Choose a workspace-relative report path.");
  if (selected.file.path.startsWith(archiveName + "/"))
    throw new Error("This version is already saved.");
  if (input.scope === "file") return [selected.file];
  const catalog = await listWorkspaceReports(root);
  const origin = catalog.reports.find((file) => file.path === selected.file.path)?.version;
  if (!origin?.id || catalog.limited)
    throw new Error("Cannot list this run completely. Save the selected file instead.");
  return catalog.reports.filter(
    (file) => file.version?.id === origin.id && file.version.moduleName === origin.moduleName,
  );
}

export async function saveReportVersion(root: string, input: SaveInput) {
  const files = await versionFiles(root, input);
  if (files.reduce((sum, file) => sum + file.size, 0) > maxSavedBytes)
    throw new Error("A saved version can contain up to 128 MiB.");
  const dir = await safeFolder(await safeFolder(root, archiveName), input.moduleName);
  const dest = join(dir, input.label);
  if (
    await lstat(dest).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return false;
        throw e;
      },
    )
  )
    throw new Error("This module already has a version with this name.");
  const staging = await mkdtemp(join(dir, ".saving-"));
  try {
    for (const file of files)
      await copyReport(root, staging, file, file.path === input.path ? input.digest : undefined);
    await rename(staging, dest);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return { count: files.length, path: [archiveName, input.moduleName, input.label].join("/") };
}

function candidates(files: ReportFile[], input: Search) {
  const words = input.query?.toLowerCase().split(/\s+/) ?? [];
  const matches = files.filter((file) => {
    const v = file.version!;
    if (input.kind && file.kind !== input.kind) return false;
    if (input.moduleName && v.moduleName !== input.moduleName) return false;
    const names = [v.label, v.id, v.runId, v.generationId, v.projectRevision];
    if (input.version && !names.includes(input.version)) return false;
    const text = [v.moduleName, ...names, file.kind, file.path].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
  if (!input.latestOnly) return matches;
  const current = currentVersions(matches);
  return matches.filter((file) => current.get(file.version!.moduleName) === file.version);
}

function firstMatch(text: string, needle: string) {
  const lower = needle.toLowerCase();
  let line = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    line++;
    const value = match[0]!;
    const start = value.toLowerCase().indexOf(lower);
    if (start >= 0)
      return {
        line,
        excerpt: value.slice(Math.max(0, start - 70), start + needle.length + 90).trim(),
      };
  }
}

export async function findReports(
  root: string,
  workspaceId: string,
  input: Search,
  signal?: AbortSignal,
) {
  const catalog = await listWorkspaceReports(root);
  const files = candidates(catalog.reports, input);
  const items = [];
  let offset = input.offset ?? 0;
  const end = Math.min(files.length, offset + 200);
  let skipped = 0;
  while (offset < end && items.length < (input.limit ?? 10)) {
    signal?.throwIfAborted();
    const file = files[offset++]!;
    if (input.contains && file.size > reportPreviewBytes) {
      skipped++;
      continue;
    }
    const report = await readWorkspaceReport(root, file.path).catch(() => undefined);
    if (!report) {
      skipped++;
      continue;
    }
    const hit =
      input.contains && report.status === "ready"
        ? firstMatch(report.text, input.contains)
        : undefined;
    if (input.contains && !hit) continue;
    const markdown = reportMarkdown({
      workspaceId,
      path: report.absolutePath,
      digest: report.digest,
      line: hit?.line,
    });
    items.push({ ...file, ...hit, markdown });
  }
  return {
    items,
    skipped,
    limited: catalog.limited,
    nextOffset: offset < files.length ? offset : null,
  };
}
