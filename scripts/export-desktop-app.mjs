import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDirectory = path.join(root, "packages/app");
const npmExec = process.platform === "win32" ? "npx.cmd" : "npx";
let exportError;

try {
  const result = spawnSync(npmExec, ["expo", "export", "--platform", "web"], {
    cwd: appDirectory,
    env: { ...process.env, PASEO_WEB_PLATFORM: "electron" },
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Expo desktop export failed with exit code ${result.status}`);
  }
} catch (error) {
  exportError = error;
}

const reset = spawnSync(
  process.execPath,
  [path.join(root, "scripts/build-builtin-client-bundles.mjs"), "--reset"],
  { cwd: root, stdio: "inherit" },
);
if (reset.error) throw reset.error;
if (reset.status !== 0) {
  throw new Error(`Reset of generated built-in bundles failed with exit code ${reset.status}`);
}

if (exportError) throw exportError;
