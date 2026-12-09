import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { readWorkflowPrompt } from "./workflow-prompt.js";

test("reads a bounded role prompt only from the selected workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-role-prompt-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await Promise.all([
    writeFile(join(workspace, "role.md"), "Review the work.\n"),
    writeFile(join(workspace, "oversized.md"), "a".repeat(65537)),
    writeFile(join(root, "external.md"), "Other workspace"),
  ]);
  expect(await readWorkflowPrompt(workspace, "role.md")).toBe("Review the work.");
  await expect(readWorkflowPrompt(workspace, "../external.md")).rejects.toThrow("inside");
  await expect(readWorkflowPrompt(workspace, "oversized.md")).rejects.toThrow("64 KiB");
  if (process.platform !== "win32") {
    await symlink(join(root, "external.md"), join(workspace, "link.md"));
    await expect(readWorkflowPrompt(workspace, "link.md")).rejects.toThrow("inside");
  }
});
