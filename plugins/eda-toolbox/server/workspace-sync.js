import { realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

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

/**
 * Unify a frontend Workspace/Project with a single EDA Toolbox project record.
 * - Matches an existing EDA project by canonical workspace/root directory.
 * - If none exists yet, automatically creates one bound 1-to-1 to the frontend project.
 */
export async function syncWorkspaceProject(store, { workspaceId, workspaceDirectory, name }) {
  if (!workspaceDirectory || typeof workspaceDirectory !== "string") {
    throw new Error("Workspace directory is required to synchronize the EDA project.");
  }
  const canonicalDir = await canonicalOrResolved(workspaceDirectory);
  const displayName = (typeof name === "string" && name.trim()) || basename(canonicalDir) || "eda_project";

  const existingProjects = await store.list();
  let matched = null;
  for (const item of existingProjects) {
    if (item.archived) continue;
    const itemWs = item.workspace ? await canonicalOrResolved(item.workspace) : "";
    const itemRoot = item.root ? await canonicalOrResolved(item.root) : "";
    if (itemWs === canonicalDir || itemRoot === canonicalDir) {
      matched = item;
      break;
    }
  }

  if (matched) {
    // Keep workspace binding aligned if it matched by root directory.
    if (matched.workspace !== canonicalDir) {
      const updated = await store.save({
        ...matched,
        workspace: canonicalDir,
      });
      return { project: updated, created: false, synced: true, workspaceId: workspaceId ?? null };
    }
    return { project: matched, created: false, synced: true, workspaceId: workspaceId ?? null };
  }

  const rtlRoot = await detectDefaultRtlRoot(canonicalDir);
  const created = await store.create(
    {
      name: displayName,
      root: canonicalDir,
      rtlRoot,
      workspace: canonicalDir,
    },
    {
      design: {
        top: deriveDefaultTopModule(displayName),
      },
      description: workspaceId
        ? `Synced with frontend workspace (${workspaceId})`
        : "Synced with frontend workspace",
    },
  );
  return { project: created, created: true, synced: true, workspaceId: workspaceId ?? null };
}

/**
 * Sync all active frontend workspaces into the EDA project store so any project added
 * in the conversation frontend immediately appears in the EDA Toolbox.
 */
export async function syncAllFrontendWorkspaces(store, workspaces = []) {
  const results = [];
  for (const ws of workspaces) {
    if (!ws || ws.archivingAt || ws.background || !ws.workspaceDirectory) continue;
    const label =
      ws.projectDisplayName ||
      ws.title ||
      ws.name ||
      basename(ws.workspaceDirectory);
    try {
      const synced = await syncWorkspaceProject(store, {
        workspaceId: ws.id,
        workspaceDirectory: ws.workspaceDirectory,
        name: label,
      });
      results.push(synced.project);
    } catch {
      // Skip inaccessible or stale workspace directories cleanly.
    }
  }
  return results;
}
