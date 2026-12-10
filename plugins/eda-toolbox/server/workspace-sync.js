import { realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { defaultEdaProject } from "./project.js";

/**
 * Convert an arbitrary frontend workspace/project display name into a valid Verilog identifier
 * suitable as an initial default top module name.
 */
export function deriveDefaultTopModule(name) {
  const cleaned = String(name ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "top";
  if (/^[0-9]/.test(cleaned)) return `top_${cleaned}`;
  return cleaned.slice(0, 64);
}

/**
 * Auto-detect an RTL subdirectory inside a workspace directory when present,
 * falling back to the workspace root itself.
 */
export async function detectDefaultRtlRoot(workspaceDir) {
  for (const candidate of ["rtl", "src", "design", "hdl"]) {
    const full = join(workspaceDir, candidate);
    try {
      const info = await stat(full);
      if (info.isDirectory()) return full;
    } catch {
      // Directory does not exist; continue probing.
    }
  }
  return workspaceDir;
}

async function canonicalOrResolved(dir) {
  try {
    return await realpath(dir);
  } catch {
    return resolve(dir);
  }
}

export async function syncWorkspaceProject(store, { workspaceId, workspaceDirectory, name }) {
  if (!workspaceDirectory || typeof workspaceDirectory !== "string") {
    throw new Error("Workspace directory is required to synchronize the EDA project.");
  }
  const canonicalDir = await realpath(workspaceDirectory);
  if (!(await stat(canonicalDir)).isDirectory())
    throw new Error("Workspace path must be a directory");
  const displayName = name?.trim() || basename(canonicalDir) || "eda_project";
  const origin = { synced: true, workspaceId: workspaceId ?? null };
  return store.transaction(async (doc) => {
    let rootMatch;
    for (const project of doc.projects) {
      if ((await canonicalOrResolved(project.workspace)) === canonicalDir) {
        return { ...origin, project, created: false };
      }
      if (!rootMatch && (await canonicalOrResolved(project.root)) === canonicalDir) {
        rootMatch = project;
      }
    }
    if (rootMatch) {
      if (!rootMatch.archived) {
        rootMatch.workspace = canonicalDir;
        rootMatch.revision += 1;
        rootMatch.updatedAt = new Date().toISOString();
      }
      return { ...origin, project: rootMatch, created: false };
    }
    const project = defaultEdaProject(canonicalDir);
    project.name = displayName;
    project.rtlRoot = await detectDefaultRtlRoot(canonicalDir);
    project.description = workspaceId
      ? `Synced with frontend workspace (${workspaceId})`
      : "Synced with frontend workspace";
    project.design.top = deriveDefaultTopModule(displayName);
    project.revision = 1;
    doc.projects.push(project);
    return { ...origin, project, created: true };
  });
}
