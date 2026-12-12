import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { default as artifactBuildCompleted } from "./artifact-build-completed.js";

const hasDebTools =
  process.platform === "linux" &&
  ["ar", "tar", "dpkg-deb"].every((tool) => spawnSync(tool, ["--version"]).status === 0);

it.runIf(hasDebTools)("publishes the final Debian package size and SHA-512 digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-deb-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "studio");
  const file = join(root, "EDA-Agent-Studio-1.0.1-amd64.deb");
  await mkdir(join(source, "DEBIAN"), { recursive: true });
  await writeFile(
    join(source, "DEBIAN", "control"),
    [
      "Package: eda-agent-studio",
      "Version: 1.0.1",
      "Maintainer: Studio <studio@example.org>",
      "Description: EDA Agent Studio",
      "Architecture: amd64",
      "",
    ].join("\n"),
  );
  await writeFile(join(source, "content"), "EDA Agent Studio\n".repeat(4096));
  execFileSync("dpkg-deb", ["--root-owner-group", "-Zgzip", "-z9", "--build", source, file]);
  const metadata = (data) => ({
    size: data.length,
    sha512: createHash("sha512").update(data).digest("base64"),
  });
  const before = metadata(await readFile(file));
  const updateInfo = { ...before };
  await artifactBuildCompleted({ file, updateInfo });
  const final = metadata(await readFile(file));
  expect(final.sha512).not.toBe(before.sha512);
  expect(updateInfo).toEqual(final);
});
