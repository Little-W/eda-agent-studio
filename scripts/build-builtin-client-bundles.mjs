import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { tsImport } from "tsx/esm/api";

const root = path.resolve(import.meta.dirname, "..");
const outputPath = path.join(root, "packages/app/src/plugins/builtin-client-bundles.metro.js");
const [{ builtinPlugins }, { compileDirectoryPlugin }, serverPackage] = await Promise.all([
  tsImport("../packages/server/src/server/plugins/builtin/index.ts", import.meta.url),
  tsImport("../packages/server/src/server/plugins/compiler-build.ts", import.meta.url),
  import("../packages/server/package.json", { with: { type: "json" } }),
]);

const pluginRoot = path.join(root, "plugins");
const clientPlugins = [];
for (const id of builtinPlugins) {
  const compiled = await compileDirectoryPlugin(
    path.join(pluginRoot, id),
    serverPackage.default.version,
    id,
  );
  if (!compiled.clientBundle) continue;
  clientPlugins.push({
    id,
    clientBundle: compiled.clientBundle,
    ...(compiled.manifest.requirements ? { requirements: compiled.manifest.requirements } : {}),
  });
}

const contents = `export const builtinPluginIds = ${JSON.stringify(builtinPlugins)};\nexport const builtinClientPlugins = ${JSON.stringify(clientPlugins)};\n`;
const previous = await readFile(outputPath, "utf8").catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});
if (previous !== contents) {
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, contents);
  await rename(temporaryPath, outputPath);
}
console.log(
  `Embedded ${clientPlugins.length} built-in client plugins: ${clientPlugins.map(({ id }) => id).join(", ")}`,
);
