import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

async function renderWebProbe(contents: string) {
  const { outputFiles } = await build({
    stdin: {
      contents,
      resolveDir: path.resolve(import.meta.dirname, "../../.."),
      loader: "jsx",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".json"],
    alias: { "react-native": "react-native-web", "@": path.resolve(import.meta.dirname, "../..") },
    jsx: "automatic",
    define: { __DEV__: "true", "process.env.NODE_ENV": '"development"' },
  });
  return spawnSync(process.execPath, ["-"], {
    input: outputFiles[0].text,
    encoding: "utf8",
  });
}

describe("EDA Agent application icon", () => {
  it("keeps the same chip and accent in both renderers", async () => {
    const result = await renderWebProbe(`
      import { renderToStaticMarkup } from "react-dom/server";
      import { EdaAgentIcon, createEdaAgentIconSvg } from "./src/components/icons/eda-agent-icon";
      const props={ color:"#F2FFF8",accentColor:"#67E6B5" };
      console.log(JSON.stringify([renderToStaticMarkup(<EdaAgentIcon {...props} size={24} />),createEdaAgentIconSvg(props.color,props.accentColor)]));
    `);
    expect(result.status, result.stderr).toBe(0);
    const canonical = readFileSync(
      path.resolve(import.meta.dirname, "../../../assets/images/eda-agent-symbol.svg"),
      "utf8",
    );
    const paths = [...canonical.matchAll(/<path [^>]*d="([^"]+)"/g)].map(([, d]) => d);
    expect(paths).toHaveLength(2);
    for (const markup of JSON.parse(result.stdout) as string[]) {
      for (const d of paths) expect(markup).toContain(d);
      expect(markup).toContain("#67E6B5");
    }
  });

  it.each(["32x32.png", "64x64.png", "128x128.png", "128x128@2x.png", "icon.png", "icon-dev.png"])(
    "renders transparent corners and a solid center in %s",
    async (file) => {
      const {
        data,
        info: { width, height },
      } = await sharp(path.resolve(import.meta.dirname, "../../../../desktop/assets", file))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
      const inset = Math.floor(width * 0.09);
      expect(height).toBe(width);
      for (const x of [inset, width - inset - 1]) {
        for (const y of [inset, height - inset - 1]) expect(alpha(x, y)).toBeLessThan(128);
      }
      expect(alpha(width / 2, Math.floor(height * 0.15))).toBe(255);
      expect(alpha(width / 2, height / 2)).toBe(255);
    },
  );
});
