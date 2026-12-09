import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const outputPath = path.join(root, "packages/app/src/plugins/builtin-client-bundles.generated.ts");
const emptyModule = `import type { EmbeddedBuiltinPlugin } from "./builtin-plugin-types";\n\nexport const builtinPluginIds: readonly string[] = [];\nexport const builtinClientPlugins: readonly EmbeddedBuiltinPlugin[] = [];\n`;

if (process.argv.includes("--reset")) {
  await writeFile(outputPath, emptyModule);
  process.exit(0);
}

const pluginModuleUrl = pathToFileURL(
  path.join(root, "packages/server/dist/server/server/plugins/builtin/index.js"),
);
const compilerModuleUrl = pathToFileURL(
  path.join(root, "packages/server/dist/server/server/plugins/compiler.js"),
);
const [{ builtinPlugins }, { compileDirectoryPlugin }, serverPackage] = await Promise.all([
  import(pluginModuleUrl.href),
  import(compilerModuleUrl.href),
  import(pathToFileURL(path.join(root, "packages/server/package.json")), {
    with: { type: "json" },
  }),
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

const serialized = JSON.stringify(clientPlugins);
const contents = `import type { EmbeddedBuiltinPlugin } from "./builtin-plugin-types";\n\nexport const builtinPluginIds: readonly string[] = ${JSON.stringify(builtinPlugins)};\nexport const builtinClientPlugins: readonly EmbeddedBuiltinPlugin[] = JSON.parse(${JSON.stringify(serialized)});\n`;
await writeFile(outputPath, contents);
console.log(
  `Embedded ${clientPlugins.length} built-in client plugins: ${clientPlugins.map(({ id }) => id).join(", ")}`,
);
