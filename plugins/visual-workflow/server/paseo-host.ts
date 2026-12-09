import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoAgentHandle } from "./paseo-types.js";

function paseoHome() {
  return resolve(process.env.PASEO_HOME || join(homedir(), ".paseo"));
}

export function workflowDataDirectory(server: Pick<PluginServerContext, "dataDirectory">) {
  return server.dataDirectory ?? join(paseoHome(), "plugin-data", "visual-workflow");
}

export async function interruptWorkflowAgent(handle: PaseoAgentHandle) {
  if (typeof handle.interrupt === "function") return handle.interrupt();
  const resources = Reflect.get(process, "resourcesPath");
  const shim =
    typeof resources === "string"
      ? join(resources, "bin", process.platform === "win32" ? "paseo.cmd" : "paseo")
      : "paseo";
  const cli = process.env.PASEO_CLI || shim;
  await promisify(execFile)(cli, ["agent", "stop", handle.id, "--home", paseoHome(), "--json"], {
    timeout: 10000,
    maxBuffer: 65536,
    windowsHide: true,
  });
}
