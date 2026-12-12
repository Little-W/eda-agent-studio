import { createHash } from "node:crypto";
import { designName, organizeReports } from "./report-versions";
import { constants } from "node:fs";
import { open, opendir, realpath, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LibraryFile } from "../shared/reports";
import {
  documentKind,
  ignored,
  priorityDirectory,
  reportCandidate,
  reportKind,
  type Library,
} from "./library-kind";
export { reportKind } from "./library-kind";

export const reportPreviewBytes = 3 * 1024 * 1024;
const sampleBytes = 8192;
const maxFiles = 1000;
const maxEntries = 60000;
const maxDepth = 24;

interface Classifier<K extends LibraryFile["kind"]> {
  library: Library;
  candidate(path: string): boolean;
  identify(path: string, sample: string): K | undefined;
}
const reports = {
  library: "reports",
  candidate: (path: string) => reportCandidate(path) && !documentKind(path),
  identify: reportKind,
} as const;
const documents = {
  library: "documents",
  candidate: (path: string) => !!documentKind(path),
  identify: documentKind,
} as const;

function scopedRelative(root: string, target: string) {
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw new Error("The file must be inside the current workspace.");
  return rel.split(sep).join("/");
}

export async function withFile<T>(
  absolutePath: string,
  inspect: (handle: FileHandle, size: number, modifiedAt: number) => Promise<T>,
) {
  if ((await realpath(absolutePath)) !== absolutePath)
    throw new Error("Symbolic links are not followed in the workspace library.");
  const handle = await open(
    absolutePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    const actual = await realpath(
      process.platform === "linux" ? "/proc/self/fd/" + handle.fd : absolutePath,
    );
    if (actual !== absolutePath || !info.isFile())
      throw new Error("Choose a regular file inside the current workspace.");
    return await inspect(handle, info.size, info.mtimeMs);
  } finally {
    await handle.close();
  }
}

async function textAt(handle: FileHandle, size: number, limit: number) {
  const buffer = Buffer.alloc(Math.min(size, limit));
  let count = 0;
  while (count < buffer.length) {
    const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
    if (!bytesRead) break;
    count += bytesRead;
  }
  if (buffer.subarray(0, count).includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, count), {
      stream: size > limit,
    });
  } catch {
    return;
  }
}

function looksLikeWebPage(text: string) {
  return /^\s*(?:(?:<!--[\s\S]*?-->|<\?xml[^>]*>)\s*)*<(?:!doctype\s+html\b|html\b|head\b|body\b|script\b|svg\b|frameset\b)/i.test(
    text,
  );
}

function describe<K extends LibraryFile["kind"]>(
  path: string,
  size: number,
  modifiedAt: number,
  kind: K,
) {
  return { path, name: basename(path), kind, size, modifiedAt };
}

function libraryError(library: Library) {
  return new Error(
    library === "reports"
      ? "This file is not a recognized workspace report."
      : "This file is not a recognized project document.",
  );
}

async function metadata(path: string): Promise<Record<string, unknown>> {
  try {
    return await withFile(path, async (handle, size) => {
      if (size > 4 * 1024 * 1024) return {};
      const data = JSON.parse((await textAt(handle, size, size)) ?? "null");
      return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    });
  } catch {
    return {};
  }
}

export async function fileDigest(handle: FileHandle, size: number) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(Math.min(256 * 1024, size));
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset,
    );
    if (!bytesRead) throw new Error("Report changed during reading. Refresh the reports.");
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

function readEntry<K extends LibraryFile["kind"]>(
  root: string,
  requested: string,
  type: Classifier<K>,
  expected?: string,
) {
  if (requested.includes("\0")) throw new Error("Invalid file path.");
  const absolutePath = resolve(root, requested);
  const path = scopedRelative(root, absolutePath);
  if (path.split("/").some(ignored) || !type.candidate(path)) throw libraryError(type.library);
  return withFile(absolutePath, async (handle, size, modifiedAt) => {
    const large = size > reportPreviewBytes;
    const text = await textAt(handle, size, large ? sampleBytes : reportPreviewBytes);
    if (text !== undefined && (!text.trim() || looksLikeWebPage(text)))
      throw libraryError(type.library);
    const kind = type.identify(path, text?.slice(0, sampleBytes) ?? "");
    if (!kind) throw libraryError(type.library);
    const file = describe(path, size, modifiedAt, kind);
    const digest = type.library === "reports" ? await fileDigest(handle, size) : "";
    const latest = await handle.stat();
    if ((expected && expected !== digest) || latest.size !== size || latest.mtimeMs !== modifiedAt)
      throw new Error("This report has changed. Search again for the current version.");

    if (large) return { status: "too-large" as const, file, digest, absolutePath };
    if (text === undefined) return { status: "not-text" as const, file, digest, absolutePath };
    return { status: "ready" as const, file, digest, absolutePath, text };
  });
}

function recoverable(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(error.code))
  );
}

async function listEntries<K extends LibraryFile["kind"]>(root: string, type: Classifier<K>) {
  const files: ReturnType<typeof describe<K>>[] = [];
  const designs = new Map<string, string>();
  let entries = 0;
  let limited = false;
  const pending: Promise<void>[] = [];
  const inspect = async (absolute: string, path: string) => {
    try {
      await withFile(absolute, async (handle, size, modifiedAt) => {
        const sample = await textAt(handle, size, sampleBytes);
        if (!sample?.trim() || looksLikeWebPage(sample)) return;
        const kind = type.identify(path, sample);
        if (kind) {
          files.push(describe(path, size, modifiedAt, kind));
          const design = type.library === "reports" ? designName(sample) : undefined;
          if (design) designs.set(path, design);
        }
      });
    } catch (error) {
      if (recoverable(error) && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      limited = true;
    }
  };
  interface Directory {
    dir: string;
    depth: number;
  }
  const queues: [Directory[], Directory[]] = [[], [{ dir: root, depth: 0 }]];
  async function visit(item: Directory, entry: import("node:fs").Dirent) {
    if (ignored(entry.name) || entry.isSymbolicLink()) return;
    const absolute = join(item.dir, entry.name);
    if (entry.isDirectory()) {
      if (item.depth >= maxDepth) limited = true;
      else
        queues[priorityDirectory(type.library, entry.name) ? 0 : 1].push({
          dir: absolute,
          depth: item.depth + 1,
        });
    } else if (entry.isFile()) {
      const path = scopedRelative(root, absolute);
      if (!type.candidate(path)) return;
      pending.push(inspect(absolute, path));
      if (pending.length >= 8) await Promise.all(pending.splice(0));
    }
  }
  while (entries <= maxEntries) {
    const item = queues[0].pop() ?? queues[1].pop();
    if (!item) break;
    try {
      if ((await realpath(item.dir)) !== item.dir) continue;
      const directory = await opendir(item.dir);
      for await (const entry of directory) {
        if (++entries > maxEntries) {
          limited = true;
          break;
        }
        await visit(item, entry);
      }
    } catch (error) {
      if (!item.depth || !recoverable(error)) throw error;
      limited = true;
    }
  }
  await Promise.all(pending);
  files.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
  return { files, designs, limited };
}

export async function listWorkspaceReports(root: string) {
  const { files, designs, limited } = await listEntries(root, reports);
  return { reports: await organizeReports(root, files, designs, metadata), limited };
}

export async function listWorkspaceDocuments(root: string) {
  const { files, limited } = await listEntries(root, documents);
  return { documents: files.slice(0, maxFiles), limited: limited || files.length > maxFiles };
}

export async function readWorkspaceReport(root: string, path: string, expected?: string) {
  return readEntry(root, path, reports, expected);
}

export async function readWorkspaceDocument(root: string, path: string) {
  return readEntry(root, path, documents);
}
