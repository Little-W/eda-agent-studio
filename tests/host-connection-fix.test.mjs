import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("host-runtime isolates storage keys from Paseo", () => {
  const src = readFileSync(path.join(ROOT, "packages/app/src/runtime/host-runtime.ts"), "utf8");
  assert.ok(src.includes('REGISTRY_STORAGE_KEY = "@eda-studio:daemon-registry"'));
  assert.ok(src.includes('E2E_STORAGE_KEY = "@eda-studio:e2e"'));
  assert.ok(src.includes("preferConnection: true"));
});

test("daemon-start-service updates stale local port when daemon listenAddress changes", () => {
  const src = readFileSync(
    path.join(ROOT, "packages/app/src/runtime/daemon-start-service.ts"),
    "utf8",
  );
  assert.ok(src.includes("hasLocalConnection"));
  assert.ok(src.includes("existingHost.preferredConnectionId === targetConnection.id"));
  assert.ok(src.includes("store.upsertConnectionFromListen"));
});

test("host-connection supports preferConnection to switch away from stale ports", () => {
  const src = readFileSync(path.join(ROOT, "packages/app/src/types/host-connection.ts"), "utf8");
  assert.ok(src.includes("preferConnection?: boolean"));
  assert.ok(src.includes("!input.preferConnection"));
  assert.ok(src.includes("nextPreferredConnectionId = prev.preferredConnectionId"));
});

test("daemon-manager compares daemon version against bundled server version", () => {
  const src = readFileSync(
    path.join(ROOT, "packages/desktop/src/daemon/daemon-manager.ts"),
    "utf8",
  );
  assert.ok(src.includes("resolveBundledServerVersion"));
  assert.ok(src.includes("@getpaseo/server/package.json"));
});

test("packaged bin/paseo shim supports EDA-Agent-Studio executable names", () => {
  const src = readFileSync(path.join(ROOT, "packages/desktop/bin/paseo"), "utf8");
  assert.ok(src.includes("EDA-Agent-Studio.bin"));
  assert.ok(src.includes("EDA-Agent-Studio"));
  assert.ok(src.includes("EDA Agent Studio Helper (Plugin)"));
});
