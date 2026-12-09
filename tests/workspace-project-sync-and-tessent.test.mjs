import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  deriveDefaultTopModule,
  detectDefaultRtlRoot,
  syncAllFrontendWorkspaces,
  syncWorkspaceProject,
} from "../plugins/eda-toolbox/server/workspace-sync.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createInMemoryStore() {
  const rows = [];
  let seq = 1;
  return {
    async list() {
      return rows.map((r) => ({ ...r }));
    },
    async create(meta, template = {}) {
      const item = {
        id: `proj_${seq++}`,
        revision: 0,
        archived: false,
        name: meta.name,
        root: meta.root,
        rtlRoot: meta.rtlRoot ?? meta.root,
        workspace: meta.workspace ?? meta.root,
        description: template.description ?? "",
        design: { top: template.design?.top ?? "top" },
      };
      rows.push(item);
      return { ...item };
    },
    async save(updated) {
      const idx = rows.findIndex((r) => r.id === updated.id);
      assert.ok(idx >= 0, "project must exist to save");
      rows[idx] = { ...updated, revision: (rows[idx].revision ?? 0) + 1 };
      return { ...rows[idx] };
    },
  };
}

test("deriveDefaultTopModule sanitizes frontend workspace names to valid Verilog identifiers", () => {
  assert.equal(deriveDefaultTopModule("my-riscv-soc"), "my_riscv_soc");
  assert.equal(deriveDefaultTopModule("123_npu_core"), "top_123_npu_core");
  assert.equal(deriveDefaultTopModule("   "), "top");
});

test("syncWorkspaceProject unifies frontend workspace with EDA Toolbox project 1-to-1 without duplicates", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "eda-ws-sync-"));
  try {
    const ws1Dir = path.join(tmp, "soc-alpha");
    const ws1Rtl = path.join(ws1Dir, "rtl");
    const ws2Dir = path.join(tmp, "dsp-beta");
    await mkdir(ws1Rtl, { recursive: true });
    await mkdir(ws2Dir, { recursive: true });

    const detected1 = await detectDefaultRtlRoot(ws1Dir);
    assert.equal(detected1, ws1Rtl);
    const detected2 = await detectDefaultRtlRoot(ws2Dir);
    assert.equal(detected2, ws2Dir);

    const store = createInMemoryStore();

    // First sync auto-creates unified project for frontend workspace 1
    const first = await syncWorkspaceProject(store, {
      workspaceId: "ws-alpha-1",
      workspaceDirectory: ws1Dir,
      name: "SoC Alpha",
    });
    assert.equal(first.created, true);
    assert.equal(first.synced, true);
    assert.equal(first.project.name, "SoC Alpha");
    assert.equal(first.project.design.top, "SoC_Alpha");
    assert.equal(path.resolve(first.project.rtlRoot), path.resolve(ws1Rtl));

    // Second sync for the same workspace reuses the exact same project ID (no duplicate!)
    const second = await syncWorkspaceProject(store, {
      workspaceId: "ws-alpha-1",
      workspaceDirectory: ws1Dir,
      name: "SoC Alpha",
    });
    assert.equal(second.created, false);
    assert.equal(second.project.id, first.project.id);

    // Bulk sync of frontend workspaces auto-adds newly created frontend projects
    const syncedAll = await syncAllFrontendWorkspaces(store, [
      { id: "ws-alpha-1", workspaceDirectory: ws1Dir, projectDisplayName: "SoC Alpha" },
      { id: "ws-beta-2", workspaceDirectory: ws2Dir, projectDisplayName: "DSP Beta" },
      { id: "ws-archived", workspaceDirectory: ws2Dir, projectDisplayName: "Old", archivingAt: "2026-01-01" },
    ]);
    assert.equal(syncedAll.length, 2);
    const allStored = await store.list();
    assert.equal(allStored.length, 2);
    assert.ok(allStored.some((p) => p.name === "DSP Beta" && p.design.top === "DSP_Beta"));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Tessent DFT auto-generation, bundled skills, and modular unified UI are wired cleanly", async () => {
  const indexServer = await readFile(path.join(REPO, "plugins/eda-toolbox/index.server.ts"), "utf8");
  assert.match(indexServer, /generateTessent/);
  assert.match(indexServer, /syncWorkspaceProject/);
  assert.match(indexServer, /syncAllFrontendWorkspaces/);
  assert.match(indexServer, /"eda_skill"/);
  assert.match(indexServer, /generated_read/);

  const toolboxTsx = await readFile(path.join(REPO, "plugins/eda-toolbox/client/toolbox.tsx"), "utf8");
  assert.match(toolboxTsx, /export function ToolboxScreen/);
  assert.match(toolboxTsx, /action: "sync_workspace"/);
  assert.match(toolboxTsx, /<InputPaths/);
  assert.match(toolboxTsx, /<Scripts/);
  assert.match(toolboxTsx, /<Generation/);

  const tessentTs = await readFile(path.join(REPO, "plugins/eda-toolbox/server/tessent.ts"), "utf8");
  assert.match(tessentTs, /from "\.\.\/shared\/tessent\.js"/);
  assert.match(tessentTs, /from "\.\/tessent\.gen\.js"/);
  assert.match(tessentTs, /EDA Agent Studio project configuration/);
});
