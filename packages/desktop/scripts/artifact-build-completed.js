const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");

function waitForExit(child, command) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with ${signal || code}`));
      }
    });
  });
}

async function run(command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });
  await waitForExit(child, command);
}

async function extractArchiveMember(archivePath, memberName, outputPath) {
  const child = spawn("ar", ["p", archivePath, memberName], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = waitForExit(child, "ar");
  try {
    await pipeline(child.stdout, fs.createWriteStream(outputPath));
    await exited;
  } catch (error) {
    child.kill();
    await exited.catch(() => {});
    throw error;
  }
}

async function repackDeb(artifactPath) {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "eda-agent-studio-deb-"));
  const dataArchive = path.join(temporaryDirectory, "data.tar.gz");
  const controlArchive = path.join(temporaryDirectory, "control.tar.gz");
  const payloadDirectory = path.join(temporaryDirectory, "payload");
  const controlDirectory = path.join(payloadDirectory, "DEBIAN");
  const rebuiltPackage = path.join(temporaryDirectory, "rebuilt.deb");
  const stagedPackage = `${artifactPath}.repacked`;

  try {
    fs.mkdirSync(payloadDirectory);
    fs.mkdirSync(controlDirectory);
    await extractArchiveMember(artifactPath, "data.tar.gz", dataArchive);
    await extractArchiveMember(artifactPath, "control.tar.gz", controlArchive);

    await run("tar", [
      "--extract",
      "--gzip",
      `--file=${dataArchive}`,
      `--directory=${payloadDirectory}`,
      "--no-same-owner",
      "--same-permissions",
    ]);
    await run("tar", [
      "--extract",
      "--gzip",
      `--file=${controlArchive}`,
      `--directory=${controlDirectory}`,
      "--no-same-owner",
      "--same-permissions",
    ]);
    fs.chmodSync(controlDirectory, 0o755);

    await run("dpkg-deb", [
      "--root-owner-group",
      "-Zgzip",
      "-z1",
      "--build",
      payloadDirectory,
      rebuiltPackage,
    ]);
    await run("dpkg-deb", ["--contents", rebuiltPackage], {
      stdio: ["ignore", "ignore", "inherit"],
    });

    fs.rmSync(stagedPackage, { force: true });
    fs.copyFileSync(rebuiltPackage, stagedPackage);
    fs.renameSync(stagedPackage, artifactPath);
    console.log(`Prepared DEB for dpkg installation: ${path.basename(artifactPath)}`);
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    fs.rmSync(stagedPackage, { force: true });
  }
}

exports.default = async function artifactBuildCompleted({ file, updateInfo }) {
  if (!file || !file.endsWith(".deb") || !path.basename(file).startsWith("EDA-Agent-Studio-")) {
    return;
  }

  await repackDeb(file);
  if (updateInfo) {
    const hash = createHash("sha512");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    updateInfo.sha512 = hash.digest("base64");
    updateInfo.size = fs.statSync(file).size;
  }
};
